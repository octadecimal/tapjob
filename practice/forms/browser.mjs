// A headless browser that is online once and then never again.
//
// Use a plain Chromium, such as the one Playwright installs. Edge talks to
// Microsoft past any proxy it is given, so the proof (leaks.mjs) turns it down.
//
// It has one way out: a door in this process, which leads to a second process that
// connects to other machines (uplink.mjs). While loading, that one passes public
// addresses, and this machine's only where a test names them. cut() ends it for
// good in three ways, the door first. Each holds without the others:
//   door      the door drops every open connection and refuses every later one.
//             Holds however the browser behaves, also as it closes
//   uplink    the process behind the door is killed, so Windows itself has nothing
//             left that could send. Holds even if the door were wrong
//   devtools  inside the browser: every page, frame and worker is offline, each
//             request it makes is failed before it starts, open sockets are closed
//             and service workers are gone. New pages are held until they are the
//             same. Holds only while the browser runs and this tool is attached: a
//             browser that shuts down the normal way lets go of what was held
// A browser that did not use the door at all would meet none of the first two. So
// it cannot look up any name itself, and Windows' own list of connections is
// checked before the cut, after it and at the end.
// While loading, no form can be sent: a request for a page that is not a plain GET,
// or that a form asked for, is failed before it starts, and so is a new window.
// There is no way back online: read what you need, then close(), which kills the
// browser, never closing it the normal way, and deletes its profile.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const UPLINK = fileURLToPath(new URL('./uplink.mjs', import.meta.url));
export const LAYERS = ['door', 'uplink', 'devtools'];

// The newest Chromium that Playwright has put on this machine, or the one named.
export function findChromium(env = process.env) {
  if (env.TAPJOB_CHROMIUM) return existsSync(env.TAPJOB_CHROMIUM) ? env.TAPJOB_CHROMIUM : null;
  const root = join(env.LOCALAPPDATA ?? '', 'ms-playwright');
  const versions = existsSync(root) ? readdirSync(root).filter((name) => /^chromium-\d+$/.test(name)) : [];
  return versions.sort((a, b) => b.split('-')[1] - a.split('-')[1]).map((name) => join(root, name, 'chrome-win64', 'chrome.exe')).find((path) => existsSync(path)) ?? null;
}

// The browser's only way out: a door in this process, and behind it a process of
// its own that connects to other machines (uplink.mjs). Either half ends it.
async function openDoor({ local, open }) {
  const uplink = spawn(process.execPath, [UPLINK, JSON.stringify({ local, open })], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const ended = new Promise((done) => { uplink.on('exit', done); uplink.on('error', done); });
  uplink.stdin.on('error', () => {});
  const upward = await new Promise((done, failed) => {
    uplink.stdout.once('data', (data) => done(Number(data)));
    void ended.then(() => failed(new Error('The proxy did not start.')));
  });
  const state = { shut: false, passed: 0, refused: 0 };
  const sockets = new Set();
  const keep = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    return socket;
  };
  const server = net.createServer((socket) => {
    keep(socket);
    if (state.shut) { state.refused += 1; return void socket.resetAndDestroy(); }
    state.passed += 1;
    const onward = keep(net.connect(upward, '127.0.0.1'));
    onward.on('error', () => { state.refused += 1; });
    onward.on('close', () => socket.destroy());
    socket.on('close', () => onward.destroy());
    socket.pipe(onward).pipe(socket);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    state, port: server.address().port, pid: uplink.pid,
    running: () => uplink.exitCode === null && uplink.signalCode === null,
    // It goes on listening, so that no other program can take its port. Reset, so
    // nothing still waiting in a connection is sent either.
    shut() {
      state.shut = true;
      for (const socket of sockets) socket.resetAndDestroy();
    },
    async kill() {
      uplink.kill('SIGKILL');
      await ended;
    },
    async close() {
      uplink.kill('SIGKILL');
      await ended;
      await new Promise((done) => { server.close(done); for (const socket of sockets) socket.destroy(); });
    },
  };
}

// WebRTC would send its own packets past a proxy. The switches stop them, and
// pages are not offered it either. WebSocketStream is a second kind of socket that
// few pages know, so it is switched off as a whole.
const NO_PEERS = 'for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) delete globalThis[name];';
// Asking for a new service worker is the browser's own request, not the page's.
const NO_NEW_WORKERS = 'for (const [kind, name] of [["ServiceWorkerContainer", "register"], ["ServiceWorkerRegistration", "update"]]) if (globalThis[kind]) globalThis[kind].prototype[name] = () => Promise.reject(new TypeError("offline"));';
const SWITCHES = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-component-extensions-with-background-pages', '--disable-sync', '--disable-background-networking',
  '--disable-component-update', '--disable-domain-reliability', '--disable-breakpad', '--disable-crash-reporter', '--no-pings', '--disable-quic', '--disable-spell-checking',
  '--disable-blink-features=WebSocketStream',
  '--disable-features=MediaRouter,DialMediaRouteProvider,WebTransport,AutofillServerCommunication,OptimizationHints',
  '--media-router=0', '--auth-server-allowlist=_', '--proxy-bypass-list=<-loopback>', '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--force-webrtc-ip-handling-policy',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--window-size=1366,2400', '--remote-debugging-pipe',
];

// Never the kind that waits: the browser's requests are failed in this process, so
// it has to go on answering meanwhile.
const ask = async (program, args) => (await promisify(execFile)(program, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 })).stdout;

// Every process under this one, as a map from ID to name. Windows uses the numbers
// again, so a child is one that started after its parent.
async function family(pid) {
  if (process.platform !== 'win32') return new Map([[pid, '']]);
  const out = await ask('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks) $($_.Name)" }']);
  const all = out.trim().split(/\r?\n/).map((line) => line.split(' ')).map(([id, parent, started, ...name]) => ({ id: Number(id), parent: Number(parent), started: BigInt(started || 0), name: name.join(' ') }));
  const found = all.filter((one) => one.id === pid);
  for (const one of found) found.push(...all.filter((next) => next.parent === one.id && next.started >= one.started && !found.includes(next)));
  return new Map(found.map(({ id, name }) => [id, name]));
}

// What Windows says these processes are connected to, other than this machine.
// A UDP port has no far end to show, so one open to the outside counts as well.
async function connections(pids) {
  if (process.platform !== 'win32') return ['The connections of a process can only be checked on Windows.'];
  return (await ask('netstat', ['-ano'])).split(/\r?\n/).flatMap((line) => {
    const [kind, here, there, ...rest] = line.trim().split(/\s+/);
    const pid = Number(rest.at(-1));
    if (!pids.has(pid)) return [];
    const who = `${pids.get(pid)} (process ${pid})`;
    const local = /^(127\.|\[::1\])/;
    if (kind === 'UDP') return local.test(here) ? [] : [`${who} has a UDP port open at ${here}.`];
    return rest[0] === 'LISTENING' || local.test(there) ? [] : [`${who} is connected to ${there}.`];
  });
}

// The browser that passed the proof (leaks.mjs) in this process, if any.
let proven = null;
export const proofPassed = (program) => { proven = program; };

// program, profile: the browser and a folder that does not exist yet.
// local: 'host:port' of this machine that a test may load from. open: public
// addresses may be loaded, once the proof has passed here. layers: only a proof
// leaves one out. forms: only a proof lets one be sent. gate: asked before a tab
// loads a page, also where a redirect leads; answers why not, or nothing.
export async function openBrowser({ program, profile, env, local = [], open = false, layers = LAYERS, forms = false, gate = null, switches = [] }) {
  if (existsSync(profile)) throw new Error('A fresh browser needs a profile folder of its own.');
  if (open && (proven !== program || forms || !LAYERS.every((name) => layers.includes(name)))) throw new Error('No public page is opened before the proof has passed in this process, with every layer.');
  const door = await openDoor({ local, open });
  const child = spawn(program, [...SWITCHES, ...switches, `--proxy-server=127.0.0.1:${door.port}`, `--user-data-dir=${profile}`, 'about:blank'], { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const [, , , toBrowser, fromBrowser] = child.stdio;

  const waiting = new Map();
  const sessions = new Map();
  const blocked = [];
  // While loading: what was failed and why, and everything else that was not a
  // plain GET, so that it can be known afterwards what left before the cut.
  const held = [];
  const sent = [];
  const submitted = new Set();
  const sockets = new Map();
  const problems = [];
  const contexts = new Map();
  const workers = new Map();
  let offline = false;
  let gone = null;
  const lost = () => {
    gone ??= new Error('The browser is closed.');
    for (const { failed } of waiting.values()) failed(gone);
    waiting.clear();
  };
  child.on('error', lost);
  const exited = new Promise((done) => { child.on('exit', () => { lost(); done(); }); child.on('error', done); });
  toBrowser.on('error', lost);
  fromBrowser.on('error', lost);

  let id = 0;
  const send = (method, params = {}, sessionId = undefined) => new Promise((done, failed) => {
    if (gone) return void failed(gone);
    waiting.set(id += 1, { done, failed, sessionId });
    toBrowser.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
  const attach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  // Takes one page, frame or worker offline. A kind that knows only one of the
  // two commands is offline by that one. With neither, the cut has failed.
  const disconnect = async (sessionId) => {
    const network = send('Network.enable', {}, sessionId);
    const done = await Promise.allSettled([
      Promise.all([network, send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, sessionId)]),
      send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId),
      send('Network.setBypassServiceWorker', { bypass: true }, sessionId),
      send('Page.addScriptToEvaluateOnNewDocument', { source: NO_NEW_WORKERS, runImmediately: true }, sessionId),
    ]);
    const session = sessions.get(sessionId);
    if (!session || gone) return;
    // A page's own worker knows neither: its requests are failed with the page's,
    // which the proof shows with this part of the cut alone.
    session.offline = session.type === 'worker' || done.slice(0, 2).some((d) => d.status === 'fulfilled');
    if (!session.offline) problems.push(`A ${session.type} could not be taken offline: ${done.map((d) => d.reason?.message).join('; ')}`);
  };
  // Being offline does not end a socket that is open already. Finds every one in a
  // page or worker, in each of its frames, and closes it: it takes nothing more. It
  // looks through all objects, for a page can hide the name WebSocket or change it,
  // and compares with the browser's own count, for a page can hide a socket as well.
  const hangUp = async (sessionId) => {
    const { type } = sessions.get(sessionId) ?? {};
    if (!['page', 'iframe', 'worker', 'shared_worker'].includes(type)) return;
    const places = [];
    contexts.set(sessionId, places);
    await send('Runtime.enable', {}, sessionId);
    contexts.delete(sessionId);
    let closing = 0;
    for (const contextId of places) {
      const { result } = await send('Runtime.evaluate', { expression: 'Object.getPrototypeOf({})', contextId }, sessionId);
      const { objects } = await send('Runtime.queryObjects', { prototypeObjectId: result.objectId }, sessionId);
      const left = await send('Runtime.callFunctionOn', { objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () {
        let open = 0; let closing = 0; const kind = Object.prototype.toString;
        for (const one of this) { try { if (kind.call(one) !== '[object WebSocket]') continue; one.close(); if (one.readyState < 2) open += 1; if (one.readyState === 2) closing += 1; } catch { /* the prototype itself, or another site's */ } }
        return { open, closing }; }` }, sessionId);
      if (left.exceptionDetails || left.result.value.open) problems.push(`A ${type} kept a socket open.`);
      closing += left.result.value?.closing ?? 0;
    }
    const open = () => sockets.get(sessionId)?.size ?? 0;
    for (let i = 0; i < 30 && open() > closing; i += 1) await new Promise((done) => setTimeout(done, 100));
    if (open() > closing) problems.push(`A ${type} has a socket that could not be found.`);
  };
  // Ends every service worker there is, and forgets them.
  const endServiceWorkers = async () => {
    const [page] = [...sessions].find(([, s]) => s.type === 'page') ?? [];
    const origins = new Set([...sessions.values()].filter((s) => s.type === 'service_worker' && /^https?:/.test(s.url)).map((s) => new URL(s.url).origin));
    for (const origin of origins) await send('Storage.clearDataForOrigin', { origin, storageTypes: 'service_workers' }, page);
    await send('ServiceWorker.enable', {}, page);
    await send('ServiceWorker.stopAllWorkers', {}, page);
    const running = () => [...workers.values()].some((status) => status !== 'stopped');
    for (let i = 0; i < 100 && running(); i += 1) await new Promise((done) => setTimeout(done, 100));
    if (running()) problems.push('A service worker did not stop.');
  };
  const arrived = async (sessionId, { type, targetId, url, openerId }, held) => {
    sessions.set(sessionId, { type, targetId, url, openerId });
    // A held page takes commands in the order they came, some only once it is let
    // go. So it is let go last, and nothing is waited for before that.
    const ready = offline && layers.includes('devtools') ? disconnect(sessionId) : null;
    const page = ['page', 'iframe'].includes(type);
    const rest = Promise.allSettled([
      send('Target.setAutoAttach', attach, sessionId),
      ...(ready ? [] : [send('Network.enable', {}, sessionId)]),
      ...(page && !ready && guarded ? [send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document' }] }, sessionId)] : []),
      ...(page ? [send('Page.enable', {}, sessionId), send('Page.addScriptToEvaluateOnNewDocument', { source: NO_PEERS, runImmediately: true }, sessionId)] : []),
    ]);
    if (held) send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    await Promise.all([ready, rest]);
  };
  const loads = new Map();
  const guarded = !forms || gate !== null;
  // Whether a form asked for this address. A page says so before it asks for it, so
  // every page is given a moment to answer first.
  const fromForm = async (url) => {
    const pages = [...sessions].filter(([, s]) => ['page', 'iframe'].includes(s.type));
    await Promise.race([Promise.allSettled(pages.map(([one]) => send('Runtime.evaluate', { expression: '0' }, one))), new Promise((done) => setTimeout(done, 1000))]);
    return submitted.has(url.split('#')[0]);
  };
  const cutOff = (requestId, request, kind, sessionId) => {
    blocked.push({ kind, to: `${request.method} ${request.url.split('?')[0]}`, body: `${request.url} ${request.postData ?? ''}` });
    send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }, sessionId).catch(() => {});
  };
  const paused = async ({ requestId, request, resourceType, frameId }, sessionId) => {
    if (!/^(https?|wss?|ftp):/i.test(request.url)) return void send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    if (offline) return cutOff(requestId, request, resourceType, sessionId);
    let why = '';
    if (!forms && (request.method !== 'GET' || await fromForm(request.url))) why = 'A form was not sent.';
    const { type, targetId, openerId } = sessions.get(sessionId) ?? {};
    // What opened a new window, a form or a link, is not said. No trial needs one.
    if (!why && !forms && openerId) why = 'A new window was not loaded.';
    if (!why && gate && type === 'page' && frameId === targetId) why = await gate(request.url).catch((error) => error.message);
    // The cut may have come meanwhile.
    if (offline) return cutOff(requestId, request, resourceType, sessionId);
    if (!why) return void send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    held.push({ why, to: `${request.method} ${request.url.split('?')[0]}` });
    send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId).catch(() => {});
  };
  const events = {
    'Target.attachedToTarget': ({ sessionId, targetInfo, waitingForDebugger }) => void arrived(sessionId, targetInfo, waitingForDebugger),
    'Target.detachedFromTarget': ({ sessionId }) => {
      sessions.delete(sessionId);
      sockets.delete(sessionId);
      for (const [key, call] of waiting) if (call.sessionId === sessionId) { waiting.delete(key); call.failed(new Error('That page or worker is gone.')); }
    },
    'Runtime.executionContextCreated': ({ context }, sessionId) => contexts.get(sessionId)?.push(context.id),
    'ServiceWorker.workerVersionUpdated': ({ versions }) => { for (const { versionId, runningStatus } of versions) workers.set(versionId, runningStatus); },
    'Page.loadEventFired': (_, sessionId) => loads.get(sessionId)?.(),
    'Fetch.requestPaused': (request, sessionId) => void paused(request, sessionId),
    'Page.frameRequestedNavigation': ({ reason, url }) => { if (/^formSubmission/.test(reason)) submitted.add(url.split('#')[0]); },
    'Network.requestWillBeSent': ({ request, type }) => { if (!offline && request.method !== 'GET') sent.push({ kind: type, to: `${request.method} ${request.url.split('?')[0]}`, at: Date.now() }); },
    'Network.webSocketCreated': ({ requestId, url }, sessionId) => sockets.set(sessionId, (sockets.get(sessionId) ?? new Map()).set(requestId, url)),
    'Network.webSocketClosed': ({ requestId }, sessionId) => sockets.get(sessionId)?.delete(requestId),
  };
  let rest = '';
  fromBrowser.setEncoding('utf8');
  fromBrowser.on('data', (data) => {
    const parts = `${rest}${data}`.split('\0');
    rest = parts.pop();
    for (const message of parts.map((part) => JSON.parse(part))) {
      if (message.method) events[message.method]?.(message.params, message.sessionId);
      const call = waiting.get(message.id);
      if (!call) continue;
      waiting.delete(message.id);
      if (message.error) call.failed(new Error(message.error.message));
      else call.done(message.result);
    }
  });

  let closing = null;
  const close = () => {
    closing ??= (async () => {
      const pids = child.pid && child.exitCode === null ? [...(await family(child.pid)).keys()] : [];
      // The browser itself first: it starts the others again, and would end the
      // normal way once they are gone.
      for (const pid of pids) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* gone already */ }
      }
      await exited;
      // The door goes last, so there was never a moment without it.
      await door.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
      if (existsSync(profile)) throw new Error('The browser profile could not be deleted.');
    })();
    return closing;
  };

  // One tab.
  const tab = (sessionId) => {
    const run = async (expression, byValue = true) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: byValue, userGesture: true }, sessionId);
      if (exceptionDetails) throw new Error(`Page script failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return byValue ? result.value : result.objectId;
    };
    // Waits for the page an action leads to.
    const navigating = async (action, wait = 45000) => {
      let timer;
      const load = new Promise((done) => {
        timer = setTimeout(() => done('The page did not finish loading.'), wait);
        loads.set(sessionId, () => done(''));
      });
      try {
        const result = await action();
        return result?.errorText || await load;
      } finally {
        clearTimeout(timer);
        loads.delete(sessionId);
      }
    };
    return {
      run, navigating,
      goto: (url) => navigating(() => send('Page.navigate', { url }, sessionId)),
      // Typing as a person's keyboard would, but without Enter or any other key.
      type: (text) => send('Input.insertText', { text }, sessionId),
      // One press of the pointer at a place in the window.
      click: async ({ x, y }) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId); },
      upload: async (expression, path) => send('DOM.setFileInputFiles', { objectId: await run(expression, false), files: [path] }, sessionId),
      front: () => send('Page.bringToFront', {}, sessionId),
      leave: () => send('Page.navigate', { url: 'about:blank' }, sessionId),
      shut: () => send('Target.closeTarget', { targetId: sessions.get(sessionId)?.targetId }),
      // Of the whole page, or of the window alone.
      screenshot: async (whole = true) => Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: whole }, sessionId)).data, 'base64'),
    };
  };

  try {
    await send('Target.setAutoAttach', attach);
    await send('Browser.setDownloadBehavior', { behavior: 'deny' });
    const newTab = async () => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      for (let i = 0; i < 200; i += 1) {
        const found = [...sessions].find(([, s]) => s.targetId === targetId);
        if (found) {
          await send('Runtime.runIfWaitingForDebugger', {}, found[0]);
          const made = tab(found[0]);
          // An address opened while the empty page still loads can be dropped.
          await made.run('new Promise((done) => { if (document.readyState === "complete") done(); else addEventListener("load", () => done()); })');
          return made;
        }
        await new Promise((done) => setTimeout(done, 25));
      }
      throw new Error('The browser did not answer.');
    };
    const page = await newTab();

    let passed = null;
    return {
      page, newTab, close, profile, blocked, held, sent,
      refused: () => door.state.refused,
      isCut: () => passed !== null,
      targets: () => [...sessions.values()].map((s) => s.type),
      // Connections of the browser itself to another machine. There are none at any
      // time: whatever it asks for goes through the door.
      direct: async () => connections(gone ? new Map() : await family(child.pid)),
      async cut() {
        if (passed !== null) throw new Error('This browser is cut off already.');
        // The door and what is behind it first. From here on nothing goes out,
        // however long the rest takes.
        if (layers.includes('door')) door.shut();
        passed = door.state.passed;
        if (layers.includes('uplink')) await door.kill();
        if (layers.includes('devtools')) {
          offline = true;
          await Promise.all([...sessions.keys()].map(disconnect));
          await endServiceWorkers();
          await Promise.all([...sessions.keys()].map((one) => hangUp(one).catch((error) => { if (sessions.has(one)) problems.push(`A ${sessions.get(one).type} was not checked for sockets: ${error.message}`); })));
        }
      },
      // Why the cut may not have held, or nothing. Ask before anything is typed
      // and again at the end. The connection list is Windows' own, and covers
      // this process and the one behind the door too.
      async leaks() {
        if (passed === null) return ['The browser was never cut off.'];
        const outside = await connections(new Map([[process.pid, 'This tool'], [door.pid, 'The process behind the door'], ...(gone ? [] : await family(child.pid))]));
        const found = [...problems];
        if (layers.includes('door') && door.state.passed !== passed) found.push(`${door.state.passed - passed} connections were passed on after the cut.`);
        if (layers.includes('uplink') && door.running()) found.push('The process behind the door is still there.');
        if (layers.includes('devtools')) for (const s of sessions.values()) if (!s.offline) found.push(`A ${s.type} is not offline yet.`);
        return [...found, ...outside];
      },
      // A normal shutdown, with every unload handler. Only a proof wants it.
      quit: async () => { await send('Browser.close').catch(() => {}); await exited; },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// A headless browser that is online once and then never again.
//
// Use a plain Chromium, such as the one Playwright installs. Edge talks to
// Microsoft past any proxy it is given, so the proof (leaks.mjs) turns it down.
//
// Everything it asks the network for goes through a proxy in this process. While
// loading, the proxy passes public addresses, and this machine's only where a
// test names them. cut() ends that for good in two ways that do not depend on
// each other:
//   proxy     every open connection is dropped and every later one refused
//   devtools  every page, frame and worker is offline, and each request it still
//             makes is failed before it starts. New ones are held until they are
// There is no way back online: read what you need, then close(), which kills the
// browser and deletes its profile.
import { execFileSync, spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, request as forward } from 'node:http';
import net, { BlockList } from 'node:net';
import { join } from 'node:path';

// The newest Chromium that Playwright has put on this machine, or the one named.
export function findChromium(env = process.env) {
  if (env.TAPJOB_CHROMIUM) return existsSync(env.TAPJOB_CHROMIUM) ? env.TAPJOB_CHROMIUM : null;
  const root = join(env.LOCALAPPDATA ?? '', 'ms-playwright');
  const versions = existsSync(root) ? readdirSync(root).filter((name) => /^chromium-\d+$/.test(name)) : [];
  return versions.sort((a, b) => b.split('-')[1] - a.split('-')[1]).map((name) => join(root, name, 'chrome-win64', 'chrome.exe')).find((path) => existsSync(path)) ?? null;
}

const PRIVATE = new BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 8], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(address, bits, 'ipv6');
// The address to connect to, or null for one that is not public.
async function publicAddress(host) {
  const found = await lookup(host.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
  const open = found.filter(({ address, family }) => !PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4'));
  return open.length === found.length && open.length ? (open.find((a) => a.family === 4) ?? open[0]).address : null;
}

async function openProxy({ local, open }) {
  const state = { cut: false, passed: 0, refused: [] };
  const sockets = new Set();
  const keep = (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    return socket;
  };
  // Where a request may go, decided again after every wait.
  const route = async (host, port) => {
    if (state.cut) return null;
    if (local.has(`${host}:${port}`)) return '127.0.0.1';
    if (!open || ![80, 443].includes(Number(port))) return null;
    const address = await publicAddress(host);
    return state.cut ? null : address;
  };
  const refuse = (what, socket) => {
    if (state.cut) state.refused.push(what);
    socket.destroy();
  };
  const server = createServer(async (request, response) => {
    const url = URL.canParse(request.url) ? new URL(request.url) : null;
    const host = url?.protocol === 'http:' ? await route(url.hostname, url.port || 80) : null;
    if (!host) return void refuse(`${request.method} ${url?.host ?? ''}`, request.socket);
    const { 'proxy-connection': _, ...headers } = request.headers;
    state.passed += 1;
    const onward = forward({ host, port: url.port || 80, method: request.method, path: `${url.pathname}${url.search}`, headers, agent: false }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    onward.on('socket', keep);
    onward.on('error', () => response.destroy());
    request.pipe(onward);
  });
  // https and web sockets.
  server.on('connect', async (request, socket, head) => {
    keep(socket);
    const [, name, port] = /^(.*):(\d+)$/.exec(request.url) ?? [];
    const host = name && await route(name, port);
    if (!host || socket.destroyed) return void refuse(`CONNECT ${request.url}`, socket);
    state.passed += 1;
    const onward = keep(net.connect(Number(port), host, () => {
      if (state.cut) return void onward.destroy();
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      onward.write(head);
      onward.pipe(socket);
      socket.pipe(onward);
    }));
    onward.on('close', () => socket.destroy());
    socket.on('close', () => onward.destroy());
  });
  server.on('connection', keep);
  server.on('clientError', (_, socket) => socket.destroy());
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    state, port: server.address().port,
    // It goes on listening, so that no other program can take its port.
    cut() {
      state.cut = true;
      // Reset, so nothing still waiting in a connection is sent either.
      for (const socket of sockets) socket.resetAndDestroy();
      return state.passed;
    },
    close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); for (const socket of sockets) socket.destroy(); }),
  };
}

// WebRTC would send its own packets past a proxy. The switches stop them, and
// pages are not offered it either.
const NO_PEERS = 'for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) delete globalThis[name];';
const SWITCHES = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking',
  '--disable-component-update', '--disable-domain-reliability', '--disable-breakpad', '--disable-crash-reporter', '--no-pings', '--disable-quic', '--disable-spell-checking',
  '--disable-features=MediaRouter,DialMediaRouteProvider,WebTransport,AutofillServerCommunication,OptimizationHints',
  '--media-router=0', '--auth-server-allowlist=_', '--proxy-bypass-list=<-loopback>', '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--force-webrtc-ip-handling-policy',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--window-size=1366,2400', '--remote-debugging-pipe',
];

// Every process under this one, as a map from ID to name. Windows uses the numbers
// again, so a child is one that started after its parent.
function family(pid) {
  if (process.platform !== 'win32') return new Map([[pid, '']]);
  const out = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks) $($_.Name)" }'], { encoding: 'utf8', windowsHide: true });
  const all = out.trim().split(/\r?\n/).map((line) => line.split(' ')).map(([id, parent, started, ...name]) => ({ id: Number(id), parent: Number(parent), started: BigInt(started || 0), name: name.join(' ') }));
  const found = all.filter((one) => one.id === pid);
  for (const one of found) found.push(...all.filter((next) => next.parent === one.id && next.started >= one.started && !found.includes(next)));
  return new Map(found.map(({ id, name }) => [id, name]));
}

// What Windows says these processes are connected to, other than this machine.
// A UDP port has no far end to show, so one open to the outside counts as well.
function connections(pids) {
  if (process.platform !== 'win32') return ['The connections of a process can only be checked on Windows.'];
  return execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).flatMap((line) => {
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
// leaves one out.
export async function openBrowser({ program, profile, env, local = [], open = false, layers = ['proxy', 'devtools'], switches = [] }) {
  if (existsSync(profile)) throw new Error('A fresh browser needs a profile folder of its own.');
  if (open && (proven !== program || layers.length < 2)) throw new Error('No public page is opened before the proof has passed in this process, with both layers.');
  const proxy = await openProxy({ local: new Set(local), open });
  const child = spawn(program, [...SWITCHES, ...switches, `--proxy-server=127.0.0.1:${proxy.port}`, `--user-data-dir=${profile}`, 'about:blank'], { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const [, , , toBrowser, fromBrowser] = child.stdio;

  const waiting = new Map();
  const sessions = new Map();
  const blocked = [];
  const problems = [];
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
    ]);
    const session = sessions.get(sessionId);
    if (!session || gone) return;
    // A page's own worker knows neither: its requests are failed with the page's,
    // which the proof shows with this half of the cut alone.
    session.offline = session.type === 'worker' || done.some((d) => d.status === 'fulfilled');
    if (!session.offline) problems.push(`A ${session.type} could not be taken offline: ${done.map((d) => d.reason?.message).join('; ')}`);
  };
  const arrived = async (sessionId, { type, targetId, url }, held) => {
    sessions.set(sessionId, { type, targetId, url });
    // A held page takes commands in the order they came, some only once it is let
    // go. So it is let go last, and nothing is waited for before that.
    const ready = offline && layers.includes('devtools') ? disconnect(sessionId) : null;
    const rest = Promise.allSettled([
      send('Target.setAutoAttach', attach, sessionId),
      ...(['page', 'iframe'].includes(type) ? [send('Page.enable', {}, sessionId), send('Page.addScriptToEvaluateOnNewDocument', { source: NO_PEERS, runImmediately: true }, sessionId)] : []),
    ]);
    if (held) send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    await Promise.all([ready, rest]);
  };
  const loads = new Map();
  const events = {
    'Target.attachedToTarget': ({ sessionId, targetInfo, waitingForDebugger }) => void arrived(sessionId, targetInfo, waitingForDebugger),
    'Target.detachedFromTarget': ({ sessionId }) => {
      sessions.delete(sessionId);
      for (const [key, call] of waiting) if (call.sessionId === sessionId) { waiting.delete(key); call.failed(new Error('That page or worker is gone.')); }
    },
    'Page.loadEventFired': (_, sessionId) => loads.get(sessionId)?.(),
    'Fetch.requestPaused': ({ requestId, request, resourceType }, sessionId) => {
      if (/^(https?|wss?|ftp):/i.test(request.url)) {
        blocked.push(resourceType);
        send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }, sessionId).catch(() => {});
      } else send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    },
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
      const pids = child.pid && child.exitCode === null ? [...family(child.pid).keys()] : [];
      for (const pid of pids.toReversed()) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* gone already */ }
      }
      await exited;
      // The proxy goes last, so there was never a moment without it.
      await proxy.close();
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
      upload: async (expression, path) => send('DOM.setFileInputFiles', { objectId: await run(expression, false), files: [path] }, sessionId),
      front: () => send('Page.bringToFront', {}, sessionId),
      leave: () => send('Page.navigate', { url: 'about:blank' }, sessionId),
      shut: () => send('Target.closeTarget', { targetId: sessions.get(sessionId)?.targetId }),
      screenshot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sessionId)).data, 'base64'),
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
          return tab(found[0]);
        }
        await new Promise((done) => setTimeout(done, 25));
      }
      throw new Error('The browser did not answer.');
    };
    const page = await newTab();

    let passed = null;
    return {
      page, newTab, close, profile, blocked,
      refused: proxy.state.refused,
      isCut: () => passed !== null,
      targets: () => [...sessions.values()].map((s) => s.type),
      // Connections of the browser itself to another machine. There are none at any
      // time: whatever it asks for goes through the proxy.
      direct: () => connections(gone ? new Map() : family(child.pid)),
      async cut() {
        if (passed !== null) throw new Error('This browser is cut off already.');
        offline = true;
        passed = layers.includes('proxy') ? proxy.cut() : proxy.state.passed;
        if (layers.includes('devtools')) await Promise.all([...sessions.keys()].map(disconnect));
      },
      // Why the cut may not have held, or nothing. Ask before anything is typed
      // and again at the end. The connection table is Windows' own, and covers
      // this process, which holds the proxy, too.
      leaks() {
        if (passed === null) return ['The browser was never cut off.'];
        const found = [...problems];
        if (proxy.state.passed !== passed) found.push(`${proxy.state.passed - passed} connections were passed on after the cut.`);
        if (layers.includes('devtools')) for (const s of sessions.values()) if (!s.offline) found.push(`A ${s.type} is not offline yet.`);
        return [...found, ...connections(new Map([[process.pid, 'This tool'], ...(gone ? [] : family(child.pid))]))];
      },
      // A normal shutdown, with every unload handler. Only a proof wants it.
      quit: async () => { await send('Browser.close').catch(() => {}); await exited; },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// A headless Edge of the rehearsal's own, driven over a pipe, so there is no
// debugging port for a page to reach and Edge closes when this process ends.
// Everything it asks the network for, this machine included, goes through a
// proxy here that passes only the exact origins it was told to allow.
import { spawn, execFileSync } from 'node:child_process';
import { createServer, request as forward } from 'node:http';
import { rm } from 'node:fs/promises';

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};
// WebRTC would send its own packets past a proxy. The switch below stops them,
// and pages are not offered it either.
const NO_PEERS = 'for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete globalThis[name];';

async function openProxy(allowed) {
  const refused = [];
  const server = createServer((request, response) => {
    const url = URL.canParse(request.url) ? new URL(request.url) : null;
    if (!url || url.protocol !== 'http:' || !allowed.has(url.origin)) {
      refused.push(request.url.slice(0, 200));
      return void request.socket.destroy();
    }
    const { 'proxy-connection': _, ...headers } = request.headers;
    const onward = forward({ host: '127.0.0.1', port: url.port, method: request.method, path: `${url.pathname}${url.search}`, headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    onward.on('error', () => response.destroy());
    request.pipe(onward);
  });
  // Tunnels carry https and web sockets. No practice site has either.
  server.on('connect', (request, socket) => {
    refused.push(request.url.slice(0, 200));
    socket.destroy();
  });
  server.on('clientError', (_, socket) => socket.destroy());
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    refused, port: server.address().port,
    close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
  };
}

export async function openBrowser({ edge, profile, env = process.env }) {
  const allowed = new Set();
  const proxy = await openProxy(allowed);
  const child = spawn(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-quic', `--proxy-server=127.0.0.1:${proxy.port}`, '--proxy-bypass-list=<-loopback>',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank',
  ], { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const [, , , toBrowser, fromBrowser] = child.stdio;

  const waiting = new Map();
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

  let closing = null;
  const close = () => {
    closing ??= (async () => {
      try {
        // Only the browser this call started, and its children.
        if (child.exitCode === null && child.pid) {
          if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
          else child.kill('SIGKILL');
        }
      } catch {
        child.kill();
      }
      await exited;
      await proxy.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
    })();
    return closing;
  };

  try {
    let id = 0;
    let session;
    let loaded = () => {};
    let tell = () => {};
    const allows = (url) => url === 'about:blank' || allowed.has(originOf(url));
    // Every address outside the practice a page asked for, by any route, before
    // the proxy stops it. The proxy alone cannot say: Edge has requests of its own.
    const OWN = /^(about|blob|data|javascript|chrome-error):/;
    const wanted = (url) => { if (url && !OWN.test(url) && !allows(url.replace(/^ws/, 'http'))) tell(url); };
    const watch = (sessionId) => Promise.all([
      ...['Network.enable', 'Log.enable'].map((method) => send(method, {}, sessionId)),
      send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId),
      send('Runtime.runIfWaitingForDebugger', {}, sessionId),
    ].map((asked) => asked.catch(() => {})));
    const heard = {
      'Page.loadEventFired': (_, from) => { if (from === session) loaded(); },
      'Network.requestWillBeSent': ({ request }) => wanted(request.url),
      'Network.webSocketCreated': ({ url }) => wanted(url),
      'Page.windowOpen': ({ url }) => wanted(url),
      'Target.attachedToTarget': ({ sessionId, targetInfo }) => { wanted(targetInfo.url); if (session) watch(sessionId); },
      // A page may not even ask for a file or a page of the browser.
      'Log.entryAdded': ({ entry }) => wanted(/^Not allowed to load local resource: (\S+)/.exec(entry.text)?.[1]),
    };
    let rest = '';
    fromBrowser.setEncoding('utf8');
    fromBrowser.on('data', (data) => {
      const parts = `${rest}${data}`.split('\0');
      rest = parts.pop();
      for (const message of parts.map((part) => JSON.parse(part))) {
        heard[message.method]?.(message.params, message.sessionId);
        const call = waiting.get(message.id);
        if (!call) continue;
        waiting.delete(message.id);
        if (message.error) call.failed(new Error(message.error.message));
        else call.done(message.result);
      }
    });
    const send = (method, params = {}, sessionId = session) => new Promise((done, failed) => {
      if (gone) return void failed(gone);
      waiting.set(id += 1, { done, failed });
      toBrowser.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
    let target;
    for (let i = 0; i < 300 && !target; i += 1) {
      target = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'page');
      if (!target) await new Promise((done) => setTimeout(done, 100));
    }
    if (!target) throw new Error('The browser did not answer.');
    await send('Browser.setDownloadBehavior', { behavior: 'deny' });
    session = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    await send('Page.enable');
    await watch(session);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: NO_PEERS, runImmediately: true });

    const run = async (expression, byValue = true) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: byValue });
      if (exceptionDetails) throw new Error(`Page script failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return byValue ? result.value : result.objectId;
    };
    // Waits for the page an action leads to.
    const navigating = async (action) => {
      const load = new Promise((done, failed) => {
        const timer = setTimeout(() => failed(new Error('The page did not load.')), 20000);
        loaded = () => { clearTimeout(timer); done(); };
      });
      const result = await action();
      if (result?.errorText) {
        loaded();
        return result.errorText;
      }
      await load;
      return '';
    };
    // Straight to the network, to see what stops there. Only a check uses this.
    const attempt = (url) => navigating(() => send('Page.navigate', { url }));
    return {
      run, attempt, allows, profile, refused: proxy.refused,
      onOutside: (listener) => { tell = listener; },
      allow: (...urls) => { for (const url of urls) allowed.add(originOf(url)); },
      forbid: (...urls) => { for (const url of urls) allowed.delete(originOf(url)); },
      goto: async (url) => (allows(url) ? attempt(url) : 'this browser opens the practice sites only'),
      // A click that leads to another page.
      click: (selector) => navigating(() => run(`void setTimeout(() => document.querySelector(${JSON.stringify(selector)}).click(), 0)`)),
      upload: async (expression, path) => {
        const objectId = await run(expression, false);
        await send('DOM.setFileInputFiles', { objectId, files: [path] });
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

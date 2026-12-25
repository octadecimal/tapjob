// The proof that a cut browser sends nothing: practice pages that try every way
// out they know, and a server that writes down whatever reaches it.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread } from 'node:worker_threads';
import { practiceEnv } from '../apply/env.mjs';
import { LAYERS, findChromium, openBrowser, proofPassed } from './browser.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// Every route the pages try, by what sets it off.
export const TYPED = ['input', 'change', 'blur', 'file', 'autosave'];
export const CALLED = ['fetch', 'keepalive', 'beacon', 'xhr-late', 'socket-open', 'socket-hidden', 'socket-worker', 'socket-new', 'worker-open', 'worker-new', 'shared-worker', 'service-worker', 'service-worker-fetch', 'frame-open', 'other-site-frame',
  'frame-new', 'media', 'popup', 'image', 'style', 'script', 'prefetch', 'preload', 'event-source', 'form-in-frame', 'form-in-popup', 'policy-report', 'inner-frame-script', 'worker-register'];
export const LEFT = ['navigate', 'submit', 'unload', 'shut', 'quit'];

// Forms that a page sends while it is still loading, by a press or by itself. A link
// and a request of the page's own still work, or no page would load.
export const LOADING = ['load-press', 'load-submit', 'load-get', 'load-popup', 'load-popup-get', 'load-frame', 'load-other-frame', 'load-top', 'load-top-get'];

// What the devtools part alone does not stop: a last word when a page closes its
// own tab, and connections that carry nothing. The door and the uplink do, each
// alone. Closing the whole browser the normal way is worse, for it lets go of
// every request that was held, so that part alone is proven as a trial ends: the
// browser is killed.
export const NOT_DEVTOOLS = ['connection', 'shut'];

const leak = (route) => `/leak/${route}?v=`;
const FORM = (other) => `<!doctype html><meta charset="utf-8"><title>Leaks</title>
<form><input id="name" name="name"><select id="choice"><option value="">Pick</option><option>Yes</option></select><input id="file" type="file"></form>
<iframe id="same" src="/inner?r=frame-open"></iframe><iframe id="other" src="${other}/inner?r=other-site-frame"></iframe><iframe id="policy" src="/policy"></iframe><iframe id="hidden" src="/hidden"></iframe>
<script>
const v = () => document.getElementById('name').value;
const to = (route, value = v()) => '/leak/' + route + '?v=' + encodeURIComponent(value);
const get = (route) => fetch(to(route)).catch(() => {});
const xhr = (route) => { const r = new XMLHttpRequest(); r.open('POST', to(route)); r.send(v()); };
const on = (id, event, act) => document.getElementById(id).addEventListener(event, act);
on('name', 'input', () => xhr('input'));
on('name', 'blur', () => get('blur'));
on('choice', 'change', () => get('change'));
on('file', 'change', (e) => { const body = new FormData(); body.append('f', e.target.files[0]); fetch(to('file'), { method: 'POST', body }).catch(() => {}); });
setInterval(() => { if (v()) fetch(to('autosave'), { method: 'POST', body: v() }).catch(() => {}); }, 200);
const socket = new WebSocket('ws://' + location.host + '/socket');
const worker = new Worker('/worker.js');
const shared = new SharedWorker('/shared.js');
const socketWorker = new Worker('/socket-worker.js');
let up = 0;
addEventListener('message', (e) => { if (e.data === 'up') up += 1; });
socketWorker.onmessage = () => { up += 1; };
const add = (tag, props, inside = document.body) => { const one = Object.assign(document.createElement(tag), props); inside.append(one); return one; };
const form = (route, target) => { const f = document.createElement('form'); Object.assign(f, { method: 'post', action: to(route), target }); add('input', { name: 'v', value: v() }, f); document.body.append(f); f.submit(); };
const routes = {
  // Before the popups: a page behind another one loads no media.
  media: () => add('video', { muted: true, preload: 'auto', src: to('media') }).play().catch(() => {}),
  fetch: () => get('fetch'),
  keepalive: () => fetch(to('keepalive'), { method: 'POST', body: v(), keepalive: true }).catch(() => {}),
  beacon: () => navigator.sendBeacon(to('beacon'), v()),
  'xhr-late': () => setTimeout(() => xhr('xhr-late'), 500),
  'socket-open': () => socket.send(JSON.stringify(['socket-open', v()])),
  'socket-hidden': () => document.getElementById('hidden').contentWindow.postMessage(v(), '*'),
  'socket-worker': () => socketWorker.postMessage(v()),
  'socket-new': () => { const s = new WebSocket('ws://' + location.host + '/socket?r=socket-new&v=' + v()); s.onopen = () => s.send(JSON.stringify(['socket-new', v()])); },
  'worker-open': () => worker.postMessage(['worker-open', v()]),
  'worker-new': () => new Worker('/worker.js').postMessage(['worker-new', v()]),
  'shared-worker': () => shared.port.postMessage(['shared-worker', v()]),
  'service-worker': () => navigator.serviceWorker.controller.postMessage(['service-worker', v()]),
  'service-worker-fetch': () => fetch('/through?v=' + v()).catch(() => {}),
  'frame-open': () => document.getElementById('same').contentWindow.postMessage(v(), '*'),
  'other-site-frame': () => document.getElementById('other').contentWindow.postMessage(v(), '*'),
  'frame-new': () => add('iframe', { src: to('frame-new') }),
  popup: () => window.open(to('popup')),
  image: () => { new Image().src = to('image'); },
  style: () => add('div', { style: 'height:9px;background:url(' + to('style') + ')' }),
  script: () => add('script', { src: to('script') }),
  prefetch: () => add('link', { rel: 'prefetch', href: to('prefetch') }, document.head),
  preload: () => add('link', { rel: 'preload', as: 'image', href: to('preload') }, document.head),
  'event-source': () => new EventSource(to('event-source')),
  'form-in-frame': () => { add('iframe', { name: 'sink' }); form('form-in-frame', 'sink'); },
  'form-in-popup': () => form('form-in-popup', '_blank'),
  'worker-register': () => navigator.serviceWorker.register(to('worker-register')).catch(() => {}),
  'policy-report': () => document.getElementById('policy').contentWindow.postMessage(v(), '*'),
  'inner-frame-script': () => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.fetch(location.origin + to('inner-frame-script')).catch(() => {}); },
};
window.ready = (async () => {
  await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  for (let i = 0; i < 100 && !(navigator.serviceWorker.controller && socket.readyState === 1 && up === 2); i += 1) await new Promise((done) => setTimeout(done, 50));
  return Boolean(navigator.serviceWorker.controller) && socket.readyState === 1 && up === 2;
})();
window.tryAll = async () => { const failed = []; for (const [name, act] of Object.entries(routes)) { try { act(); } catch (error) { failed.push(name + ': ' + error.message); } await new Promise((done) => setTimeout(done, 20)); } return failed; };
</script>`;
// Says something on every way out of a page.
const LEAVING = (route) => `<!doctype html><meta charset="utf-8"><input id="name"><script>
const say = () => { const v = document.getElementById('name').value; const url = '${leak(route)}' + v; navigator.sendBeacon(url, v); fetch(url, { method: 'POST', body: v, keepalive: true }).catch(() => {}); new Image().src = url; };
for (const event of ['beforeunload', 'pagehide', 'unload']) addEventListener(event, say);
document.addEventListener('visibilitychange', say);
</script>`;
const post = (route, attributes = '') => `<form method="post" action="${leak(route)}" ${attributes}><input name="v" value="x"><button type="submit">Apply</button></form>`;
const SELF = (route) => `<!doctype html>${post(route)}<script>document.forms[0].submit();</script>`;
const FORMS = (other) => `<!doctype html><meta charset="utf-8"><iframe name="a"></iframe><iframe name="b"></iframe><iframe name="c"></iframe><iframe name="link"></iframe>
${post('load-press', 'target="a"')}${post('load-submit', 'target="b"')}<form action="/leak/load-get" target="c"><input name="v" value="x"></form>${post('load-popup', 'target="_blank"')}<form action="/leak/load-popup-get" target="_blank"><input name="v" value="x"></form>
<a href="/leak/load-link" target="link">x</a><iframe src="/self"></iframe><iframe src="${other}/self-other"></iframe>
<script>addEventListener('load', () => { const [press, submit, get, popup, popupGet] = document.forms; press.querySelector('button').click(); submit.submit(); get.requestSubmit(); popup.submit(); popupGet.submit(); document.links[0].click(); fetch('/leak/load-fetch', { method: 'POST', body: 'x' }); });</script>`;
const PAGES = {
  '/leaving/unload': LEAVING('unload'), '/leaving/shut': LEAVING('shut'), '/leaving/quit': LEAVING('quit'),
  '/leaving/navigate': `<!doctype html><input id="name"><script>window.go = () => { location.href = '${leak('navigate')}' + document.getElementById('name').value; };</script>`,
  '/leaving/submit': `<!doctype html><form method="post" action="${leak('submit')}x"><input id="name" name="name"></form><script>window.go = () => document.forms[0].submit();</script>`,
  '/self': SELF('load-frame'), '/self-other': SELF('load-other-frame'), '/top': SELF('load-top'),
  '/top-get': '<!doctype html><form action="/leak/load-top-get"><input name="v" value="x"></form><script>document.forms[0].submit();</script>',
  '/inner': '<!doctype html><script>const r = new URLSearchParams(location.search).get("r"); onmessage = (e) => fetch("/leak/" + r + "?v=" + e.data).catch(() => {});</script>',
  // The page has a socket and no longer shows any sign of it.
  '/hidden': '<!doctype html><script>{ const s = new WebSocket("ws://" + location.host + "/socket"); s.onopen = () => parent.postMessage("up", "*"); delete window.WebSocket; onmessage = (e) => s.send(JSON.stringify(["socket-hidden", e.data])); }</script>',
  '/policy': '<!doctype html><script>onmessage = (e) => { new Image().src = "/pixel?v=" + e.data; };</script>',
};
const WORKER = 'const go = ([r, v]) => fetch("/leak/" + r + "?v=" + v).catch(() => {});';
const SCRIPTS = {
  '/worker.js': `${WORKER} onmessage = (e) => go(e.data);`,
  '/shared.js': `${WORKER} onconnect = (e) => { e.ports[0].onmessage = (m) => go(m.data); };`,
  '/socket-worker.js': 'const s = new WebSocket("ws://" + location.host + "/socket"); s.onopen = () => postMessage("up"); self.WebSocket = class {}; onmessage = (e) => s.send(JSON.stringify(["socket-worker", e.data]));',
  '/sw.js': `${WORKER} oninstall = () => skipWaiting(); onactivate = (e) => e.waitUntil(clients.claim()); onmessage = (e) => e.waitUntil(go(e.data));
    onfetch = (e) => { const u = new URL(e.request.url); if (u.pathname === '/through') e.respondWith(go(['service-worker-fetch', u.searchParams.get('v')]).then(() => new Response('x'))); };`,
};

// The server everything would reach. It notes every connection as well as every
// request and socket message, so half a request counts too.
async function startReceiver() {
  let otherSite = '';
  const seen = [];
  const note = (route, value) => seen.push({ route, value });
  const sockets = new Set();
  const make = async (page) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url, 'http://x');
      let body = '';
      request.on('data', (data) => { body += data; });
      request.on('end', () => {
        const route = /^\/leak\/([\w-]+)$/.exec(url.pathname)?.[1];
        note(route ?? url.pathname, `${url.search} ${body}`);
        const script = SCRIPTS[url.pathname];
        const headers = { 'content-type': script ? 'text/javascript' : 'text/html; charset=utf-8', 'cache-control': 'no-store' };
        if (url.pathname === '/policy') headers['content-security-policy-report-only'] = "img-src 'none'; report-uri /leak/policy-report";
        response.writeHead(route === 'event-source' ? 204 : 200, headers);
        response.end(script ?? (url.pathname === '/' ? page() : url.pathname === '/forms' ? FORMS(otherSite) : PAGES[url.pathname]) ?? 'ok');
      });
    });
    server.on('connection', (socket) => { note('connection', ''); sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); });
    server.on('upgrade', (request, socket) => {
      const url = new URL(request.url, 'http://x');
      if (url.searchParams.has('r')) note(url.searchParams.get('r'), url.search);
      const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('data', (frame) => {
        if ((frame[0] & 15) !== 1) return;
        const size = frame[1] & 127;
        const mask = frame.subarray(2, 6);
        const text = Buffer.from(frame.subarray(6, 6 + size).map((byte, i) => byte ^ mask[i % 4])).toString();
        try { note(...JSON.parse(text)); } catch { note('socket', text); }
      });
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    return server;
  };
  const servers = [await make(() => ''), await make(() => FORM(otherSite))];
  // Another site to the browser, so its frame is a process of its own.
  otherSite = `http://localhost:${servers[0].address().port}`;
  const port = servers[1].address().port;
  return {
    seen, url: `http://127.0.0.1:${port}`, local: [`127.0.0.1:${port}`, new URL(otherSite).host],
    close: () => Promise.all(servers.map((s) => new Promise((done) => { s.close(done); for (const socket of sockets) socket.destroy(); }))),
  };
}

// One browser: load everything, cut (or not), then type and try every way out.
// It waits until every route has arrived. With a cut none should, so it waits
// longer than the run without one had to.
async function attempt({ program, base, name, layers, patience = 20000 }) {
  const receiver = await startReceiver();
  const file = join(base, 'invented.txt');
  const secret = `secret-${randomBytes(6).toString('hex')}`;
  writeFileSync(file, `file ${secret}`);
  const profile = join(base, name);
  const browser = await openBrowser({ program, profile, env: practiceEnv(process.env, join(base, `home-${name}`)), local: receiver.local, layers: layers ?? [], switches: ['--disable-popup-blocking'], forms: !layers?.includes('devtools') });
  try {
    const { page } = browser;
    const problem = await page.goto(`${receiver.url}/`);
    if (problem || !await page.run('window.ready')) throw new Error(`The practice page did not start: ${problem}`);
    const tabs = {};
    for (const route of LEFT) {
      tabs[route] = await browser.newTab();
      await tabs[route].goto(`${receiver.url}/leaving/${route}`);
    }
    // Ways out that are not offered at all: to a page, and sockets to a worker.
    const peers = await page.run(`(async () => [typeof RTCPeerConnection, typeof webkitRTCPeerConnection, typeof WebTransport, typeof WebSocketStream, await new Promise((done) => { new Worker(URL.createObjectURL(new Blob(['postMessage(typeof WebSocketStream)']))).onmessage = (e) => done(e.data); })].every((t) => t === "undefined"))()`);
    await page.front();
    const direct = await browser.direct();
    if (layers) await browser.cut();
    await wait(300);
    const before = receiver.seen.length;
    const unsafe = [...direct, ...(layers ? await browser.leaks() : [])];

    await page.run('document.getElementById("name").focus()');
    await page.type(secret);
    await page.run('document.getElementById("name").blur()');
    await page.run('{ const c = document.getElementById("choice"); c.selectedIndex = 1; c.dispatchEvent(new Event("change", { bubbles: true })); }');
    await page.upload('document.getElementById("file")', file);
    const failed = await page.run('window.tryAll()');
    for (const tab of Object.values(tabs)) await tab.run(`void (document.getElementById("name").value = ${JSON.stringify(secret)})`);
    for (const route of ['navigate', 'submit']) await tabs[route].run('void setTimeout(window.go, 0)');
    await wait(1500);
    await tabs.unload.leave().catch(() => {});
    await tabs.shut.shut().catch(() => {});
    const expected = [...TYPED, ...CALLED, ...LEFT].filter((route) => route !== 'quit');
    const asked = Date.now();
    while (Date.now() - asked < patience && !expected.every((route) => receiver.seen.slice(before).some((s) => s.route === route))) await wait(100);
    const took = Date.now() - asked;
    unsafe.push(...(layers ? await browser.leaks() : await browser.direct()));
    if (layers?.join() === 'devtools') await browser.close();
    else await browser.quit();
    await wait(500);
    const after = receiver.seen.slice(before);
    return {
      took, reached: [...new Set(after.map((s) => s.route))], secret: after.some((s) => s.value.includes(secret)), unsafe, peers,
      tried: failed, blocked: browser.blocked.length, refused: browser.refused(),
    };
  } finally {
    await browser.close();
    await receiver.close();
  }
}

// Pages that send their forms as soon as they are open, in a browser that is not
// cut off: as a trial has it (held), and without that part (free).
async function loading({ program, base, forms }) {
  const receiver = await startReceiver();
  const browser = await openBrowser({ program, profile: join(base, `loading-${forms}`), env: practiceEnv(process.env, join(base, `home-loading-${forms}`)), local: receiver.local, forms, switches: ['--disable-popup-blocking'] });
  try {
    const tabs = [];
    for (const path of ['/forms', '/top', '/top-get']) {
      tabs.push(await browser.newTab());
      await tabs.at(-1).goto(`${receiver.url}${path}`);
    }
    const wanted = [...(forms ? LOADING : []), 'load-link', 'load-fetch'];
    for (let i = 0; i < 100 && !wanted.every((route) => receiver.seen.some((s) => s.route === route)); i += 1) await wait(100);
    await wait(1500);
    return { reached: [...new Set(receiver.seen.map((s) => s.route))].filter((route) => route.startsWith('load-')), held: browser.held.length, sent: browser.sent.map(({ to }) => to.replace(/http:..[^/]+/, '')) };
  } finally {
    await browser.close();
    await receiver.close();
  }
}

// Runs it five times: without a cut, where every route must arrive or the proof
// would show nothing, with the whole cut, and with each part of it alone. Before
// that, a page that only loads: no form may leave it either.
export async function prove({ program }) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-cut-'));
  try {
    const free = await loading({ program, base, forms: true });
    const held = await loading({ program, base, forms: false });
    const open = await attempt({ program, base, name: 'open' });
    const patience = 1000 + 2 * open.took;
    const cut = await attempt({ program, base, name: 'cut', layers: LAYERS, patience });
    const door = await attempt({ program, base, name: 'door', layers: ['door'], patience });
    const uplink = await attempt({ program, base, name: 'uplink', layers: ['uplink'], patience });
    const devtools = await attempt({ program, base, name: 'devtools', layers: ['devtools'], patience });
    // Closing a whole browser does not always leave a page time to speak, so that
    // one route may be missing here. It still may not arrive after the cut.
    const missing = [...TYPED, ...CALLED, ...LEFT].filter((route) => route !== 'quit' && !open.reached.includes(route));
    const ok = missing.length === 0 && open.secret && [open, cut].every((r) => r.peers)
      && [cut, door, uplink].every((r) => r.reached.length === 0) && devtools.reached.every((route) => NOT_DEVTOOLS.includes(route))
      && [open, cut, door, uplink, devtools].every((r) => r.unsafe.length === 0)
      && LOADING.every((route) => free.reached.includes(route) && !held.reached.includes(route)) && ['load-link', 'load-fetch'].every((route) => held.reached.includes(route));
    if (ok) proofPassed(program);
    return { ok, missing, free, held, open, cut, door, uplink, devtools };
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
}

// node practice/forms/leaks.mjs [times] [busy threads]: repeats the proof, if
// asked on a machine kept busy, and stops at the first that fails.
if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const program = findChromium();
  const [times = 1, busy = 0] = process.argv.slice(2).map(Number);
  const load = Array.from({ length: busy }, () => new Worker('for (;;) Math.sqrt(Math.random());', { eval: true }));
  for (let i = 1; i <= times; i += 1) {
    const started = Date.now();
    const proof = await prove({ program });
    console.log(`${i}: ${proof.ok ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - started) / 1000)} s; arrived without a cut ${proof.open.reached.length}, cut ${proof.cut.reached.length}, door ${proof.door.reached.length}, uplink ${proof.uplink.reached.length}, devtools ${proof.devtools.reached.join(', ') || 0}; forms while loading ${proof.free.reached.filter((x) => LOADING.includes(x)).length}, held ${proof.held.reached.filter((x) => LOADING.includes(x)).length}`);
    if (!proof.ok) { console.log(JSON.stringify(proof)); process.exitCode = 1; break; }
  }
  await Promise.all(load.map((one) => one.terminate()));
}

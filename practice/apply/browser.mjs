// A headless Edge of the rehearsal's own, driven over the DevTools protocol.
// It can reach this machine only: every other name fails to resolve and every
// other address goes to a proxy that is not there.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function openBrowser({ edge, profile }) {
  const child = spawn(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--proxy-server=127.0.0.1:9',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  const close = async () => {
    try {
      // Only the browser this call started, and its children.
      if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    } catch {
      child.kill();
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
  };

  try {
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 300 && !(existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')); i += 1) await sleep(100);
    const [port] = readFileSync(portFile, 'utf8').split('\n');
    let target;
    for (let i = 0; i < 100 && !target; i += 1) {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
      if (!target) await sleep(100);
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, failed) => {
      socket.addEventListener('open', done);
      socket.addEventListener('error', () => failed(new Error('The browser did not answer.')));
    });
    let id = 0;
    const waiting = new Map();
    let loaded = () => {};
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Page.loadEventFired') loaded();
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      if (message.error) call.failed(new Error(message.error.message));
      else call.done(message.result);
    });
    const send = (method, params = {}) => new Promise((done, failed) => {
      waiting.set(id += 1, { done, failed });
      socket.send(JSON.stringify({ id, method, params }));
    });
    await send('Page.enable');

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
        load.catch(() => {});
        return result.errorText;
      }
      await load;
      return '';
    };
    return {
      run,
      goto: (url) => navigating(() => send('Page.navigate', { url })),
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

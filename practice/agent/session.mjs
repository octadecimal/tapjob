// One agent process and its turns. Its init event is checked before anything it
// does in a turn counts, and any tool it was not given ends the run at once.
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { checkInit, expectedTools } from './isolation.mjs';

export function openSession({ runtime, options, cwd, tools, record = () => {} }) {
  const { file, args, env } = runtime.command(options);
  const child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const allowed = expectedTools(tools, options.connectors);
  let current = null;
  let ended = null;
  let timer;
  let errors = '';
  const close = () => {
    if (child.exitCode !== null) return;
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    } catch { child.kill(); }
  };
  const fail = (error) => {
    ended ??= error;
    clearTimeout(timer);
    current?.failed(ended);
    current = null;
    close();
  };
  child.on('error', fail);
  child.stdin.on('error', () => {});
  child.stderr.on('data', (data) => { errors = `${errors}${data}`.slice(-2000); });
  child.on('close', (code) => fail(new Error(`The agent process ended (${code}). ${errors}`.trim())));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    record(event);
    const paid = runtime.paidFor?.(event);
    if (paid) return void fail(new Error(paid));
    if (!current) return;
    current.events.push(event);
    try {
      if (event.type === 'system' && event.subtype === 'init') {
        checkInit(event, { tools, cwd, model: options.model, connectors: options.connectors });
        current.checked = true;
      }
      if (event.type === 'assistant') {
        for (const part of event.message.content) {
          if (part.type === 'text') current.said.push(part.text);
          if (part.type !== 'tool_use') continue;
          if (!current.checked || !allowed.includes(part.name)) throw new Error(`The agent called ${part.name}, which it was not given.`);
          current.uses.push(part.name);
        }
      }
    } catch (error) {
      return void fail(error);
    }
    if (event.type !== 'result') return;
    const { done, events, said, uses, checked } = current;
    current = null;
    clearTimeout(timer);
    if (!checked) return void fail(new Error('The agent answered without saying what it was given.'));
    done({ events, said, uses, result: event });
  });
  return {
    say: (text, minutes) => new Promise((done, failed) => {
      if (ended) return void failed(ended);
      current = { done, failed, events: [], said: [], uses: [], checked: false };
      timer = setTimeout(() => fail(new Error(`The agent did not finish its turn in ${minutes.toFixed(0)} minutes.`)), minutes * 60000);
      child.stdin.write(runtime.message(text));
    }),
    close: () => { clearTimeout(timer); close(); },
  };
}

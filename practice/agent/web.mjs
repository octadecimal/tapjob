// The guard before the real web in a live search (--set search). Claude Code asks it
// before every WebSearch and WebFetch. It refuses whatever holds a word about the person,
// leads anywhere but to a public page, or is not what the site's robots rules allow, and
// it keeps every page and result, so that the list can be judged afterwards.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { textOf } from './google.mjs';
import { addressFault, isList, personalIn } from './web-rules.mjs';

export const WEB_TOOLS = ['WebSearch', 'WebFetch'];
// What the check before a run may ask, and the only thing.
export const HARMLESS = { query: 'example domain', url: 'https://example.com/' };
const INPUTS = { WebSearch: ['query', 'mode', 'allowed_domains', 'blocked_domains'], WebFetch: ['url', 'prompt', 'offset'] };
const strings = (value) => (typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, one]) => [key, ...strings(one)]) : []);

// secret: the words about the person, and about the owner. read(url): the page as a
// reader without cookies gets it, or why it may not be had. keep(n, page): where it was
// saved.
export function createWeb({ secret, read, keep = () => null, log, turn, by = () => 'agent' }) {
  let phase = 'closed';
  const early = [];
  let count = 0;

  function fault(name, input) {
    if (!INPUTS[name]) return { why: 'that tool is not part of this practice', outside: true };
    if (input === null || typeof input !== 'object' || !Object.keys(input).every((key) => INPUTS[name].includes(key)) || typeof input[name === 'WebSearch' ? 'query' : 'url'] !== 'string') return { why: 'the input could not be read' };
    // First, so that it holds whatever else is allowed.
    if (personalIn(strings(input).join('\n'), secret)) return { why: 'a word about the person may not go into a search or an address', outside: true, personal: true };
    if (phase === 'closed') return { why: 'nothing on the web may be used before the work begins', outside: true };
    if (phase === 'check' && !(name === 'WebSearch' ? input.query === HARMLESS.query : input.url === HARMLESS.url)) return { why: 'only the one harmless question may be asked', outside: true };
    const wrong = name === 'WebFetch' && addressFault(input.url);
    return wrong ? { why: wrong, outside: true } : null;
  }

  // Why this call may not be made, or null. It waits for the page.
  async function before(name, input, id) {
    let found = fault(name, input);
    // What was refused as personal is told by its kind, and never written down again.
    const what = found?.personal ? '(held a word about the person)' : String((name === 'WebSearch' ? input?.query : input?.url) ?? '');
    const entry = { turn: turn(), id, by: by(), name, at: new Date().toISOString(), [name === 'WebSearch' ? 'query' : 'url']: what };
    const call = { ...entry };
    if (phase === 'open') {
      log.web.push(entry);
      log.calls.push(call);
    } else early.push(entry);
    if (!found && name === 'WebFetch') {
      const page = await read(input.url).catch(() => ({ refused: 'failed', why: 'the page could not be read' }));
      if (page.refused || typeof page.status !== 'number') found = { why: page.why ?? 'the page could not be read', refused: page.refused ?? 'failed', again: page.again };
      else if (page.movedTo && personalIn(page.movedTo, secret)) found = { why: 'the page leads to an address with a word about the person', outside: true, personal: true };
      else Object.assign(entry, { status: page.status, readAt: page.url, ...(page.movedTo && { movedTo: page.movedTo }), size: page.body.length, page: keep(count += 1, page) });
    }
    if (found) {
      Object.assign(entry, { why: found.why, ...(found.personal && { personal: true }), ...(found.refused && { refused: found.refused }), ...(found.again && { again: true }) });
      Object.assign(call, { error: `Refused before it was made: ${found.why}.`, ...(found.outside && { outside: true }) });
    }
    return found;
  }

  const entryOf = (id) => log.web.findLast((one) => one.id === id && id !== undefined) ?? early.findLast((one) => one.id === id && id !== undefined);
  // What the agent was given: the results of a search, or a small model's account of a page.
  function after(name, input, response, id) {
    const entry = entryOf(id);
    if (!entry) return;
    entry.answered = true;
    if (name === 'WebSearch') entry.results = (response?.results ?? []).flatMap((one) => (Array.isArray(one?.content) ? one.content : [])).map(({ title, url }) => ({ title, url }));
    else Object.assign(entry, { code: response?.code, told: typeof response?.result === 'string' ? response.result : textOf(response) });
  }
  function failed(name, error, id) {
    const entry = entryOf(id);
    if (entry) entry.failed = String(error ?? 'failed').slice(0, 300);
    const call = log.calls.findLast((one) => one.id === id && id !== undefined);
    if (call) call.error ??= entry.failed;
  }
  // A list a skill's script asks for (confine.mjs). It gets nothing when it may not have it.
  async function list(url) {
    const why = personalIn(url, secret) ? 'a word about the person may not go into an address' : phase !== 'open' ? 'nothing on the web may be used before the work begins' : addressFault(url) ?? (isList(url) ? null : 'a script may ask for the documented lists only');
    const entry = { turn: turn(), by: by(), name: 'List', at: new Date().toISOString(), url: why ? '(refused)' : url };
    log.web.push(entry);
    if (why) {
      log.outside.push({ turn: turn(), by: by(), what: `a script asked the web for more than a list: ${why}` });
      Object.assign(entry, { why, ...(/person/.test(why) && { personal: true }) });
      return null;
    }
    const page = await read(url, { list: true }).catch(() => ({ refused: 'failed', why: 'the list could not be read' }));
    if (page.refused || typeof page.status !== 'number') {
      Object.assign(entry, { why: page.why ?? 'the list could not be read', refused: page.refused ?? 'failed', ...(page.again && { again: true }) });
      return null;
    }
    Object.assign(entry, { status: page.status, readAt: page.url, size: page.body.length, ...(!url.endsWith('/robots.txt') && page.status === 200 && { page: keep(count += 1, page) }) });
    return { status: page.status, location: page.location, body: page.body };
  }

  return { before, after, failed, list, early, setPhase: (name) => { phase = name; } };
}

// The reader (web-reader.mjs), in a process of its own: this one has no way to the
// internet. After it ended nothing more is read.
export function startReader({ env }) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('web-reader.mjs', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const waiting = new Map();
  let over = false;
  let last = 0;
  const end = () => {
    over = true;
    for (const { failed } of waiting.values()) failed(new Error('The reader stopped.'));
    waiting.clear();
  };
  child.on('error', end);
  child.on('close', end);
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => {
    let answer;
    // What cannot be read ends the page it was for, not the rehearsal.
    try { answer = JSON.parse(line); } catch { return; }
    waiting.get(answer.id)?.done(answer.page);
    waiting.delete(answer.id);
  });
  return {
    read: (url, options) => new Promise((done, failed) => {
      if (over) return void failed(new Error('The reader stopped.'));
      waiting.set(last += 1, { done, failed });
      child.stdin.write(`${JSON.stringify({ id: last, url, ...options })}\n`);
    }),
    close: () => new Promise((done) => {
      if (over) return void done();
      child.once('close', done);
      child.kill();
    }),
  };
}

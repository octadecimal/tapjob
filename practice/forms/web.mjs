// Polite reading of public pages: a site's robots rules first, and time between
// visits to one site.
//
//   node practice/forms/web.mjs <state file> <seconds between visits> <address> [raw]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The rules for every robot, by the longest match. No file means no rules, and
// one that cannot be read means keep out.
export function robotsAllow(text, path) {
  const rules = [];
  let ours = false;
  let naming = false;
  for (const line of text.split(/\r?\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    if (/^user-agent$/i.test(field)) {
      ours = (naming && ours) || value.trim() === '*';
      naming = true;
      continue;
    }
    naming = false;
    if (ours && /^(dis)?allow$/i.test(field) && value.trim()) rules.push({ allow: /^allow$/i.test(field), path: value.trim() });
  }
  const fits = (rule) => new RegExp(`^${rule.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/\$$/, '\0').replaceAll('$', '\\$').replace('\0', '$')}`).test(path);
  const [best] = rules.filter(fits).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return best?.allow ?? true;
}

// Everything under one registered name counts as one site.
export const siteOf = (url) => new URL(url).hostname.split('.').slice(-2).join('.');

export function createManners(file) {
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { visits: {}, robots: {} };
  const save = () => writeFileSync(file, JSON.stringify(state));
  return {
    async allowed(url) {
      const { origin, pathname, search } = new URL(url);
      if (state.robots[origin] === undefined) {
        const answer = await fetch(`${origin}/robots.txt`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
        const missing = answer && answer.status >= 400 && answer.status < 500 && ![401, 403, 429].includes(answer.status);
        state.robots[origin] = answer?.ok ? await answer.text() : missing ? '' : 'User-agent: *\nDisallow: /';
        save();
      }
      return robotsAllow(state.robots[origin], pathname + search);
    },
    // Waits for this site's turn and takes it.
    async turn(url, seconds) {
      const site = siteOf(url);
      const left = (state.visits[site] ?? 0) + seconds * 1000 - Date.now();
      if (left > 0) await new Promise((done) => setTimeout(done, left));
      state.visits[site] = Date.now();
      save();
      return Math.max(0, Math.round(left / 1000));
    },
  };
}

const plain = (html) => html.replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ').trim();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , state, seconds, url, raw] = process.argv;
  const manners = createManners(state);
  if (!await manners.allowed(url)) console.log(JSON.stringify({ url, robots: 'refused' }));
  else {
    await manners.turn(url, Number(seconds));
    const answer = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const body = await answer.text();
    const facts = [...body.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
    console.log(raw ? body : JSON.stringify({ url: answer.url, status: answer.status, facts: facts.map((f) => plain(f).slice(0, 3000)), text: plain(body).slice(0, 6000) }, null, 1));
  }
}

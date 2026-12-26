// The one text layout every Tapjob skill uses. See ../output.md.

import { pathToFileURL } from 'node:url';

// Text from the Sheet, a posting or mail: one line, shortened, never Markdown.
export function external(value, limit = 120) {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim();
  return (flat.length > limit ? `${flat.slice(0, limit)}…` : flat)
    .replace(/[\\`*_[\]()<>#|~!@]/g, '\\$&')
    .replace(/:\/\//g, ':\\/\\/')
    .replace(/www\./gi, (m) => `${m.slice(0, 3)}\\.`)
    .replace(/^[-+=]/, '\\$&')
    .replace(/^(\d+)\./, '$1\\.');
}

// A link to a file on this machine. Its name is outside text.
export const fileLink = (name, path) => `[${external(name, 40)}](${pathToFileURL(path).href.replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))})`;

const zoned = (now, timeZone) => new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(now));

// The time every screen shows: where the person is. Until that is saved, it is
// this machine's zone, which is the one setup saves.
export function screenTime(now, timeZone) {
  let zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let time;
  try {
    time = zoned(now, zone);
  } catch {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    time = zoned(now, zone);
  }
  return `${time}${zone === 'UTC' ? ' UTC' : ''}`;
}

// The zone in Profile as it was read, also when the step is refused before the
// tab could be checked.
export function savedZone(tabs) {
  try {
    const row = tabs.Profile.pages.flatMap((page) => page.values).find(([key]) => key === 'timeZone');
    return row[1].replace(/^'/, '') || undefined;
  } catch {
    return undefined;
  }
}

const table = ({ headers, rows }) => [headers, headers.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

// items, table cells and actions are Markdown: pass outside text through
// external() first.
export function renderScreen({ skill, context = [], time, items = [], tables = [], actions }) {
  if (actions.length < 1 || actions.length > 4) throw new Error('A screen ends with one to four next actions.');
  const list = (lines) => lines.map((line) => `- ${line}`).join('\n');
  const blocks = [`**${['Tapjob', skill, ...context, time].join(' · ')}**`];
  if (items.length) blocks.push(list(items));
  blocks.push(...tables.filter((t) => t.rows.length).map(table));
  blocks.push('---', '**What you can do next**', list(actions));
  return `${blocks.join('\n\n')}\n`;
}

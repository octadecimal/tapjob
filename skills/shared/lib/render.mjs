// The one text layout every Tapjob skill uses. See ../output.md.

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

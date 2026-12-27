// Whether the rows of a Sheet show what was to be saved in it. All of one save lands, or
// nothing, so one part that only that save can have put there proves the whole.
import { tabsForVersion } from './schema.mjs';

const ALL_TABS = tabsForVersion(2);

const plain = (value) => (typeof value === 'string' ? value.replaceAll('\r\n', '\n') : value ?? '');
const same = (a, b) => plain(a) === plain(b);
const sameRow = (a = [], b = []) => Array.from({ length: Math.max(a.length, b.length) }).every((_, i) => same(a[i], b[i]));
const rowsOf = (tabs, title) => tabs.find((tab) => tab.title === title)?.values;
// A time or an ID in it, which nobody types by chance.
const OWN = /\d{4}-\d\d-\d\dT\d\d:\d\d|[0-9a-f]{8}-[0-9a-f]{4}-/i;
const count = (rows = [], row) => rows.filter((one) => sameRow(one, row)).length;
const withId = (rows = [], at, id) => rows.filter((one) => same(one[at], id)).length;

// What the save changes, against the rows from before it. cells: as `cellsIn` of
// claude-saves.mjs gives them. tabs: [{ title, values }].
export function partsOf(cells, tabs) {
  const parts = new Map();
  const idAt = (tab) => (ALL_TABS[tab]?.id ? (rowsOf(tabs, tab)?.[0] ?? []).indexOf(ALL_TABS[tab].id) : -1);
  for (const { addTab, tab, firstRow, rows, row, column, value } of cells) {
    if (addTab) {
      if (!rowsOf(tabs, addTab)) parts.set(`tab ${addTab}`, { addTab });
    } else if (firstRow) {
      const was = rowsOf(tabs, tab)?.[0] ?? [];
      if (!sameRow(was, firstRow)) parts.set(`header ${tab}`, { tab, firstRow, was });
    } else if (rows) {
      for (const line of rows) {
        const at = idAt(tab);
        const id = at < 0 ? '' : plain(line[at]);
        if (id !== '') parts.set(`row ${tab} ${id}`, { tab, at, id, had: withId(rowsOf(tabs, tab), at, id) });
        else parts.set(`line ${tab} ${JSON.stringify(line)}`, { tab, line, had: count(rowsOf(tabs, tab), line), rows: rowsOf(tabs, tab)?.length ?? 0 });
      }
    } else {
      const before = rowsOf(tabs, tab)?.[row - 1] ?? [];
      const at = idAt(tab);
      const id = at < 0 ? '' : plain(before[at]);
      parts.set(`cell ${tab} ${row} ${column}`, { tab, row, column, want: value ?? '', was: before[column] ?? '', ...(id !== '' && { at, id }) });
    }
  }
  return [...parts.values()].filter((part) => !Object.hasOwn(part, 'want') || !same(part.want, part.was));
}

// 'in': it is there, 'own': and only this save can have put it there, 'before': as it was,
// 'other': neither.
function stands(part, tabs) {
  if (part.addTab) return rowsOf(tabs, part.addTab) ? 'own' : 'before';
  const rows = rowsOf(tabs, part.tab) ?? [];
  if (part.firstRow) return sameRow(rows[0], part.firstRow) ? 'in' : sameRow(rows[0], part.was) ? 'before' : 'other';
  // A row that is new and not this one may be this one, edited since.
  if (part.line) return count(rows, part.line) > part.had ? 'in' : rows.length > part.rows ? 'other' : 'before';
  if (part.column === undefined) return withId(rows, part.at, part.id) > part.had ? 'own' : 'before';
  // A row may have moved since. The save then no longer fits, but it can still be seen.
  const found = part.id === undefined ? part.row - 1 : rows.findIndex((one) => same(one[part.at], part.id));
  const value = found < 0 ? undefined : rows[found]?.[part.column] ?? '';
  if (found >= 0 && same(value, part.want)) return OWN.test(part.want) ? 'own' : 'in';
  return found === part.row - 1 && same(value, part.was) ? 'before' : 'other';
}

// 'landed', 'lost' (nothing of it is there and all is as it was, so it can be sent once
// more), or 'changed': it is not there, and somebody changed what it was made for (or an
// appended row is missing from the Sheet).
export function landed(parts, tabs) {
  const checked = parts.map((part) => ({ part, state: stands(part, tabs) }));
  // Every appended row with an ID must be present: a partial append or a row deleted
  // by hand is never 'landed'.
  if (checked.some(({ part, state }) => part.column === undefined && part.id !== undefined && state === 'before')) {
    return checked.every(({ state }) => state === 'before') ? 'lost' : 'changed';
  }
  const all = checked.map(({ state }) => state);
  if (all.includes('own') || all.every((one) => one === 'in')) return 'landed';
  return all.every((one) => one === 'before') ? 'lost' : 'changed';
}

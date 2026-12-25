// Header-based reading and literal writing. Row numbers are never identities:
// `_row` is only where a record was last seen.
import { TABS, TapjobError } from './schema.mjs';
import { parseCell, malformed, isObject } from './values.mjs';

const blankRow = (row) => row.every((c) => c === '' || c === null || c === undefined);

export function headerColumns(tab, headerRow = []) {
  const columns = {};
  for (const name of Object.keys(TABS[tab].columns)) {
    const found = headerRow.indexOf(name);
    if (found < 0) throw new TapjobError('HEADERS', `The ${tab} tab is missing the "${name}" column.`);
    if (headerRow.indexOf(name, found + 1) >= 0) throw new TapjobError('HEADERS', `The ${tab} tab has two "${name}" columns.`);
    columns[name] = found;
  }
  return columns;
}

export function parseTable(tab, values) {
  const { id, columns: types } = TABS[tab];
  const columns = headerColumns(tab, values[0]);
  const seen = new Set();
  const records = [];
  values.forEach((row, index) => {
    if (index === 0 || blankRow(row)) return;
    const record = {};
    for (const [name, type] of Object.entries(types)) {
      record[name] = parseCell(type, row[columns[name]], `${tab} row ${index + 1}, ${name}`);
    }
    if (seen.has(record[id])) throw new TapjobError('DUPLICATE_ID', `The ${tab} tab has the same ${id} twice.`);
    seen.add(record[id]);
    Object.defineProperty(record, '_row', { value: index + 1 });
    records.push(record);
  });
  return { records, columns };
}

// pages: [{ startRow, count, values, more, grid? }], in order and without a gap.
// `count` is how many rows were asked for: the app leaves out blank rows at the
// end of a range, so fewer rows can come back. `more` only orders the pages and
// proves nothing. The end is proven by a last range that came back empty, or by
// reading exactly to the last row of the grid. `grid` is that tab's row count as
// the app gave it, { before, after } the ranges were read. A tab that changed
// size meanwhile may have rows nobody read, so it is refused.
export function assemblePages(tab, pages) {
  const incomplete = (what = 'was not read to the end') => new TapjobError('INCOMPLETE_READ', `The ${tab} tab ${what}.`);
  const changed = () => incomplete('changed during the read. Read all step inputs again, then retry');
  const isCount = (n) => Number.isInteger(n) && n > 0;
  if (!Array.isArray(pages) || !pages.length) throw incomplete();
  const values = [];
  let rows;
  for (const [i, page] of pages.entries()) {
    // A failed or shortened answer is never a page, whatever came with it.
    if (!isObject(page) || !Array.isArray(page.values) || !page.values.every(Array.isArray) || page.error || page.truncated) throw incomplete();
    if (page.startRow !== values.length + 1 || page.more !== (i < pages.length - 1)) throw incomplete();
    if (page.grid !== undefined) {
      const { before, after } = page.grid ?? {};
      if (!isCount(before) || !isCount(after)) throw incomplete();
      if (before !== after || (rows ?? before) !== before) throw changed();
      rows = before;
    }
    const size = page.count ?? page.values.length;
    // Rows beyond the count would be dropped unseen.
    if (!isCount(size) || page.values.length > size) throw incomplete();
    for (let r = 0; r < size; r += 1) values.push(page.values[r] ?? []);
  }
  if (rows !== undefined && values.length > rows) throw changed();
  if (values.length !== rows && !pages.at(-1).values.every(blankRow)) throw incomplete();
  return values;
}

// Turns one value into a cell. Pass interpretsInput: true when the app would
// read typed text as a formula, number or date; the leading apostrophe keeps it
// literal.
export function encodeCell(type, value, { interpretsInput = false } = {}) {
  if (value === null || value === undefined) return '';
  if (type === 'bool') return typeof value === 'boolean' ? value : malformed('a checkbox');
  if (type === 'int?' || type === 'number?') return Number.isFinite(value) ? value : malformed('a number');
  let text = value;
  if (['list', 'uuids', 'blockers', 'objects', 'object'].includes(type)) text = JSON.stringify(value);
  if (typeof text !== 'string') malformed('a text cell');
  return interpretsInput && text !== '' ? `'${text}` : text;
}

// A row in the order of the Sheet's own header. Columns Tapjob does not own are
// left empty, for new rows only; use cellUpdates to change an existing row.
export function encodeRecord(tab, record, headerRow, options) {
  const types = TABS[tab].columns;
  headerColumns(tab, headerRow);
  const row = headerRow.map((h) => (Object.hasOwn(types, h) ? encodeCell(types[h], record[h], options) : ''));
  const [parsed] = parseTable(tab, [headerRow, row.map((c) => (options?.interpretsInput && typeof c === 'string' ? c.replace(/^'/, '') : c))]).records;
  if (!parsed) malformed(`a new ${tab} row`);
  return row;
}

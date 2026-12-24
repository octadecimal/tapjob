// Header-based reading and literal writing. Row numbers are never identities:
// `_row` is only where a record was last seen.
import { TABS, TapjobError } from './schema.mjs';
import { parseCell, malformed } from './values.mjs';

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

// pages: [{ startRow, values, more, count? }], in order. `count` is how many
// rows were asked for, when the app omits trailing blank rows.
export function assemblePages(tab, pages) {
  const incomplete = () => new TapjobError('INCOMPLETE_READ', `The ${tab} tab was not read to the end.`);
  const values = [];
  let next = 1;
  pages.forEach((page, i) => {
    if (page.startRow !== next || page.more !== (i < pages.length - 1)) throw incomplete();
    const size = page.count ?? page.values.length;
    // Rows beyond the count would be dropped unseen.
    if (!Number.isInteger(size) || page.values.length > size) throw incomplete();
    for (let r = 0; r < size; r += 1) values.push(page.values[r] ?? []);
    next += size;
  });
  if (!pages.length) throw incomplete();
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

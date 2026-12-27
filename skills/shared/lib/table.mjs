// Header-based reading and literal writing. Row numbers are never identities:
// `_row` is only where a record was last seen.
import { APPLICATION_HISTORY_TAB, eventContent, SCHEMA_VERSION, TABS, tabsForVersion, TapjobError } from './schema.mjs';
import { digestOf } from './digest.mjs';
import { parseCell, malformed, isObject } from './values.mjs';

const NO_GRID = 'the last page needs grid, the grid row count from before and after the read';
const blankRow = (row) => row.every((c) => c === '' || c === null || c === undefined);

// Where a heading belongs, in the way the Sheet shows it.
const letter = (i) => `${i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : ''}${String.fromCharCode(65 + (i % 26))}`;

// A heading that is gone or was changed stops every step: without it, no cell can be
// told from another. Only the person puts it back. They type a heading only into an
// empty cell that is plainly its own, with every other heading where it belongs.
// Otherwise the cell may be a column of theirs, or row 1 the first record.
const UNDO = 'Do not type over anything in row 1. Undo the last change to row 1 in the Sheet, or restore that row from its version history';
const MIGRATED_JOB_HEADERS = [...Object.keys(TABS.Jobs.columns), 'applicationStatus', 'employerHistory', 'historyRows'];

export function headerColumns(tab, headerRow = [], { version = SCHEMA_VERSION } = {}) {
  const spec = tabsForVersion(version)[tab];
  if (!spec) throw new TapjobError('HEADERS', `Unknown tab "${tab}" for schema ${version}.`);
  const columns = {};
  const names = Object.keys(spec.columns);
  const optional = Object.keys(spec.optional ?? {});
  const layout = version === 2 && tab === 'Jobs' && headerRow.includes('history') ? MIGRATED_JOB_HEADERS : names;
  for (const name of names) {
    const found = headerRow.indexOf(name);
    if (found < 0) {
      const i = layout.indexOf(name);
      const plain = i >= 0 && (headerRow[i] ?? '') === '' && layout.every((other, at) => at === i || (headerRow[at] === other && headerRow.indexOf(other) === headerRow.lastIndexOf(other)));
      const fix = plain ? `Cell ${letter(i)}1 is empty. Let the person type ${name} there` : UNDO;
      throw new TapjobError('HEADERS', `The ${tab} tab is missing the "${name}" column, so nothing was changed. ${fix}, then run this again.`);
    }
    if (headerRow.indexOf(name, found + 1) >= 0) throw new TapjobError('HEADERS', `The ${tab} tab has two "${name}" columns, so nothing was changed. ${UNDO}, then run this again.`);
    columns[name] = found;
  }
  for (const name of optional) {
    const found = headerRow.indexOf(name);
    if (found < 0) continue;
    if (headerRow.indexOf(name, found + 1) >= 0) throw new TapjobError('HEADERS', `The ${tab} tab has two "${name}" columns, so nothing was changed. ${UNDO}, then run this again.`);
    columns[name] = found;
  }
  return columns;
}

export function parseTable(tab, values, { version = SCHEMA_VERSION } = {}) {
  const spec = tabsForVersion(version)[tab];
  const { id, columns: types, optional = {} } = spec;
  const columns = headerColumns(tab, values[0], { version });
  const seen = new Map();
  const records = [];
  values.forEach((row, index) => {
    if (index === 0 || blankRow(row)) return;
    const record = {};
    for (const [name, type] of Object.entries(types)) {
      record[name] = parseCell(type, row[columns[name]], `${tab} row ${index + 1}, ${name}`);
    }
    if (version === 2 && tab === 'Jobs') {
      const hasOld = Object.hasOwn(columns, 'history');
      const raw = hasOld ? row[columns.history] : undefined;
      const oldText = raw === undefined || raw === null ? '' : String(raw);
      record.history = [];
      Object.defineProperty(record, '_hasOldHistory', { value: hasOld });
      Object.defineProperty(record, '_oldHistory', { value: oldText });
    } else if (Object.keys(optional).length) {
      for (const [name, type] of Object.entries(optional)) {
        if (Object.hasOwn(columns, name)) record[name] = parseCell(type, row[columns[name]], `${tab} row ${index + 1}, ${name}`);
      }
    }
    const first = seen.get(record[id]);
    if (first) {
      // A row that landed twice in ApplicationHistory counts once if its
      // content matches (ignoring recordedAt, postingMatch, and replaces order).
      if (tab === APPLICATION_HISTORY_TAB && digestOf(eventContent(first.record)) === digestOf(eventContent(record))) return;
      throw new TapjobError('DUPLICATE_ID', `The ${tab} tab has the same ${id} twice: ${record[id].slice(0, 120)}, in rows ${first.row} and ${index + 1}. If both say the same, delete row ${index + 1}, then run this again.`);
    }
    seen.set(record[id], { row: index + 1, record });
    Object.defineProperty(record, '_row', { value: index + 1 });
    records.push(record);
  });
  return { records, columns };
}

// pages: [{ startRow, count, values, more, grid }], in order and without a gap.
// `count` is how many rows were asked for: the app leaves out blank rows at the
// end of a range, so fewer rows can come back. `more` only orders the pages and
// proves nothing. Only reading exactly to the last row of the grid proves the
// end: blank rows can have records below them. `grid`, on the last page at least,
// is that tab's row count as the app gave it, { before, after } the ranges were
// read. A tab that changed size meanwhile may have rows nobody read, so it is
// refused as CHANGED_READ. Anything else unproven is INCOMPLETE_READ, and says
// what is missing, by name in `missing` too.
const GRID = '.pages.grid';
export function assemblePages(tab, pages) {
  const incomplete = (what, part = '') => new TapjobError('INCOMPLETE_READ', `The ${tab} tab was not read to the end: ${what}.`, { missing: [`tabs.${tab}${part}`] });
  const changed = () => new TapjobError('CHANGED_READ', `The ${tab} tab changed during the read. Read all step inputs again, then retry.`);
  const isCount = (n) => Number.isInteger(n) && n > 0;
  if (!Array.isArray(pages) || !pages.length) throw incomplete('it has no pages');
  const values = [];
  let rows;
  for (const [i, page] of pages.entries()) {
    // A failed or shortened answer is never a page, whatever came with it.
    if (!isObject(page) || !Array.isArray(page.values) || !page.values.every(Array.isArray) || page.error || page.truncated) throw incomplete(`page ${i + 1} is a failed or shortened answer`);
    if (page.startRow !== values.length + 1) throw incomplete(`page ${i + 1} must start at row ${values.length + 1}`);
    if (page.more !== (i < pages.length - 1)) throw incomplete(`page ${i + 1} must have more: ${i < pages.length - 1}`);
    if (page.grid !== undefined) {
      const { before, after } = page.grid ?? {};
      if (!isCount(before) || !isCount(after)) throw incomplete(NO_GRID, GRID);
      if (before !== after || (rows ?? before) !== before) throw changed();
      rows = before;
    }
    const size = page.count ?? page.values.length;
    // Rows beyond the count would be dropped unseen.
    if (!isCount(size) || page.values.length > size) throw incomplete(`page ${i + 1} needs the number of rows asked for`);
    for (let r = 0; r < size; r += 1) values.push(page.values[r] ?? []);
  }
  if (rows === undefined) throw incomplete(NO_GRID, GRID);
  if (values.length > rows) throw incomplete(`it asks for row ${values.length}, but the grid ends at row ${rows}`);
  if (values.length < rows) throw incomplete(`rows ${values.length + 1} to ${rows} are missing`);
  return values;
}

// Turns one value into a cell. Pass interpretsInput: true when the app would
// read typed text as a formula, number or date; the leading apostrophe keeps it
// literal.
export function encodeCell(type, value, { interpretsInput = false } = {}) {
  if (type === 'int') return Number.isSafeInteger(value) && value >= 0 ? value : malformed('an integer');
  if (value === null || value === undefined) return '';
  if (type === 'bool') return typeof value === 'boolean' ? value : malformed('a checkbox');
  if (type === 'int?' || type === 'number?') return Number.isFinite(value) ? value : malformed('a number');
  let text = value;
  if (['list', 'uuids', 'blockers', 'objects', 'object'].includes(type)) text = JSON.stringify(value);
  if (typeof text !== 'string') malformed('a text cell');
  return interpretsInput && text !== '' ? `'${text}` : text;
}

// Clone a loaded job while preserving non-enumerable loader metadata (`_row`,
// `_hasOldHistory`, `_oldHistory`). Use `simulateStore` instead whenever possible.
export function cloneJob(job) {
  const copy = structuredClone(job);
  for (const prop of ['_row', '_hasOldHistory', '_oldHistory']) {
    if (Object.hasOwn(job, prop)) Object.defineProperty(copy, prop, { value: job[prop] });
  }
  return copy;
}

// A row in the order of the Sheet's own header. Columns Tapjob does not own are
// left empty, for new rows only; use cellUpdates to change an existing row.
export function encodeRecord(tab, record, headerRow, options = {}) {
  const version = options?.version ?? SCHEMA_VERSION;
  const spec = tabsForVersion(version)[tab];
  const types = spec.columns;
  headerColumns(tab, headerRow, { version });
  const row = headerRow.map((h) => {
    if (Object.hasOwn(types, h)) return encodeCell(types[h], record[h], options);
    if (version === 2 && tab === 'Jobs' && h === 'history') {
      const old = typeof record.oldHistory === 'string' ? record.oldHistory : typeof record._oldHistory === 'string' ? record._oldHistory : '';
      return encodeCell('text', old, options);
    }
    return '';
  });
  const [parsed] = parseTable(tab, [headerRow, row.map((c) => (options?.interpretsInput && typeof c === 'string' ? c.replace(/^'/, '') : c))], { version }).records;
  if (!parsed) malformed(`a new ${tab} row`);
  return row;
}

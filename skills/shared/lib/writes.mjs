// Planning updates and checking what really landed.
import { APPLICATION_HISTORY_TAB, eventContent, SCHEMA_VERSION, tabsForVersion, TapjobError } from './schema.mjs';
import { encodeCell, parseTable } from './table.mjs';
import { parseCell, malformed } from './values.mjs';
import { digestOf } from './digest.mjs';

// table is parseTable's result from a complete, fresh read. Each update names
// the row where the ID was just seen; write it, then re-read by ID.
export function cellUpdates(tab, table, id, changes, options = {}) {
  if (tab === APPLICATION_HISTORY_TAB) {
    throw new TapjobError('IMMUTABLE', 'ApplicationHistory rows are append-only and cannot be updated in place.');
  }
  const version = options?.version ?? SCHEMA_VERSION;
  const { id: idColumn, columns: types } = tabsForVersion(version)[tab];
  const record = table.records.find((r) => r[idColumn] === id);
  if (!record) throw new TapjobError('NOT_FOUND', `No ${tab} record has that ID.`);
  return Object.entries(changes).map(([header, value]) => {
    if (header === idColumn || !Object.hasOwn(types, header)) malformed(`an update to ${tab}`);
    const cell = encodeCell(types[header], value, options);
    parseCell(types[header], encodeCell(types[header], value), `${tab}, ${header}`);
    return { tab, row: record._row, column: table.columns[header], header, value: cell };
  });
}

const comparable = (tab, record, version) => {
  const spec = tabsForVersion(version)[tab];
  const headers = Object.keys(spec.columns);
  const row = headers.map((h) => encodeCell(spec.columns[h], record[h]));
  const [parsed] = parseTable(tab, [headers, row], { version }).records;
  if (version === 2 && tab === 'Jobs') {
    const { applicationStatus: _status, employerHistory: _emp, ...rest } = parsed;
    return digestOf(rest);
  }
  return tab === APPLICATION_HISTORY_TAB ? digestOf(eventContent(parsed)) : digestOf(parsed);
};

// After a lost or partial append: retry only `missing`, and stop on `conflicting`.
export function reconcileAppend(tab, intended, readBack, { version = SCHEMA_VERSION } = {}) {
  const idColumn = tabsForVersion(version)[tab].id;
  const found = new Map();
  const ambiguous = new Set();
  for (const r of readBack) {
    const id = r[idColumn];
    if (found.has(id)) {
      if (tab !== APPLICATION_HISTORY_TAB || comparable(tab, found.get(id), version) !== comparable(tab, r, version)) {
        ambiguous.add(id);
      }
    } else {
      found.set(id, r);
    }
  }
  const result = { landed: [], missing: [], conflicting: [] };
  for (const record of intended) {
    const id = record[idColumn];
    if (!found.has(id)) result.missing.push(id);
    else if (ambiguous.has(id)) result.conflicting.push(id);
    else result[comparable(tab, record, version) === comparable(tab, found.get(id), version) ? 'landed' : 'conflicting'].push(id);
  }
  return result;
}

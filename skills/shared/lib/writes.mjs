// Planning updates and checking what really landed.
import { TABS, TapjobError } from './schema.mjs';
import { encodeCell, parseTable } from './table.mjs';
import { parseCell, malformed } from './values.mjs';
import { digestOf } from './digest.mjs';

// table is parseTable's result from a complete, fresh read. Each update names
// the row where the ID was just seen; write it, then re-read by ID.
export function cellUpdates(tab, table, id, changes, options) {
  const { id: idColumn, columns: types } = TABS[tab];
  const record = table.records.find((r) => r[idColumn] === id);
  if (!record) throw new TapjobError('NOT_FOUND', `No ${tab} record has that ID.`);
  return Object.entries(changes).map(([header, value]) => {
    if (header === idColumn || !Object.hasOwn(types, header)) malformed(`an update to ${tab}`);
    const cell = encodeCell(types[header], value, options);
    parseCell(types[header], encodeCell(types[header], value), `${tab}, ${header}`);
    return { tab, row: record._row, column: table.columns[header], header, value: cell };
  });
}

const comparable = (tab, record) => {
  const headers = Object.keys(TABS[tab].columns);
  const row = headers.map((h) => encodeCell(TABS[tab].columns[h], record[h]));
  return digestOf(parseTable(tab, [headers, row]).records[0]);
};

// After a lost or partial append: retry only `missing`, and stop on `conflicting`.
export function reconcileAppend(tab, intended, readBack) {
  const idColumn = TABS[tab].id;
  const found = new Map(readBack.map((r) => [r[idColumn], r]));
  const result = { landed: [], missing: [], conflicting: [] };
  for (const record of intended) {
    const id = record[idColumn];
    if (!found.has(id)) result.missing.push(id);
    else result[comparable(tab, record) === comparable(tab, found.get(id)) ? 'landed' : 'conflicting'].push(id);
  }
  return result;
}

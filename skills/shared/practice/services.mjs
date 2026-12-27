// Offline stand-ins for the connected Sheet and mail apps, for tests and
// practice. They hold rows in memory and log every operation. Nothing here
// opens a network connection.
import { SCHEMA_VERSION, TAB_NAMES, tabNamesForVersion, tabsForVersion } from '../lib/schema.mjs';
import { encodeRecord } from '../lib/table.mjs';
import { sheetValues } from '../fixtures/records.mjs';

export function createPracticeServices(records, options = {}) {
  const { rowsPerRead = 100, columns = {}, mailbox = 'person@example.test', sheetId = 'sheet-synthetic-1', version = SCHEMA_VERSION, includeOldHistory = true } = options;
  let { failAfterRows = Infinity } = options;
  const tabNames = tabNamesForVersion(version);
  const tabSpecs = tabsForVersion(version);
  const log = { reads: [], writes: [], mailReads: [], sends: [] };
  const grid = Object.fromEntries(tabNames.map((tab) => {
    const values = sheetValues(tab, records[tab] ?? [], { version, includeOldHistory });
    const header = columns[tab] ?? values[0];
    const at = values[0];
    return [tab, [header, ...values.slice(1).map((row) => header.map((h) => (at.includes(h) ? row[at.indexOf(h)] : '')))]];
  }));

  const sheet = {
    // startRow counts from 1, the header row. The grid ends at the last record, and
    // a read goes on to that row.
    async readRows(tab, startRow, count) {
      const rows = grid[tab].length;
      const size = Math.min(count, rowsPerRead, rows - startRow + 1);
      log.reads.push({ tab, startRow, count: size });
      const values = grid[tab].slice(startRow - 1, startRow - 1 + size).map((r) => [...r]);
      return { startRow, count: size, values, more: startRow + size - 1 < rows, grid: { before: rows, after: rows } };
    },
    // failAfterRows drops the connection once, partway through an append.
    async appendRecords(tab, added) {
      for (const [i, record] of added.entries()) {
        if (i === failAfterRows) {
          failAfterRows = Infinity;
          throw new Error('Connection lost during append');
        }
        grid[tab].push(encodeRecord(tab, record, grid[tab][0], { version }));
        log.writes.push({ tab, id: record[tabSpecs[tab].id] });
      }
    },
    async updateCells(updates) {
      for (const { tab, row, column, value } of updates) {
        grid[tab][row - 1][column] = value;
        log.writes.push({ tab, row, column });
      }
    },
    async fileMetadata() {
      return { id: sheetId, owner: mailbox, sharedWith: [], trashed: false };
    },
  };
  const mail = {
    async accounts() {
      return [mailbox];
    },
    async search(query) {
      log.mailReads.push(query);
      return [];
    },
    async send(message) {
      log.sends.push(message);
    },
  };
  return { sheet, mail, log, tabNames };
}

// Reads every page of each tab into the snapshot shape loadStore takes.
export async function readSnapshot(services, tabs = services.tabNames ?? TAB_NAMES, pageSize = 100) {
  const result = { tabs: {} };
  for (const tab of tabs) {
    const pages = [];
    let startRow = 1;
    let more = true;
    while (more) {
      const page = await services.sheet.readRows(tab, startRow, pageSize);
      pages.push(page);
      more = page.more;
      startRow += page.count;
    }
    result.tabs[tab] = { pages };
  }
  return result;
}

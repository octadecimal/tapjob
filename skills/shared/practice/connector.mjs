// An offline stand-in for the connected Gmail and Drive apps, with the answers
// shaped as the real ones were on Dec 24, 2026 (../connected-tools.md): one
// link per call, one Drive profile, no trash or owner field, paged searches that give only an ID
// and a title, typed cells, a default tab, grids that end at the last record and
// a limit on reads. Tool names are the real ones; argument names are only close.
// Everything is in memory and synthetic.

// Google's day count, for a cell that was read as a date.
const serial = (date) => Date.parse(`${date}T00:00Z`) / 86400000 + 25569;

// What an app that reads typed text would make of it.
function interpret(text) {
  if (text.startsWith("'")) return text.slice(1);
  if (/^=(\d+)\+(\d+)$/.test(text)) return text.slice(1).split('+').reduce((sum, n) => sum + Number(n), 0);
  if (text.startsWith('=')) return '#ERROR!';
  if (/^[+-]?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return serial(text);
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true';
  return text;
}

const unquote = (text) => text.replace(/\\(.)/g, '$1');
const MIME = 'application/vnd.google-apps.spreadsheet';

// The few filter terms Tapjob uses. Anything else is an error, as it would be.
export function matcher(query) {
  const terms = [...query.matchAll(/\s*(?:and\s+)?(?:(name|mimeType) (=|contains) '((?:\\.|[^'\\])*)'|(trashed) = (true|false))\s*/gy)];
  if (terms.reduce((n, t) => n + t[0].length, 0) !== query.length || !terms.length) throw new Error('Invalid query');
  return (file) => terms.every(([, field, operator, value, trashed, state]) => {
    if (trashed) return file.trashed === (state === 'true');
    if (field === 'mimeType') return file.mimeType === unquote(value);
    // "contains" matches the start of any word, so unrelated titles come back.
    return operator === '=' ? file.title === unquote(value)
      : file.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(unquote(value).toLowerCase().trim()));
  });
}

// What setup's two searches and the metadata of their results say about these
// files, for a stand-in without a search of its own. A file whose trash status
// is not given comes back from both.
export function searched(files, queries) {
  const run = (query, trashed) => {
    const matches = matcher(query);
    const hits = files.filter((f) => matches({ mimeType: MIME, ...f, trashed: f.trashed ?? trashed }));
    return { query, pages: [{ pageToken: null, files: hits.map(({ id, title }) => ({ id, title })), nextPageToken: null }] };
  };
  return { searches: { active: run(queries.active, false), trashed: run(queries.trashed, true) }, files: files.map(({ tabs, ...file }) => file) };
}

// gmail, drive: [{ link_id, address }]. Drive shows and serves only the link
// named last with useDrive, the first one until then. interprets: the app reads typed text.
// around(name, run): wraps each call, so a test can lose it before or after.
// readsPerMinute counts calls that read a Sheet, by the time clock() gives.
export function createConnector({
  gmail, drive, interprets = false, pageSize = 2, around = (name, run) => run(), defaultTab = 'Sheet1',
  readsPerMinute = 120, clock = () => 0,
}) {
  const files = [];
  const log = [];
  let [current] = drive;
  const useDrive = (id) => { current = drive.find((l) => l.link_id === id); };
  const known = (list, id) => list.find((l) => l.link_id === id) ?? (() => { throw new Error('Unknown link_id'); })();
  const driveLink = (id) => known([current], id);
  const reach = (id, fileId) => {
    const { address } = driveLink(id);
    const file = files.find((f) => f.id === fileId && f.permissions.some((p) => p.emailAddress === address));
    return file ?? (() => { throw new Error('File not found'); })();
  };
  const add = (address, title, over = {}) => {
    const file = {
      id: `practice-file-${files.length + 1}`, title, mimeType: MIME, trashed: false, shared: false,
      permissions: [{ type: 'user', role: 'owner', emailAddress: address }], tabs: [{ sheetId: 0, title: defaultTab, rowCount: 1000, rows: [] }], ...over,
    };
    files.push(file);
    return file;
  };
  const cell = ({ userEnteredValue: v = {} }) => {
    if ('stringValue' in v) return interprets ? interpret(v.stringValue) : v.stringValue;
    return v.boolValue ?? v.numberValue ?? '';
  };
  const requests = {
    addSheet(file, { properties }) {
      if (file.tabs.some((t) => t.title === properties.title)) throw new Error('A tab with that name already exists');
      const sheetId = 1000 + file.tabs.length;
      file.tabs.push({ sheetId, title: properties.title, rowCount: 1000, rows: [] });
      return { addSheet: { properties: { sheetId, title: properties.title } } };
    },
    appendCells(file, { sheetId, rows }) {
      const tab = file.tabs.find((t) => t.sheetId === sheetId);
      tab.rows.push(...rows.map((r) => r.values.map(cell)));
      // The grid grows only as far as the last record.
      tab.rowCount = Math.max(tab.rowCount, tab.rows.length);
      return {};
    },
    updateCells(file, { start, rows }) {
      const tab = file.tabs.find((t) => t.sheetId === start.sheetId);
      rows.forEach((row, r) => row.values.forEach((value, c) => {
        const at = start.rowIndex + r;
        while (tab.rows.length <= at) tab.rows.push([]);
        const line = tab.rows[at];
        while (line.length < start.columnIndex + c) line.push('');
        line[start.columnIndex + c] = cell(value);
      }));
      return {};
    },
  };

  const reads = [];
  const countRead = () => {
    while (reads.length && reads[0] <= clock() - 60000) reads.shift();
    if (reads.length >= readsPerMinute) throw new Error('HTTP 429: Quota exceeded for read requests per minute per user');
    reads.push(clock());
  };
  // Blank cells and rows at the end are left out. A row past the grid is an error.
  const readRange = (file, range, valueRenderOption) => {
    const [, name, first, last] = range.match(/^'(.+)'!A(\d+):[A-Z]+(\d+)$/);
    const tab = file.tabs.find((t) => t.title === name);
    if (Number(last) > tab.rowCount) throw new Error(`HTTP 400: Range (${range}) exceeds grid limits. Max rows: ${tab.rowCount}`);
    const rows = tab.rows.slice(first - 1, last).map((r) => r.slice(0, r.findLastIndex((v) => v !== '') + 1));
    const values = rows.slice(0, rows.findLastIndex((r) => r.length) + 1);
    return { range, values: valueRenderOption === 'UNFORMATTED_VALUE' ? structuredClone(values) : values.map((r) => r.map(String)) };
  };

  const tools = {
    gmail_get_profile: ({ link_id }) => ({ emailAddress: known(gmail, link_id).address }),
    google_drive_get_profile(input) {
      if (Object.keys(input).length) throw new Error('google_drive_get_profile takes no arguments');
      return { emailAddress: current.address };
    },
    google_drive_create_file: ({ link_id, title, mimeType }) => ({ id: add(driveLink(link_id).address, title, { mimeType }).id }),
    google_drive_get_spreadsheet_metadata({ link_id, spreadsheetId }) {
      const file = reach(link_id, spreadsheetId);
      countRead();
      return { sheets: file.tabs.map(({ sheetId, title, rowCount }) => ({ properties: { sheetId, title, gridProperties: { rowCount, columnCount: 26 } } })) };
    },
    // Trash status is never reported, whatever is asked for.
    google_drive_get_file_metadata({ link_id, fileId }) {
      const { id, title, mimeType, shared, permissions } = reach(link_id, fileId);
      return structuredClone({ id, title, mimeType, shared, permissions });
    },
    google_drive_search({ link_id, query, pageToken }) {
      const { address } = driveLink(link_id);
      const matches = matcher(query);
      const found = files.filter((f) => f.permissions.some((p) => p.emailAddress === address) && matches(f));
      const start = pageToken ? Number(pageToken.split('-')[1]) : 0;
      const more = start + pageSize < found.length;
      return { files: found.slice(start, start + pageSize).map(({ id, title }) => ({ id, title })), ...(more ? { nextPageToken: `page-${start + pageSize}` } : {}) };
    },
    google_drive_batch_update_spreadsheet({ link_id, spreadsheetId, requests: list }) {
      const file = reach(link_id, spreadsheetId);
      const before = structuredClone(file.tabs);
      try {
        return { replies: list.map((request) => Object.entries(request).map(([name, body]) => requests[name](file, body))[0]) };
      } catch (error) {
        file.tabs = before;
        throw error;
      }
    },
    google_drive_get_spreadsheet_range({ link_id, spreadsheetId, range, valueRenderOption }) {
      const file = reach(link_id, spreadsheetId);
      countRead();
      return readRange(file, range, valueRenderOption);
    },
    // Several ordered ranges, counted as one read.
    google_drive_get_spreadsheet_ranges({ link_id, spreadsheetId, ranges, valueRenderOption }) {
      const file = reach(link_id, spreadsheetId);
      countRead();
      return { valueRanges: ranges.map((range) => readRange(file, range, valueRenderOption)) };
    },
  };

  const call = (name, input) => {
    log.push({ name, input });
    return around(name, () => tools[name](input), input);
  };
  return { files, log, add, call, useDrive, driveLink: () => current.link_id };
}

// An offline stand-in for the connected Gmail and Drive apps, with the answers
// shaped as the real ones were on Dec 24, 2026 (../connected-tools.md): one
// link per call, no trash or owner field, paged searches that give only an ID
// and a title, and typed cells. Everything is in memory and synthetic. Names
// starting with `practice_` stand in for tools whose real name was not recorded.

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
function matcher(query) {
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

// gmail, drive: [{ link_id, address }]. interprets: the app reads typed text.
// around(name, run): wraps each call, so a test can lose it before or after.
export function createConnector({ gmail, drive, interprets = false, pageSize = 2, around = (name, run) => run() }) {
  const files = [];
  const log = [];
  const link = (app, id) => app.find((l) => l.link_id === id) ?? (() => { throw new Error('Unknown link_id'); })();
  const reach = (id, fileId) => {
    const { address } = link(drive, id);
    const file = files.find((f) => f.id === fileId && f.permissions.some((p) => p.emailAddress === address));
    return file ?? (() => { throw new Error('File not found'); })();
  };
  const add = (address, title, over = {}) => {
    const file = {
      id: `practice-file-${files.length + 1}`, title, mimeType: MIME, trashed: false, shared: false,
      permissions: [{ type: 'user', role: 'owner', emailAddress: address }], tabs: [{ sheetId: 0, title: 'Sheet1', rows: [] }], ...over,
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
      file.tabs.push({ sheetId, title: properties.title, rows: [] });
      return { addSheet: { properties: { sheetId, title: properties.title } } };
    },
    appendCells(file, { sheetId, rows }) {
      file.tabs.find((t) => t.sheetId === sheetId).rows.push(...rows.map((r) => r.values.map(cell)));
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

  const tools = {
    gmail_get_profile: ({ link_id }) => ({ emailAddress: link(gmail, link_id).address }),
    practice_drive_get_profile: ({ link_id }) => ({ emailAddress: link(drive, link_id).address }),
    practice_create_spreadsheet: ({ link_id, title }) => ({ spreadsheetId: add(link(drive, link_id).address, title).id }),
    practice_list_tabs: ({ link_id, spreadsheetId }) => reach(link_id, spreadsheetId).tabs.map(({ sheetId, title }) => ({ sheetId, title })),
    // Trash status is never reported, whatever is asked for.
    google_drive_get_file_metadata({ link_id, fileId }) {
      const { id, title, mimeType, shared, permissions } = reach(link_id, fileId);
      return structuredClone({ id, title, mimeType, shared, permissions });
    },
    google_drive_search({ link_id, query, pageToken }) {
      const { address } = link(drive, link_id);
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
    // Blank cells and rows at the end are left out, as the real app does.
    google_drive_get_spreadsheet_range({ link_id, spreadsheetId, range, valueRenderOption }) {
      const [, name, first, last] = range.match(/^'(.+)'!A(\d+):[A-Z]+(\d+)$/);
      if (Number(last) > 1000) throw new Error('Range exceeds grid limits');
      const rows = reach(link_id, spreadsheetId).tabs.find((t) => t.title === name).rows.slice(first - 1, last).map((r) => r.slice(0, r.findLastIndex((v) => v !== '') + 1));
      const values = rows.slice(0, rows.findLastIndex((r) => r.length) + 1);
      return { values: valueRenderOption === 'UNFORMATTED_VALUE' ? values : values.map((r) => r.map(String)) };
    },
  };

  const call = (name, input) => {
    log.push({ name, input });
    return around(name, () => tools[name](input), input);
  };
  return { files, log, add, call };
}

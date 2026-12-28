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

export class ConnectorFault extends Error {
  constructor(code, message, tool) {
    super(message);
    this.code = code;
    this.tool = tool;
  }
}

function colToIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function parseA1Range(range) {
  const m = /^'?(.+?)'?!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
  if (!m) throw new Error(`HTTP 400: Invalid range (${range})`);
  const [, name, sCol, sRow, eCol, eRow] = m;
  const startCol = colToIndex(sCol);
  const endCol = colToIndex(eCol);
  const first = Number(sRow);
  const last = Number(eRow);
  if (first < 1 || last < first || startCol < 1 || endCol < startCol) {
    throw new Error(`HTTP 400: Invalid range (${range})`);
  }
  return { name, startCol, endCol, first, last };
}

function normalizeTabs(tabs) {
  return tabs.map((tab) => {
    const rows = tab.rows ?? [];
    const width = tab.columnCount ?? Math.max(26, ...rows.map((r) => r.length));
    return { ...tab, rowCount: tab.rowCount ?? 1000, columnCount: width, rows };
  });
}

function createFaultRunner() {
  const queue = [];
  const matches = (rule, name, input) => {
    if (typeof rule === 'function') return rule(name, input);
    const tool = rule?.tool;
    if (tool === undefined) return true;
    if (typeof tool === 'string') return tool === name;
    if (Array.isArray(tool)) return tool.includes(name);
    if (tool instanceof RegExp) return tool.test(name);
    return false;
  };
  const enqueue = (kind, rule = {}) => {
    const spec = typeof rule === 'number' ? { at: rule } : typeof rule === 'function' ? { match: rule } : rule;
    queue.push({ kind, match: spec.match ?? spec, at: spec.at ?? 1, once: spec.once !== false, seen: 0 });
  };
  const runWithFault = (name, input, run) => {
    const idx = queue.findIndex((entry) => matches(entry.match, name, input));
    if (idx < 0) return run();
    const entry = queue[idx];
    entry.seen += 1;
    if (entry.seen < entry.at) return run();
    if (entry.once) queue.splice(idx, 1);
    if (entry.kind === 'CUT') throw new ConnectorFault('CUT', `Connection cut before ${name}`, name);
    run();
    throw new ConnectorFault('LOST_ANSWER', `Answer lost after ${name}`, name);
  };
  return {
    cut: (rule) => enqueue('CUT', rule),
    loseAnswer: (rule) => enqueue('LOST_ANSWER', rule),
    clearFaults: () => { queue.length = 0; },
    runWithFault,
  };
}

// The few filter terms Tapjob uses. Anything else is an error, as it would be.
export function matcher(query) {
  const terms = [...query.matchAll(/\s*(?:and\s+)?(?:(name|title|mimeType) (=|contains) '((?:\\.|[^'\\])*)'|(trashed) = (true|false))\s*/gy)];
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

// Ordered requests on one Sheet: all of them, or none when one fails.
function batchUpdate({ interprets = false } = {}) {
  const cell = ({ userEnteredValue: v = {} }) => {
    if ('stringValue' in v) return interprets ? interpret(v.stringValue) : v.stringValue;
    return v.boolValue ?? v.numberValue ?? '';
  };
  const requests = {
    addSheet(file, { properties }) {
      if (file.tabs.some((t) => t.title === properties.title)) throw new Error('A tab with that name already exists');
      let sheetId = properties.sheetId;
      if (sheetId !== undefined) {
        if (!Number.isInteger(sheetId) || sheetId < 0 || file.tabs.some((t) => t.sheetId === sheetId)) {
          throw new Error('HTTP 400: A tab with that sheetId already exists');
        }
      } else {
        sheetId = 1000 + file.tabs.length;
        while (file.tabs.some((t) => t.sheetId === sheetId)) sheetId += 1;
      }
      file.tabs.push({
        sheetId,
        title: properties.title,
        rowCount: properties.gridProperties?.rowCount ?? 1000,
        columnCount: properties.gridProperties?.columnCount ?? 26,
        rows: [],
      });
      return { addSheet: { properties: { sheetId, title: properties.title } } };
    },
    insertDimension(file, { range }) {
      const tab = file.tabs.find((t) => t.sheetId === range?.sheetId);
      if (!tab) throw new Error('HTTP 400: Tab not found');
      const { dimension, startIndex, endIndex } = range ?? {};
      if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex) || startIndex < 0 || endIndex <= startIndex) {
        throw new Error('HTTP 400: Invalid insertDimension range');
      }
      const count = endIndex - startIndex;
      if (dimension === 'COLUMNS') {
        const maxCols = tab.columnCount ?? 26;
        if (startIndex >= maxCols) {
          throw new Error(`HTTP 400: Invalid insertDimension: startIndex ${startIndex} must be less than columnCount ${maxCols}`);
        }
        tab.columnCount = maxCols + count;
        const blanks = Array.from({ length: count }, () => '');
        for (const row of tab.rows) {
          if (row.length > startIndex) row.splice(startIndex, 0, ...blanks);
        }
        return {};
      }
      if (dimension === 'ROWS') {
        if (startIndex >= tab.rowCount) {
          throw new Error(`HTTP 400: Invalid insertDimension: startIndex ${startIndex} must be less than rowCount ${tab.rowCount}`);
        }
        tab.rowCount += count;
        if (tab.rows.length > startIndex) tab.rows.splice(startIndex, 0, ...Array.from({ length: count }, () => []));
        return {};
      }
      throw new Error(`HTTP 400: Unsupported dimension ${dimension}`);
    },
    appendDimension(file, { sheetId, dimension, length }) {
      const tab = file.tabs.find((t) => t.sheetId === sheetId);
      if (!tab) throw new Error('HTTP 400: Tab not found');
      if (!Number.isInteger(length) || length < 1) throw new Error('HTTP 400: Invalid appendDimension length');
      if (dimension === 'COLUMNS') {
        tab.columnCount = (tab.columnCount ?? 26) + length;
        return {};
      }
      if (dimension === 'ROWS') {
        tab.rowCount += length;
        return {};
      }
      throw new Error(`HTTP 400: Unsupported dimension ${dimension}`);
    },
    appendCells(file, { sheetId, rows }) {
      const tab = file.tabs.find((t) => t.sheetId === sheetId);
      if (!tab) throw new Error('HTTP 400: Tab not found');
      const maxCols = tab.columnCount ?? 26;
      for (const r of rows) {
        if ((r.values?.length ?? 0) > maxCols) {
          throw new Error(`HTTP 400: Append exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${maxCols}`);
        }
      }
      tab.rows.push(...rows.map((r) => r.values.map(cell)));
      // The grid grows only as far as the last record.
      tab.rowCount = Math.max(tab.rowCount, tab.rows.length);
      return {};
    },
    updateCells(file, { start, rows }) {
      const tab = file.tabs.find((t) => t.sheetId === start.sheetId);
      if (!tab) throw new Error('HTTP 400: Tab not found');
      const maxCols = tab.columnCount ?? 26;
      rows.forEach((row, r) => row.values.forEach((value, c) => {
        const atRow = start.rowIndex + r;
        const atCol = start.columnIndex + c;
        if (atRow < 0 || atRow >= tab.rowCount || atCol < 0 || atCol >= maxCols) {
          throw new Error(`HTTP 400: Range exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${maxCols}`);
        }
        while (tab.rows.length <= atRow) tab.rows.push([]);
        const line = tab.rows[atRow];
        while (line.length < atCol) line.push('');
        line[atCol] = cell(value);
      }));
      return {};
    },
  };
  return (file, list) => {
    const before = structuredClone(file.tabs);
    try {
      return list.map((request) => Object.entries(request).map(([name, body]) => requests[name](file, body))[0]);
    } catch (error) {
      file.tabs = before;
      throw error;
    }
  };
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
  const faults = createFaultRunner();
  const add = (address, title, over = {}) => {
    const file = {
      id: `practice-file-${files.length + 1}`, title, mimeType: MIME, trashed: false, shared: false,
      permissions: [{ type: 'user', role: 'owner', emailAddress: address }],
      tabs: normalizeTabs(over.tabs ?? [{ sheetId: 0, title: defaultTab, rowCount: 1000, columnCount: 26, rows: [] }]),
      ...over,
    };
    if (over.tabs) file.tabs = normalizeTabs(over.tabs);
    files.push(file);
    return file;
  };
  const update = batchUpdate({ interprets });

  const reads = [];
  const countRead = () => {
    while (reads.length && reads[0] <= clock() - 60000) reads.shift();
    if (reads.length >= readsPerMinute) throw new Error('HTTP 429: Quota exceeded for read requests per minute per user');
    reads.push(clock());
  };
  // Blank cells and rows at the end are left out. A row or column past the grid is an error.
  const readRange = (file, range, valueRenderOption) => {
    const { name, startCol, endCol, first, last } = parseA1Range(range);
    const tab = file.tabs.find((t) => t.title === name);
    if (!tab) throw new Error(`HTTP 400: Unable to parse range: ${range}`);
    const maxCols = tab.columnCount ?? 26;
    if (last > tab.rowCount || endCol > maxCols) {
      throw new Error(`HTTP 400: Range (${range}) exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${maxCols}`);
    }
    const rows = tab.rows.slice(first - 1, last).map((r) => {
      const sliced = r.slice(startCol - 1, endCol);
      return sliced.slice(0, sliced.findLastIndex((v) => v !== '') + 1);
    });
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
      return { sheets: file.tabs.map(({ sheetId, title, rowCount, columnCount }) => ({ properties: { sheetId, title, gridProperties: { rowCount, columnCount: columnCount ?? 26 } } })) };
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
      return { replies: update(reach(link_id, spreadsheetId), list) };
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
    return around(name, () => faults.runWithFault(name, input, () => tools[name](input)), input);
  };
  return { files, log, add, call, useDrive, driveLink: () => current.link_id, cut: faults.cut, loseAnswer: faults.loseAnswer, clearFaults: faults.clearFaults };
}

// The same for Claude's own connectors, as they answered on Dec 25, 2026
// (../connected-tools-claude.md): no account is shown, metadata names the owner and
// the trash, the search field is `title`, a Sheet in the trash cannot be read, and a
// range that passes the grid is cut without a word. address: whose Google account
// Claude is connected to. Answers are text, as a hook gets them.
export function createClaudeConnector({ address, pageSize = 50, around = (name, run) => run() }) {
  const files = [];
  const log = [];
  const faults = createFaultRunner();
  const refuse = (message) => { throw new Error(message); };
  const update = batchUpdate();
  const reach = (id) => files.find((f) => f.id === id && f.permissions.some((p) => p.emailAddress === address)) ?? refuse('Requested entity was not found.');
  const about = ({ id, title, mimeType, trashed, permissions, createdTime }) => ({
    capabilities: { canEdit: true, canTrash: true }, createdTime, fileSize: '1024', id, mimeType, owner: permissions.find((p) => p.role === 'owner').emailAddress, title, trashed,
  });
  const add = (owner, title, over = {}) => {
    const file = {
      id: `claude-file-${files.length + 1}`, title, mimeType: MIME, trashed: false, createdTime: new Date().toISOString(),
      permissions: [{ displayName: 'Person', emailAddress: owner, id: '1', role: 'owner', type: 'user' }],
      tabs: normalizeTabs(over.tabs ?? [{ sheetId: 0, title: 'Sheet1', rowCount: 1000, columnCount: 26, rows: [] }]),
      ...over,
    };
    if (over.tabs) file.tabs = normalizeTabs(over.tabs);
    files.push(file);
    return file;
  };
  const effective = (v) => (v === '' || v === undefined ? {} : { effectiveValue: { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof v]]: v } });
  // Blank rows at the end are left out of `rowData`, never out of `rowMetadata`.
  const grid = (tab, first, last, startCol, endCol) => {
    const rows = tab.rows.slice(first - 1, last).map((row) => row.slice(startCol - 1, endCol));
    const lines = rows.slice(0, rows.findLastIndex((row) => row.some((v) => v !== '')) + 1);
    return {
      ...(lines.length && { rowData: lines.map((row) => ({ values: row.map(effective) })) }),
      ...(first > 1 && { startRow: first - 1 }),
      ...(startCol > 1 && { startColumn: startCol - 1 }),
      rowMetadata: Array.from({ length: last - first + 1 }, () => ({ pixelSize: 21 })),
    };
  };
  const tools = {
    create_file: ({ title, contentMimeType }) => about(add(address, title, { mimeType: contentMimeType })),
    get_file_metadata: ({ fileId, includeRichMetadata }) => ({ ...about(reach(fileId)), ...(includeRichMetadata && { visibility: reach(fileId).permissions.length > 1 ? 'LIMITED' : 'PRIVATE' }) }),
    get_file_permissions: ({ fileId }) => ({ permissions: structuredClone(reach(fileId).permissions) }),
    search_files({ query, pageToken }) {
      if (/\bname /.test(query)) refuse('Invalid query field: name');
      const found = files.filter((f) => f.permissions.some((p) => p.emailAddress === address) && matcher(query)(f));
      const start = pageToken ? Number(pageToken.split('-')[1]) : 0;
      if (!found.length) return {};
      return { files: found.slice(start, start + pageSize).map(about), ...(start + pageSize < found.length && { nextPageToken: `page-${start + pageSize}` }) };
    },
    get_spreadsheet({ spreadsheetId, includeGridData = false, ranges = [], fields = [] }) {
      const file = reach(spreadsheetId);
      if (file.trashed) refuse(`Permission denied for document: ${spreadsheetId}`);
      const wanted = ranges.map((range) => {
        const { name, startCol, endCol, first, last } = parseA1Range(range);
        const tab = file.tabs.find((t) => t.title === name);
        if (!tab) refuse(`Unable to parse range: ${range}`);
        const maxCols = tab.columnCount ?? 26;
        if (first > tab.rowCount || startCol > maxCols) {
          refuse(`Range (${range}) exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${maxCols}`);
        }
        return { tab, first, last: Math.min(last, tab.rowCount), startCol, endCol: Math.min(endCol, maxCols) };
      });
      const selection = wanted.length
        ? wanted
        : file.tabs.map((tab) => ({ tab, first: 1, last: tab.rowCount, startCol: 1, endCol: tab.columnCount ?? 26 }));
      return {
        content: {
          sheets: selection.map(({ tab, first, last, startCol, endCol }) => {
            const block = grid(tab, first, last, startCol, endCol);
            if (!fields.some((field) => field.startsWith('sheets.data.rowMetadata'))) delete block.rowMetadata;
            return {
              ...(includeGridData && { data: [block] }),
              properties: { gridProperties: { rowCount: tab.rowCount, columnCount: tab.columnCount ?? 26 }, sheetId: tab.sheetId, title: tab.title },
            };
          }),
        },
      };
    },
    update_spreadsheet: ({ spreadsheetId, requests }) => ({ content: { replies: update(reach(spreadsheetId), requests), spreadsheetId, status: 'success' } }),
  };
  const call = (name, input) => {
    log.push({ name, input });
    return around(name, () => faults.runWithFault(name, input, () => JSON.stringify(tools[name](input))), input);
  };
  return { files, log, add, call, cut: faults.cut, loseAnswer: faults.loseAnswer, clearFaults: faults.clearFaults };
}

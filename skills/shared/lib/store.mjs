// Loads a snapshot of the Sheet and checks that its records fit together.
// Snapshot: { tabs: { <Tab>: { pages } } }, as assemblePages takes them.
import { APPLICATION_HISTORY_TAB, SCHEMA_VERSION, SCHEMA_VERSIONS, tabNamesForVersion, TapjobError } from './schema.mjs';
import { parseTable, assemblePages } from './table.mjs';
import { parseProfile, parseSchemaVersion } from './profile.mjs';
import { loadApplicationHistory } from './history-events.mjs';

export const retryOf = (application) => application.evidence.find((e) => e.kind === 'retryOf')?.applicationId ?? null;

const dangling = (what) => {
  throw new TapjobError('REFERENCE', `A record points to ${what} that is not in the Sheet.`);
};

const readTab = (snapshot, tab, version) => parseTable(tab, assemblePages(tab, snapshot?.tabs?.[tab]?.pages), { version }).records;

// Inspect Profile's schemaVersion without running full parseProfile validation so version 1
// sheets preserve the exact tab-read error ordering (HEADERS / INCOMPLETE_READ before parseProfile).
export function peekSchemaVersion(profileRows) {
  const matches = profileRows.filter((row) => row.key === 'schemaVersion');
  if (matches.length !== 1) return SCHEMA_VERSION;
  const parsed = parseSchemaVersion(matches[0].value);
  return parsed === '2-to-1' || parsed === 2 ? parsed : SCHEMA_VERSION;
}

export function loadStore(snapshot, { tabs, versions = SCHEMA_VERSIONS } = {}) {
  let version = SCHEMA_VERSION;
  const read = {};
  const needProfileFirst = !tabs || tabs.includes('Profile');
  if (needProfileFirst) {
    read.Profile = readTab(snapshot, 'Profile', SCHEMA_VERSION);
    const peeked = peekSchemaVersion(read.Profile);
    if (peeked === '2-to-1' || (peeked === 2 && !versions.includes(2))) {
      // Refuse unsupported schema version immediately with SCHEMA_VERSION.
      parseProfile(read.Profile, { versions });
    }
    if (peeked === 2) version = 2;
  }
  const requested = tabs ? [...tabs] : tabNamesForVersion(version);
  if (version === 2 && requested.includes('Jobs') && !requested.includes(APPLICATION_HISTORY_TAB)) {
    requested.push(APPLICATION_HISTORY_TAB);
  }
  for (const tab of requested) {
    if (tab in read) continue;
    read[tab] = readTab(snapshot, tab, version);
  }
  const profile = parseProfile(read.Profile, { versions });
  const store = {
    profileRows: read.Profile, profile,
    answers: read.Answers ?? [], jobs: read.Jobs ?? [], applications: read.Applications ?? [],
    replies: read.Replies ?? [], outreach: read.Outreach ?? [], certifications: read.Certifications ?? [],
  };
  if (version === 2 && requested.includes('Jobs')) {
    const loaded = loadApplicationHistory(store.jobs, read[APPLICATION_HISTORY_TAB] ?? []);
    store.applicationHistory = loaded.rows;
    store.historyIntegrity = loaded.integrity;
  }
  const jobs = new Set(store.jobs.map((j) => j.jobId));
  const answers = new Set(store.answers.map((a) => a.answerId));
  const applications = new Map(store.applications.map((a) => [a.applicationId, a]));
  const attempts = new Set();
  for (const application of store.applications) {
    if (!jobs.has(application.jobId)) dangling('a job');
    if (!application.answerIds.every((id) => answers.has(id))) dangling('an answer');
    if (!store.profile[`batch/${application.batchId}`]) dangling('a batch');
    if (application.attemptId) {
      if (attempts.has(application.attemptId)) throw new TapjobError('DUPLICATE_ID', 'Two applications share one attemptId.');
      attempts.add(application.attemptId);
    }
    const earlier = retryOf(application);
    if (earlier !== null) {
      const previous = applications.get(earlier);
      if (!previous || previous.jobId !== application.jobId) dangling('an earlier attempt');
    }
  }
  for (const application of store.applications) {
    if (application.evidence.filter((e) => e.kind === 'retryOf').length > 1) throw new TapjobError('REFERENCE', 'An attempt follows more than one earlier attempt.');
    const seen = new Set();
    for (let row = application; row; row = applications.get(retryOf(row))) {
      if (seen.has(row.applicationId)) throw new TapjobError('REFERENCE', 'A retry chain loops back on itself.');
      seen.add(row.applicationId);
    }
  }
  for (const reply of store.replies) if (reply.applicationId && !applications.has(reply.applicationId)) dangling('an application');
  return store;
}

// Apply planned cell updates and row appends to a copy of raw Sheet tab arrays
// and load the result with the real `loadStore`, preserving every loader rule
// and non-enumerable job property (`_oldHistory`, `_hasOldHistory`, `_row`).
export function simulateStore(rawTabs, { before = [], appends = [], updates = [] } = {}, { tabs, versions = SCHEMA_VERSIONS, interpretsInput = false } = {}) {
  const unquote = (v) => (interpretsInput && typeof v === 'string' ? v.replace(/^'/, '') : v);
  const copied = Object.fromEntries(Object.entries(rawTabs).map(([tab, rows]) => [tab, rows.map((r) => [...r])]));
  const applyCells = (cells) => {
    for (const c of cells ?? []) {
      const rows = copied[c.tab];
      if (!rows) continue;
      while (rows.length < c.row) rows.push([]);
      rows[c.row - 1][c.column] = unquote(c.value);
    }
  };
  applyCells(before);
  for (const entry of appends ?? []) {
    const rows = copied[entry.tab];
    if (!rows) continue;
    const toAdd = entry.rows ?? (entry.values ? [entry.values] : []);
    for (const row of toAdd) rows.push(row.map(unquote));
  }
  applyCells(updates);
  const snapshot = {
    tabs: Object.fromEntries(Object.entries(copied).map(([tab, rows]) => {
      const size = Math.max(1, rows.length);
      return [tab, { pages: [{ startRow: 1, count: size, values: rows, more: false, grid: { before: size, after: size } }] }];
    })),
  };
  return loadStore(snapshot, { tabs: tabs ?? Object.keys(copied), versions });
}

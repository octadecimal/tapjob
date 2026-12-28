// Shared dual-version (v1 + v2) runner and single canonical list of scenario
// tests that only apply to schema version 1, with the reason for each.
import { test as nodeTest } from 'node:test';
import { NOW } from '../../skills/shared/fixtures/records.mjs';
import {
  eventIdFor,
  formatHistoryRows,
  loadApplicationHistory,
  oldHistoryDigest,
  postingMatchFor,
} from '../../skills/shared/lib/history-events.mjs';
import { readableTextsForStore } from '../../skills/shared/lib/readable-status.mjs';
import { APPLICATION_HISTORY_TAB } from '../../skills/shared/lib/schema.mjs';

// Every scenario test across the 7 core scenario files that only makes sense on
// schema version 1, listed in one place with its exact reason.
export const V1_ONLY_TESTS = {
  'apply-batch': {},
  attempt: {},
  'mail-attempt': {},
  'late-mail': {},
  track: {
    'the scripts take steps on standard input, use this machine’s clock and refuse in plain words':
      'Spawns the CLI script directly, where schema version 2 is intentionally refused outside opt-in tests until migration ships.',
  },
  find: {
    'the command reads standard input, writes no record files and runs when installed beside shared':
      'Spawns the find.mjs CLI subprocess directly, where schema version 2 is intentionally refused outside opt-in tests until migration ships.',
  },
  'history-unblocks': {},
};

// Run a scenario file's test suite once for schema version 1 and once for version 2,
// skipping only tests explicitly listed in V1_ONLY_TESTS for version 2.
export function forEachSchemaVersion(fileKey, register) {
  const v1Only = V1_ONLY_TESTS[fileKey] ?? {};
  for (const version of [1, 2]) {
    const versionedTest = (name, options, fn) => {
      if (version === 2 && Object.hasOwn(v1Only, name)) return;
      const label = version === 2 ? `[v2] ${name}` : name;
      if (typeof options === 'function') return nodeTest(label, options);
      return nodeTest(label, options, fn);
    };
    register({ version, test: versionedTest });
  }
}

function makeSoundRows(job, entries, now = NOW) {
  return (entries ?? []).map((e, i) => {
    const base = {
      jobId: job.jobId,
      position: i + 1,
      date: e.date ?? '',
      outcome: e.outcome ?? '',
      confidence: e.confidence ?? '',
      source: e.source ?? '',
      postingMatch: postingMatchFor(job, e),
      role: e.role ?? job.title ?? '',
      recordedAt: now,
      replaces: [],
      answerTo: '',
    };
    return { ...base, eventId: eventIdFor(base) };
  });
}

// Adapts v1-style record mutations made by a scenario's `change(all)` callback
// into valid version 2 records (ApplicationHistory rows, historyRows, readable columns).
export function adaptV2Records(all, now = NOW) {
  const jobIds = new Set((all.Jobs ?? []).map((j) => j.jobId));
  all.ApplicationHistory = (all.ApplicationHistory ?? []).filter((r) => jobIds.has(r.jobId));
  const byJob = new Map();
  for (const r of all.ApplicationHistory) {
    let list = byJob.get(r.jobId);
    if (!list) byJob.set(r.jobId, (list = []));
    list.push(r);
  }

  for (const job of (all.Jobs ?? [])) {
    const existingRows = byJob.get(job.jobId) ?? [];
    const oldText = typeof job.oldHistory === 'string' ? job.oldHistory : '';
    const hasMutatedHistory = Array.isArray(job.history) && job.history.length > 0;
    if (job.historyRows === undefined || (hasMutatedHistory && existingRows.length === 0)) {
      const rows = makeSoundRows(job, job.history, now);
      for (const r of rows) {
        all.ApplicationHistory.push(r);
        existingRows.push(r);
      }
      byJob.set(job.jobId, existingRows);
      job.historyRows = formatHistoryRows(oldText, existingRows);
      job.oldHistory = oldText;
      job.history = [];
    }
  }

  // Recompute readable columns for any job whose texts were not explicitly set or after mutation.
  const simJobs = (all.Jobs ?? []).map((j) => ({
    ...j,
    history: [],
    _oldHistory: typeof j.oldHistory === 'string' ? j.oldHistory : '',
    _hasOldHistory: true,
  }));
  const loaded = loadApplicationHistory(simJobs, all.ApplicationHistory);
  const simStore = {
    profile: { schemaVersion: 2 },
    jobs: simJobs,
    applications: all.Applications ?? [],
    replies: all.Replies ?? [],
    applicationHistory: loaded.rows,
    historyIntegrity: loaded.integrity,
  };
  const texts = readableTextsForStore(simStore);
  for (const job of (all.Jobs ?? [])) {
    const t = texts.get(job.jobId);
    if (!t) continue;
    job.applicationStatus = t.applicationStatus;
    job.employerHistory = t.employerHistory;
  }
  return all;
}

// Strict version 2 guard on `services.sheet.appendRecords`: fails immediately if Tapjob
// leaves out `historyRows`, `applicationStatus`, or `employerHistory` on any appended Job row.
export function wrapV2Sheet(services, version) {
  if (version !== 2) return services;
  const origAppend = services.sheet.appendRecords.bind(services.sheet);
  services.sheet.appendRecords = async (tab, added) => {
    if (tab === 'Jobs') {
      for (const rec of added) {
        if (typeof rec?.historyRows !== 'string' || !rec.historyRows.trim()) {
          throw new Error(`v2 Jobs append for ${rec?.jobId ?? 'unknown'} left out historyRows`);
        }
        if (typeof rec?.applicationStatus !== 'string' || !rec.applicationStatus.trim()) {
          throw new Error(`v2 Jobs append for ${rec?.jobId ?? 'unknown'} left out applicationStatus`);
        }
        if (typeof rec?.employerHistory !== 'string' || !rec.employerHistory.trim()) {
          throw new Error(`v2 Jobs append for ${rec?.jobId ?? 'unknown'} left out employerHistory`);
        }
      }
    }
    return origAppend(tab, added);
  };
  return services;
}

// Explicit fixture helper for mid-test synthetic Jobs setup (not Tapjob output):
// on version 1 appends as-is; on version 2 populates historyRows, ApplicationHistory,
// and readable columns before appending through the sheet.
export async function appendFixtureJobs(world, added) {
  if (world.version !== 2) {
    await world.services.sheet.appendRecords('Jobs', added);
    return;
  }
  const now = world.now ? world.now() : NOW;
  const extraHist = [];
  const prepared = added.map((rec) => {
    const rows = makeSoundRows(rec, rec.history, now);
    extraHist.push(...rows);
    return {
      ...rec,
      historyRows: rec.historyRows ?? formatHistoryRows('', rows),
      oldHistory: typeof rec.oldHistory === 'string' ? rec.oldHistory : '',
      applicationStatus: rec.applicationStatus ?? 'No application recorded',
      employerHistory: rec.employerHistory ?? 'None recorded under this employer name',
    };
  });
  await world.services.sheet.appendRecords('Jobs', prepared);
  if (extraHist.length) await world.services.sheet.appendRecords(APPLICATION_HISTORY_TAB, extraHist);
}

// Helper for dual-version scenario tests that write `Jobs.history` directly via a sheet helper:
// on version 2, writes sound ApplicationHistory rows and updates Jobs.historyRows instead of
// mutating the frozen old `history` cell.
export async function applyV2HistoryCell(world, job, historyJson) {
  const entries = typeof historyJson === 'string' ? JSON.parse(historyJson) : historyJson;
  const rows = makeSoundRows(job, entries, world.now());
  const oldText = typeof job._oldHistory === 'string' ? job._oldHistory : '';
  const list = formatHistoryRows(oldText, rows);
  const { tabs } = await world.services.sheet.readRows('Jobs', 1, 1).then((p) => ({ tabs: { Jobs: p.values[0] } }));
  const header = tabs.Jobs;
  await world.services.sheet.updateCells([{ tab: 'Jobs', row: job._row, column: header.indexOf('historyRows'), header: 'historyRows', value: list }]);
  if (rows.length) await world.services.sheet.appendRecords(APPLICATION_HISTORY_TAB, rows);
}

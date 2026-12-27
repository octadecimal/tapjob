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
    'a seeded search keeps the right jobs, ticks the right ones and contacts nobody':
      'Asserts writes touch only Jobs and Profile tabs (v1); v2 also writes seeded history entries to ApplicationHistory.',
    'the command reads standard input, writes no record files and runs when installed beside shared':
      'Spawns the find.mjs CLI subprocess directly, where schema version 2 is intentionally refused outside opt-in tests until migration ships.',
    'check historyEmployers keeps closed open-list jobs and one entry per employer key and URL':
      'Sends new history entries and a resolution for the same job in one plan() call, which v2 intentionally refuses (an answer must match a question mark shown after the entry is on record).',
    'recent ambiguous history is shown as waiting on the person and asked about':
      'Asserts exact deepStrictEqual on the v1 ask shape { jobId, employer, role }; v2 adds date and mark (verified in v2 history tests).',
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

// Wraps a v2 services.sheet.appendRecords so mid-test v1-style `appendRecords('Jobs', [jobRecord(...)])`
// calls automatically populate historyRows, ApplicationHistory, and readable columns.
export function wrapV2Sheet(services, version, now = NOW) {
  if (version !== 2) return services;
  const origAppend = services.sheet.appendRecords.bind(services.sheet);
  services.sheet.appendRecords = async (tab, added) => {
    if (tab !== 'Jobs') return origAppend(tab, added);
    const extraHist = [];
    const prepared = added.map((rec) => {
      if (rec.historyRows !== undefined) return rec;
      const rows = makeSoundRows(rec, rec.history, now);
      extraHist.push(...rows);
      return {
        ...rec,
        historyRows: formatHistoryRows('', rows),
        oldHistory: '',
        applicationStatus: rec.applicationStatus ?? 'No application recorded',
        employerHistory: rec.employerHistory ?? 'None recorded under this employer name',
      };
    });
    await origAppend(tab, prepared);
    if (extraHist.length) await origAppend(APPLICATION_HISTORY_TAB, extraHist);
  };
  return services;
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

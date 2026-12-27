// Loads a snapshot of the Sheet and checks that its records fit together.
// Snapshot: { tabs: { <Tab>: { pages } } }, as assemblePages takes them.
import { APPLICATION_HISTORY_TAB, SCHEMA_VERSION, tabNamesForVersion, TapjobError } from './schema.mjs';
import { parseTable, assemblePages } from './table.mjs';
import { parseProfile } from './profile.mjs';
import { loadApplicationHistory } from './history-events.mjs';

export const retryOf = (application) => application.evidence.find((e) => e.kind === 'retryOf')?.applicationId ?? null;

const dangling = (what) => {
  throw new TapjobError('REFERENCE', `A record points to ${what} that is not in the Sheet.`);
};

const readTab = (snapshot, tab, version) => parseTable(tab, assemblePages(tab, snapshot?.tabs?.[tab]?.pages), { version }).records;

export function loadStore(snapshot, { tabs, versions = [SCHEMA_VERSION] } = {}) {
  const profileRows = readTab(snapshot, 'Profile', SCHEMA_VERSION);
  const profile = parseProfile(profileRows, { versions });
  const version = profile.schemaVersion ?? SCHEMA_VERSION;
  const requested = tabs ? [...tabs] : tabNamesForVersion(version);
  if (version === 2 && requested.includes('Jobs') && !requested.includes(APPLICATION_HISTORY_TAB)) {
    requested.push(APPLICATION_HISTORY_TAB);
  }
  const read = { Profile: profileRows };
  for (const tab of requested) {
    if (tab === 'Profile') continue;
    read[tab] = readTab(snapshot, tab, version);
  }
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

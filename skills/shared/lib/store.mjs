// Loads a snapshot of the Sheet and checks that its records fit together.
// Snapshot: { tabs: { <Tab>: { values, complete: true } | { pages } } }
import { TAB_NAMES, TapjobError } from './schema.mjs';
import { parseTable, assemblePages } from './table.mjs';
import { parseProfile } from './profile.mjs';

export const RESOLVED_NEGATIVE = ['aborted', 'rejected', 'failed'];
export const retryOf = (application) => application.evidence.find((e) => e.kind === 'retryOf')?.applicationId ?? null;

const dangling = (what) => {
  throw new TapjobError('REFERENCE', `A record points to ${what} that is not in the Sheet.`);
};

function readTab(snapshot, tab) {
  const entry = snapshot?.tabs?.[tab];
  if (entry?.pages) return parseTable(tab, assemblePages(tab, entry.pages)).records;
  if (!entry || entry.complete !== true) throw new TapjobError('INCOMPLETE_READ', `The ${tab} tab was not read to the end.`);
  return parseTable(tab, entry.values).records;
}

export function loadStore(snapshot, { tabs = TAB_NAMES } = {}) {
  const read = Object.fromEntries(tabs.map((tab) => [tab, readTab(snapshot, tab)]));
  const store = {
    profileRows: read.Profile, profile: parseProfile(read.Profile),
    answers: read.Answers ?? [], jobs: read.Jobs ?? [], applications: read.Applications ?? [],
    replies: read.Replies ?? [], outreach: read.Outreach ?? [], certifications: read.Certifications ?? [],
  };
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
      if (!RESOLVED_NEGATIVE.includes(previous.state)) {
        throw new TapjobError('CONFLICT', 'A retry follows an attempt that was never resolved as not sent.');
      }
    }
  }
  for (const reply of store.replies) if (reply.applicationId && !applications.has(reply.applicationId)) dangling('an application');
  return store;
}

// Shared synthetic records. Every person, employer and address here is invented.
import { createHash } from 'node:crypto';
import { TABS, TAB_NAMES } from '../lib/schema.mjs';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const digest = (text) => createHash('sha256').update(text).digest('hex');

export const ids = {
  make: uuid,
  profile: uuid(1), sheet: 'sheet-synthetic-1', device: uuid(2), otherDevice: uuid(3),
  run: uuid(4), otherRun: uuid(5), batch: uuid(6), list: uuid(7),
  answerStart: uuid(20), answerLink: uuid(21),
  job: Object.fromEntries('ABCDEFGH'.split('').map((l, i) => [l, uuid(100 + i)])),
  app: Object.fromEntries('ABCDEFGH'.split('').map((l, i) => [l, uuid(200 + i)])),
};
export const resumeDigest = digest('synthetic resume bytes');
export const NOW = '2026-12-23T22:30:00Z';
const then = '2026-12-22T17:00:00Z';

export function sheetValues(tab, records) {
  const headers = Object.keys(TABS[tab].columns);
  return [headers, ...records.map((record) => headers.map((h) => {
    const value = record[h];
    if (value === null || value === undefined) return '';
    return typeof value === 'object' ? JSON.stringify(value) : value;
  }))];
}

const profileRow = (key, value) => ({ key, value: typeof value === 'object' ? JSON.stringify(value) : String(value), scope: '', source: 'synthetic', updatedAt: then });
const permission = { enabled: true, scope: { jurisdictions: 'any', recipients: 'any' }, date: '2026-12-22' };

export function profileRecords() {
  return Object.entries({
    schemaVersion: 1, profileId: ids.profile, mailbox: 'person@example.test',
    resumeName: 'resume.pdf', resumeDigest, timeZone: 'America/Los_Angeles', onePerEmployer: true,
    writerDevice: ids.device, writerEpoch: 1, setupComplete: true,
    facts: {}, search: { employerExceptions: [] }, links: {}, alerts: { linkedin: 'verified', indeed: 'skipped' },
    'permission/standardConsent': permission,
    'permission/emailVerification': permission,
    'permission/emailApplication': permission,
    'permission/coverLetter': permission,
    historyCoverage: { confirmed: true, confirmedNoPriorHistory: false, sources: ['synthetic table'], from: '2026-01-01', to: '2026-12-22', gaps: [] },
    [`batch/${ids.batch}`]: { listId: ids.list, mode: 'away', approvedAt: then, scope: {}, count: 7, ready: true },
  }).map(([key, value]) => profileRow(key, value));
}

export function jobRecord(letter, over = {}) {
  const index = 'ABCDEFGH'.indexOf(letter);
  return {
    jobId: ids.job[letter], employer: `Employer ${letter}`, employerKey: `employer-${letter.toLowerCase()}`,
    title: 'Example Role', location: 'Remote', postingId: `P-${letter}`,
    url: `https://jobs.example.test/${letter}`, aliases: [], source: 'synthetic', checkedAt: then,
    verification: 'verified', payMin: null, payMax: null, currency: '', period: '', basis: '',
    fit: 'strong', reason: 'synthetic', history: [], listId: ids.list, number: index + 1,
    selected: true, dismissed: false, ...over,
  };
}

export function applicationRecord(letter, state, over = {}) {
  const approval = { at: then, kind: 'approved', detail: 'synthetic batch approval', title: 'Example Role', url: `https://jobs.example.test/${letter}` };
  const attempted = ['submitting', 'uncertain', 'emailed', 'delivered', 'submitted', 'confirmed'].includes(state);
  return {
    applicationId: ids.app[letter], jobId: ids.job[letter], batchId: ids.batch,
    runId: attempted ? ids.run : null, attemptId: attempted ? uuid(300 + 'ABCDEFGH'.indexOf(letter)) : null,
    channel: 'web', destination: `https://jobs.example.test/${letter}`, state, blockers: [], answerIds: [],
    nextAction: '', referencesUsed: [], proofDevice: attempted ? ids.device : null,
    proofPath: attempted ? `proof/${ids.app[letter]}/` : '', letterPath: '',
    attemptedAt: attempted ? then : null, mailDay: null, replyState: '', updatedAt: then, ...over,
    evidence: [approval, ...(over.evidence ?? [])],
  };
}

export function records() {
  return {
    Profile: profileRecords(),
    Answers: [
      { answerId: ids.answerStart, question: 'When can you start?', choices: [], scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value: '', source: '', ownWording: false, answeredAt: null },
      { answerId: ids.answerLink, question: 'Portfolio link', choices: [], scope: { field: 'portfolioLink', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value: 'https://portfolio.example.test', source: 'synthetic', ownWording: false, answeredAt: then },
    ],
    Jobs: ['A', 'B', 'C', 'D', 'E', 'F', 'H'].map((l) => jobRecord(l)).concat(jobRecord('G', { selected: false, dismissed: true })),
    Applications: [
      applicationRecord('A', 'confirmed', { evidence: [{ at: then, kind: 'receipt', detail: 'synthetic receipt' }] }),
      applicationRecord('B', 'emailed', { channel: 'email', destination: 'hiring@employer-b.example.test', mailDay: '2026-12-22', evidence: [{ at: then, kind: 'sentMessage', detail: 'synthetic' }] }),
      applicationRecord('C', 'parked', { blockers: ['question'], answerIds: [ids.answerStart], nextAction: 'Answer the start date' }),
      applicationRecord('D', 'parked', { blockers: ['signIn'], nextAction: 'Open the employer portal' }),
      applicationRecord('E', 'uncertain'),
      applicationRecord('F', 'queued'),
      applicationRecord('H', 'prepared', { answerIds: [ids.answerLink] }),
    ],
    Replies: [], Outreach: [], Certifications: [],
  };
}

// A tab of `size` grid rows, read whole in one call.
export const wholeTab = (values, size = 1000) => ({ pages: [{ startRow: 1, count: size, values, more: false, grid: { before: size, after: size } }] });

// A Sheet snapshot as status and the helpers read it.
export function snapshot(change) {
  const all = records();
  change?.(all);
  return { tabs: Object.fromEntries(TAB_NAMES.map((tab) => [tab, wholeTab(sheetValues(tab, all[tab]))])) };
}

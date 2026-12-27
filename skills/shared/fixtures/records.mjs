// Shared synthetic records. Every person, employer and address here is invented.
import { createHash } from 'node:crypto';
import { SCHEMA_VERSION, TABS, TAB_NAMES, tabNamesForVersion, tabsForVersion } from '../lib/schema.mjs';
import { eventIdFor, formatHistoryRows, oldHistoryDigest, postingMatchFor } from '../lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../lib/readable-status.mjs';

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

export function sheetValues(tab, records, { version = SCHEMA_VERSION, includeOldHistory = true } = {}) {
  const spec = tabsForVersion(version)[tab];
  const headers = version === 2 && tab === 'Jobs' && includeOldHistory
    ? [...Object.keys(TABS.Jobs.columns), 'applicationStatus', 'employerHistory', 'historyRows']
    : Object.keys(spec.columns);
  return [headers, ...records.map((record) => headers.map((h) => {
    if (version === 2 && tab === 'Jobs' && h === 'history') {
      return typeof record.oldHistory === 'string' ? record.oldHistory : '';
    }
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
export const wholeTab = (values, size = Math.max(1000, values.length)) => ({ pages: [{ startRow: 1, count: size, values, more: false, grid: { before: size, after: size } }] });

// A Sheet snapshot as status and the helpers read it.
export function snapshot(change) {
  const all = records();
  change?.(all);
  return { tabs: Object.fromEntries(TAB_NAMES.map((tab) => [tab, wholeTab(sheetValues(tab, all[tab]))])) };
}

// Invented version 2 records, matching `records()` with ApplicationHistory and v2 Jobs columns.
const DEFAULT_V2_STATUS = {
  [ids.job.A]: APPLICATION_STATUS.APPLIED,
  [ids.job.B]: APPLICATION_STATUS.APPLIED,
  [ids.job.E]: APPLICATION_STATUS.NOT_CONFIRMED,
};

export function recordsV2({ includeOldHistory = true } = {}) {
  const base = records();
  const profile = base.Profile.map((row) => (row.key === 'schemaVersion' ? { ...row, value: '2' } : row));
  const jobs = base.Jobs.map(({ history, ...job }) => ({
    ...job,
    ...(includeOldHistory && { oldHistory: '' }),
    applicationStatus: DEFAULT_V2_STATUS[job.jobId] ?? APPLICATION_STATUS.NONE,
    employerHistory: NO_EMPLOYER_HISTORY,
    historyRows: oldHistoryDigest(''),
  }));
  return { ...base, Profile: profile, Jobs: jobs, ApplicationHistory: [] };
}

export function snapshotV2(change, { includeOldHistory = true } = {}) {
  const all = recordsV2({ includeOldHistory });
  change?.(all);
  return {
    tabs: Object.fromEntries(
      tabNamesForVersion(2).map((tab) => [tab, wholeTab(sheetValues(tab, all[tab] ?? [], { version: 2, includeOldHistory }))]),
    ),
  };
}

// Paired invented v1 and v2 snapshots carrying the exact same rich history:
// all three postingMatch values (exact, employerOnly, unclear), a chain of three,
// same-day application + ending (both confirmed and uncertain), blank and unexpected
// confidence, and multi-job employer interactions.
export function pairedHistorySnapshots({ includeOldHistory = true } = {}) {
  const event = (job, fields) => {
    const base = {
      jobId: job.jobId,
      position: fields.position,
      date: fields.date ?? '',
      outcome: fields.outcome ?? '',
      confidence: fields.confidence ?? '',
      source: fields.source ?? 'mail',
      postingMatch: fields.postingMatch ?? postingMatchFor(job, fields),
      role: fields.role ?? '',
      recordedAt: fields.recordedAt ?? then,
      replaces: fields.replaces ?? [],
      answerTo: fields.answerTo ?? '',
    };
    return { ...base, eventId: eventIdFor(base) };
  };

  const extraJobs = [
    // Chain of 3: uncertain -> applied -> rejected (was === 'uncertain'), exact postingMatch
    jobRecord('A', {
      jobId: ids.make(801), employer: 'Cedar Works', employerKey: 'cedar-works', title: 'Staff Analyst',
      postingId: 'CW-1', url: 'https://cedar.example.test/1', selected: false, listId: null, number: null,
    }),
    // Sibling at Cedar Works (tests employerReservation after chain of 3 ends)
    jobRecord('A', {
      jobId: ids.make(802), employer: 'Cedar Works', employerKey: 'cedar-works', title: 'Lead Analyst',
      postingId: 'CW-2', url: 'https://cedar.example.test/2', selected: true, listId: ids.list, number: 9,
    }),
    // Same-day applied + rejected -> released; plus sibling at same employer
    jobRecord('A', {
      jobId: ids.make(803), employer: 'Birch Labs', employerKey: 'birch-labs', title: 'Data Analyst',
      postingId: 'BL-1', url: 'https://birch.example.test/1', selected: false, listId: null, number: null,
    }),
    jobRecord('A', {
      jobId: ids.make(804), employer: 'Birch Labs', employerKey: 'birch-labs', title: 'Ops Analyst',
      postingId: 'BL-2', url: 'https://birch.example.test/2', selected: true, listId: ids.list, number: 10,
    }),
    // Same-day uncertain + rejected -> NOT released (uncertain needs strictly later ending)
    jobRecord('A', {
      jobId: ids.make(805), employer: 'Alder Systems', employerKey: 'alder-systems', title: 'QA Analyst',
      postingId: 'AS-1', url: 'https://alder.example.test/1', selected: false, listId: null, number: null,
    }),
    jobRecord('A', {
      jobId: ids.make(806), employer: 'Alder Systems', employerKey: 'alder-systems', title: 'QA Lead',
      postingId: 'AS-2', url: 'https://alder.example.test/2', selected: true, listId: ids.list, number: 11,
    }),
    // Employer-only placeholder job (no postingId, url, or aliases) with confirmed entry -> postingMatch: 'employerOnly'
    jobRecord('A', {
      jobId: ids.make(807), employer: 'Maple Co', employerKey: 'maple-co', title: '',
      postingId: '', url: '', aliases: [], selected: false, listId: null, number: null,
    }),
    jobRecord('A', {
      jobId: ids.make(808), employer: 'Maple Co', employerKey: 'maple-co', title: 'Product Analyst',
      postingId: 'MC-2', url: 'https://maple.example.test/2', selected: true, listId: ids.list, number: 12,
    }),
    // Blank and unexpected confidence values -> postingMatch: 'unclear', counts as in v1
    jobRecord('A', {
      jobId: ids.make(809), employer: 'Spruce Data', employerKey: 'spruce-data', title: 'BI Analyst',
      postingId: 'SD-1', url: 'https://spruce.example.test/1', selected: false, listId: null, number: null,
    }),
    jobRecord('A', {
      jobId: ids.make(810), employer: 'Spruce Data', employerKey: 'spruce-data', title: 'BI Lead',
      postingId: 'SD-2', url: 'https://spruce.example.test/2', selected: true, listId: ids.list, number: 13,
    }),
  ];

  // Build v1 histories
  const v1HistoryByJob = new Map([
    [ids.make(801), [
      { source: 'mail', date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', was: 'uncertain' },
    ]],
    [ids.make(803), [
      { source: 'mail', date: '2026-12-05', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' },
    ]],
    [ids.make(805), [
      { source: 'mail', date: '2026-12-05', outcome: 'uncertain', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' },
    ]],
    [ids.make(807), [
      { source: 'inventory', date: '2026-12-10', outcome: 'applied', confidence: 'confirmed' },
    ]],
    [ids.make(809), [
      { source: 'import', date: '2026-12-01', outcome: 'applied', confidence: '' },
      { source: 'import', date: '2026-12-04', outcome: 'withdrawn', confidence: 'imported' },
      { source: 'mail', date: '2026-12-06', outcome: 'applied', confidence: 'ambiguous' },
    ]],
  ]);

  const v1 = snapshot((all) => {
    for (const j of extraJobs) {
      all.Jobs.push({ ...j, history: v1HistoryByJob.get(j.jobId) ?? [] });
    }
  });

  const v2 = snapshotV2((all) => {
    const byId = new Map();
    for (const j of extraJobs) {
      const copy = { ...j, applicationStatus: '', employerHistory: '', historyRows: oldHistoryDigest('') };
      if (includeOldHistory) copy.oldHistory = '';
      all.Jobs.push(copy);
      byId.set(copy.jobId, copy);
    }

    const addJobEvents = (jobId, list) => {
      const job = byId.get(jobId);
      const oldJson = includeOldHistory ? JSON.stringify(v1HistoryByJob.get(jobId) ?? []) : '';
      if (includeOldHistory) job.oldHistory = oldJson;
      job.historyRows = formatHistoryRows(oldJson, list);
      all.ApplicationHistory.push(...list);
    };

    // 801: chain of 3 (uncertain -> applied -> rejected)
    const j801 = byId.get(ids.make(801));
    const c1 = event(j801, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const c2 = event(j801, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [c1.eventId] });
    const c3 = event(j801, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [c2.eventId] });
    addJobEvents(ids.make(801), [c1, c2, c3]);

    // 803: same-day applied + rejected (exact)
    const j803 = byId.get(ids.make(803));
    addJobEvents(ids.make(803), [
      event(j803, { position: 1, date: '2026-12-05', outcome: 'applied', confidence: 'confirmed', source: 'mail' }),
      event(j803, { position: 2, date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', source: 'mail' }),
    ]);

    // 805: same-day uncertain + rejected
    const j805 = byId.get(ids.make(805));
    addJobEvents(ids.make(805), [
      event(j805, { position: 1, date: '2026-12-05', outcome: 'uncertain', confidence: 'confirmed', source: 'mail' }),
      event(j805, { position: 2, date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', source: 'mail' }),
    ]);

    // 807: employer-only confirmed entry -> postingMatch: 'employerOnly'
    const j807 = byId.get(ids.make(807));
    addJobEvents(ids.make(807), [
      event(j807, { position: 1, date: '2026-12-10', outcome: 'applied', confidence: 'confirmed', source: 'inventory' }),
    ]);

    // 809: blank confidence, unexpected confidence, ambiguous confidence (all postingMatch: 'unclear')
    const j809 = byId.get(ids.make(809));
    addJobEvents(ids.make(809), [
      event(j809, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: '', source: 'import' }),
      event(j809, { position: 2, date: '2026-12-04', outcome: 'withdrawn', confidence: 'imported', source: 'import' }),
      event(j809, { position: 3, date: '2026-12-06', outcome: 'applied', confidence: 'ambiguous', source: 'mail' }),
    ]);
  }, { includeOldHistory });

  return { v1, v2 };
}

// Tests for version 2 readable columns (applicationStatus, employerHistory),
// write ordering (before/after), v2 history questions, and Claude hook `before` support.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadStore } from '../skills/shared/lib/store.mjs';
import {
  APPLICATION_STATUS,
  NO_EMPLOYER_HISTORY,
  applicationStatusFor,
  employerHistoryFor,
  planReadableUpdates,
  textSaysLessThanRecords,
} from '../skills/shared/lib/readable-status.mjs';
import {
  buildHistoryMark,
  describeHistoryQuestion,
  eventIdFor,
  formatHistoryRows,
  oldHistoryDigest,
  postingMatchFor,
} from '../skills/shared/lib/history-events.mjs';
import { barred, jobState } from '../skills/shared/lib/job-state.mjs';
import { requestsFor } from '../skills/shared/lib/claude-saves.mjs';
import { ids, NOW, snapshotV2, applicationRecord } from '../skills/shared/fixtures/records.mjs';

const V2 = { versions: [1, 2] };

function makeEvent(job, fields) {
  const base = {
    jobId: job.jobId,
    position: 1,
    date: '2026-12-01',
    outcome: 'applied',
    confidence: 'confirmed',
    source: 'mail',
    postingMatch: postingMatchFor(job, fields),
    role: '',
    recordedAt: NOW,
    replaces: [],
    answerTo: '',
    ...fields,
  };
  return { ...base, eventId: eventIdFor(base) };
}

test('applicationStatus covers all five states, mixed attempts, doubtful+ended, uncertain+closed, and same posting twice', () => {
  const snap = snapshotV2((all) => {
    all.Applications = [];
    all.Replies = [];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      // 1. Clean job: no application recorded
      { ...base, jobId: ids.make(701), employer: 'Alpha', employerKey: 'alpha', postingId: 'A1', url: 'https://alpha.example.test/1' },
      // 2. Ended application beside a doubtful one -> needs review
      { ...base, jobId: ids.make(702), employer: 'Beta', employerKey: 'beta', postingId: 'B1', url: 'https://beta.example.test/1' },
      // 3. Uncertain entry ended by later closing -> Earlier application ended
      { ...base, jobId: ids.make(703), employer: 'Gamma', employerKey: 'gamma', postingId: 'G1', url: 'https://gamma.example.test/1' },
      // 4. Certain open application beside a doubtful one -> Applied
      { ...base, jobId: ids.make(704), employer: 'Delta', employerKey: 'delta', postingId: 'D1', url: 'https://delta.example.test/1' },
      // 5. Same posting listed twice (705 has confirmed attempt, 706 has nothing) -> both Applied
      { ...base, jobId: ids.make(705), employer: 'Epsilon', employerKey: 'epsilon', postingId: 'E1', url: 'https://eps.example.test/1' },
      { ...base, jobId: ids.make(706), employer: 'Epsilon', employerKey: 'epsilon', postingId: 'E1', url: 'https://eps.example.test/1' },
      // 6. Mixed attempts (confirmed + uncertain) -> May have applied, not confirmed
      { ...base, jobId: ids.make(707), employer: 'Zeta', employerKey: 'zeta', postingId: 'Z1', url: 'https://zeta.example.test/1' },
      // 7. Confirmed Tapjob attempt that ended via matched rejection reply -> Earlier application ended
      { ...base, jobId: ids.make(708), employer: 'Eta', employerKey: 'eta', postingId: 'H1', url: 'https://eta.example.test/1' },
      // 8. Site warning (`history` blocker on parked app) -> May have applied, needs review
      { ...base, jobId: ids.make(709), employer: 'Theta', employerKey: 'theta', postingId: 'T1', url: 'https://theta.example.test/1' },
      // 9. Not-whole job (blank historyRows) -> May have applied, needs review
      { ...base, jobId: ids.make(710), employer: 'Iota', employerKey: 'iota', postingId: 'I1', url: 'https://iota.example.test/1', historyRows: '' },
    ];
    const j702 = all.Jobs.find((j) => j.jobId === ids.make(702));
    const e702 = [
      makeEvent(j702, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }),
      makeEvent(j702, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' }),
      makeEvent(j702, { position: 3, date: '2026-12-03', outcome: 'uncertain', confidence: 'ambiguous' }),
    ];
    j702.historyRows = formatHistoryRows('', e702);
    all.ApplicationHistory.push(...e702);

    const j703 = all.Jobs.find((j) => j.jobId === ids.make(703));
    const e703 = [
      makeEvent(j703, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'confirmed' }),
      makeEvent(j703, { position: 2, date: '2026-12-02', outcome: 'closed', confidence: 'confirmed' }),
    ];
    j703.historyRows = formatHistoryRows('', e703);
    all.ApplicationHistory.push(...e703);

    const j704 = all.Jobs.find((j) => j.jobId === ids.make(704));
    const e704 = [
      makeEvent(j704, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }),
      makeEvent(j704, { position: 2, date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous' }),
    ];
    j704.historyRows = formatHistoryRows('', e704);
    all.ApplicationHistory.push(...e704);

    all.Applications.push(
      applicationRecord('A', 'confirmed', { applicationId: ids.make(750), jobId: ids.make(705) }),
      applicationRecord('A', 'confirmed', { applicationId: ids.make(751), jobId: ids.make(707), attemptId: ids.make(761) }),
      applicationRecord('A', 'uncertain', { applicationId: ids.make(752), jobId: ids.make(707), attemptId: ids.make(762) }),
      applicationRecord('A', 'confirmed', { applicationId: ids.make(753), jobId: ids.make(708), attemptId: ids.make(763) }),
      applicationRecord('A', 'parked', { applicationId: ids.make(754), jobId: ids.make(709), blockers: ['history'], nextAction: 'Site warned' }),
    );
    all.Replies.push({
      replyId: ids.make(770), applicationId: ids.make(753), messageId: 'msg-rej-708',
      kind: 'rejection', receivedAt: NOW, match: 'matched', evidence: [],
    });
  });

  const store = loadStore(snap, V2);
  const statusOf = (n) => applicationStatusFor(store, store.jobs.find((j) => j.jobId === ids.make(n)));
  assert.equal(statusOf(701), APPLICATION_STATUS.NONE);
  assert.equal(statusOf(702), APPLICATION_STATUS.NEEDS_REVIEW);
  assert.equal(statusOf(703), APPLICATION_STATUS.ENDED);
  assert.equal(statusOf(704), APPLICATION_STATUS.APPLIED);
  assert.equal(statusOf(705), APPLICATION_STATUS.APPLIED);
  assert.equal(statusOf(706), APPLICATION_STATUS.APPLIED);
  assert.equal(statusOf(707), APPLICATION_STATUS.NOT_CONFIRMED);
  assert.equal(statusOf(708), APPLICATION_STATUS.ENDED);
  assert.equal(statusOf(709), APPLICATION_STATUS.NEEDS_REVIEW);
  assert.equal(statusOf(710), APPLICATION_STATUS.NEEDS_REVIEW);
});

test('employerHistory counts other postings at the same employer once each in group order', () => {
  const snap = snapshotV2((all) => {
    all.Applications = [];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      // Target posting
      { ...base, jobId: ids.make(720), employer: 'Acme', employerKey: 'acme', postingId: 'P0', url: 'https://acme.example.test/0' },
      // Same posting as target (excluded from employerHistory)
      { ...base, jobId: ids.make(721), employer: 'Acme', employerKey: 'acme', postingId: 'P0', url: 'https://acme.example.test/0' },
      // Other posting 1 listed TWICE (must count ONCE as Open)
      { ...base, jobId: ids.make(722), employer: 'Acme', employerKey: 'acme', postingId: 'P1', url: 'https://acme.example.test/1' },
      { ...base, jobId: ids.make(723), employer: 'Acme', employerKey: 'acme', postingId: 'P1', url: 'https://acme.example.test/1' },
      // Other postings 2 and 3 ended -> Ended: 2
      { ...base, jobId: ids.make(724), employer: 'Acme', employerKey: 'acme', postingId: 'P2', url: 'https://acme.example.test/2' },
      { ...base, jobId: ids.make(725), employer: 'Acme', employerKey: 'acme', postingId: 'P3', url: 'https://acme.example.test/3' },
      // Other posting 4 clean (not counted)
      { ...base, jobId: ids.make(726), employer: 'Acme', employerKey: 'acme', postingId: 'P4', url: 'https://acme.example.test/4' },
      // Solo employer -> None recorded under this employer name
      { ...base, jobId: ids.make(727), employer: 'Solo', employerKey: 'solo', postingId: 'S1', url: 'https://solo.example.test/1' },
    ];
    for (const [idNum, evSpec] of [
      [722, [{ position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }]],
      [724, [{ position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' }]],
      [725, [{ position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }, { position: 2, date: '2026-12-03', outcome: 'withdrawn', confidence: 'confirmed' }]],
    ]) {
      const job = all.Jobs.find((j) => j.jobId === ids.make(idNum));
      const rows = evSpec.map((e) => makeEvent(job, e));
      job.historyRows = formatHistoryRows('', rows);
      all.ApplicationHistory.push(...rows);
    }
  });

  const store = loadStore(snap, V2);
  assert.equal(employerHistoryFor(store, store.jobs.find((j) => j.jobId === ids.make(720))), 'Open: 1. Ended: 2.');
  assert.equal(employerHistoryFor(store, store.jobs.find((j) => j.jobId === ids.make(727))), NO_EMPLOYER_HISTORY);
});

test('planReadableUpdates puts rising statuses and non-falling summaries in before, and falling ones in after', () => {
  const beforeSnap = snapshotV2((all) => {
    all.Applications = [];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY },
    ];
  });
  const afterUpSnap = snapshotV2((all) => {
    all.Applications = [applicationRecord('A', 'submitting', { applicationId: ids.make(780), jobId: ids.make(730) })];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY },
    ];
  });
  const sBefore = loadStore(beforeSnap, V2);
  const sUp = loadStore(afterUpSnap, V2);
  const rec = (tab, id, changes) => Object.entries(changes).map(([header, value]) => ({ tab, id, header, value }));
  const up = planReadableUpdates(sBefore, sUp, rec);
  assert.equal(up.before.length, 2, 'rising status and rising summary must go before');
  assert.equal(up.after.length, 0);

  // Now move from submitting -> submitted: status drops (Not confirmed -> Applied, goes in after),
  // while employerHistory moves Not confirmed: 1. -> Open: 1. (one falls, one rises -> covering text in before, final in after!)
  const sSubmittingNow = loadStore(snapshotV2((all) => {
    all.Applications = [applicationRecord('A', 'submitting', { applicationId: ids.make(780), jobId: ids.make(730) })];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Not confirmed: 1.' },
    ];
  }), V2);
  const sSubmitted = loadStore(snapshotV2((all) => {
    all.Applications = [applicationRecord('A', 'submitted', { applicationId: ids.make(780), jobId: ids.make(730) })];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Not confirmed: 1.' },
    ];
  }), V2);
  const down = planReadableUpdates(sSubmittingNow, sSubmitted, rec);
  assert.deepEqual(down.before, [{ tab: 'Jobs', id: ids.make(731), header: 'employerHistory', value: 'Not confirmed: 1. Open: 1.' }]);
  assert.equal(down.after.length, 2, 'falling status and final summary must go after');
  assert.equal(textSaysLessThanRecords(sSubmitted, sSubmitted.jobs[0]), false);

  // Pure fall: submitted -> rejected (Applied -> Ended, Open: 1. -> Ended: 1.) puts everything in after
  const sBeforeFall = loadStore(snapshotV2((all) => {
    all.Applications = [applicationRecord('A', 'submitted', { applicationId: ids.make(780), jobId: ids.make(730) })];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Open: 1.' },
    ];
  }), V2);
  const sAfterFall = loadStore(snapshotV2((all) => {
    all.Applications = [applicationRecord('A', 'submitted', { applicationId: ids.make(780), jobId: ids.make(730), replyState: 'rejected' })];
    const base = all.Jobs.find((j) => j.jobId === ids.job.F);
    all.Jobs = [
      { ...base, jobId: ids.make(730), employer: 'Acme', employerKey: 'acme', postingId: 'A1', url: 'https://acme.example.test/1', applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY },
      { ...base, jobId: ids.make(731), employer: 'Acme', employerKey: 'acme', postingId: 'A2', url: 'https://acme.example.test/2', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Open: 1.' },
    ];
  }), V2);
  const pureFall = planReadableUpdates(sBeforeFall, sAfterFall, rec);
  assert.equal(pureFall.before.length, 0);
  assert.equal(pureFall.after.length, 2);
});

test('v2 barred and jobState ask about not-whole jobs first even with a confirmed ending, and include employer, role, date and mark', () => {
  const snap = snapshotV2((all) => {
    all.Applications = [];
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const eEnd = makeEvent(j, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const eMissing = makeEvent(j, { position: 2, date: '2026-12-05', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    j.historyRows = formatHistoryRows('', [eEnd, eMissing]);
    all.ApplicationHistory.push(eEnd); // eMissing is lost -> not whole despite confirmed ending!
  });
  const store = loadStore(snap, V2);
  const jobF = store.jobs.find((j) => j.jobId === ids.job.F);
  const b = barred(store, jobF, NOW);
  assert.equal(b.kind, 'history', 'not-whole job with confirmed ending must ask instead of returning applied');
  assert.equal(b.ask.length, 1);
  assert.equal(b.ask[0].jobId, jobF.jobId);
  assert.equal(b.ask[0].employer, jobF.employer);
  assert.equal(b.ask[0].role, jobF.title);
  assert.equal(b.ask[0].date, '2026-12-01');
  assert.equal(b.ask[0].mark, buildHistoryMark(store, jobF, { now: NOW }));
  assert.equal(b.ask[0].repair, true);
  assert.match(b.ask[0].issue, /missing/i);
  assert.equal(b.ask[0].entries.length, 1);
  assert.match(b.why, new RegExp(jobF.employer));
  assert.match(b.why, new RegExp(jobF.title));
  assert.match(b.why, /2026-12-01/);

  const state = jobState(store, jobF, { now: NOW, here: () => true });
  assert.equal(state.label, 'Needs you', 'not-whole job with confirmed ending must not be skipped as done: applied');
  assert.ok(state.held?.ask?.some((a) => a.jobId === jobF.jobId && a.repair === true));

  const q = describeHistoryQuestion(store, jobF, { now: NOW });
  assert.equal(q.repair, true);
  assert.equal(q.mark, buildHistoryMark(store, jobF, { now: NOW }));
});

test('claude-saves requestsFor orders before cells ahead of appends and updates', () => {
  const tabs = [{ title: 'Jobs', sheetId: 1 }, { title: 'ApplicationHistory', sheetId: 2 }];
  const reqs = requestsFor({
    before: [{ tab: 'Jobs', row: 2, column: 24, value: 'abc' }],
    appends: [{ tab: 'ApplicationHistory', values: ['ev-1'] }],
    updates: [{ tab: 'Jobs', row: 2, column: 22, value: 'Earlier application ended' }],
  }, tabs);
  assert.equal(reqs.length, 3);
  assert.ok(reqs[0].updateCells && reqs[0].updateCells.start.columnIndex === 24);
  assert.ok(reqs[1].appendCells && reqs[1].appendCells.sheetId === 2);
  assert.ok(reqs[2].updateCells && reqs[2].updateCells.start.columnIndex === 22);
});

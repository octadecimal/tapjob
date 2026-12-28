// Fix round 2 TDD regression tests: reproduces all 8 product findings (1-8) plus
// test points 11 (batch.next refuses open warning without blocker) and 12
// (independent checker reports a text that stays too high after a complete save).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { createWorld, startRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, SCHEMA_VERSION, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { reconcileAppend } from '../skills/shared/lib/writes.mjs';
import { hasOpenSiteWarning, openExplicitWarnings } from '../skills/shared/lib/history.mjs';
import {
  buildHistoryMark,
  describeHistoryQuestion,
  eventIdFor,
  formatHistoryRows,
  oldHistoryDigest,
  openSiteWarnings,
  planHistoryChange,
  planOldCellCopy,
} from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { applicationRecord, ids, jobRecord, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const ME = 'person@example.test';
const EMPTY_LIST = oldHistoryDigest('');
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

function makeSoundRow(job, fields, now = NOW) {
  const base = {
    jobId: job.jobId,
    position: fields.position,
    date: fields.date ?? '',
    outcome: fields.outcome,
    confidence: fields.confidence,
    source: fields.source ?? 'mail',
    postingMatch: fields.postingMatch ?? (job.postingId || job.url ? (fields.confidence === 'confirmed' ? 'exact' : 'unclear') : 'employerOnly'),
    role: fields.role ?? job.title ?? '',
    recordedAt: now,
    replaces: fields.replaces ?? [],
    answerTo: fields.answerTo ?? '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

function makeFindEnv(t, { version = 2, change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix2-find-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(root, '.tapjob'), { recursive: true });
  const resumeFile = join(root, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');
  const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice' };
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = recordsV2();
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  change?.(all);
  const services = createPracticeServices(all, { version });
  const versions = [1, 2];
  let clock = Date.parse(NOW);
  let seq = 4000;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const read = async () => ({
    root, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
    tabs: (await readSnapshot(services)).tabs, now: new Date(clock += 1000).toISOString(),
  });
  const apply = async (writes) => {
    if (!writes) return;
    for (const u of writes.before ?? []) await services.sheet.updateCells([u]);
    for (const a of writes.appends ?? []) await services.sheet.appendRecords(a.tab, a.records);
    for (const u of writes.updates ?? []) await services.sheet.updateCells([u]);
  };
  const store = async () => loadStore(await readSnapshot(services), { versions });
  return { base, root, lockRoot, binding, services, versions, newId, read, apply, store, now: () => new Date(clock).toISOString() };
}

// Helper: apply a save (before, appends row-by-row, updates cell-by-cell) checking
// independentCheckReadableTexts after EVERY single part, then exact after complete save.
async function applyWithCuts(services, writes, label, { versions = [1, 2], tabsSpec = tabsForVersion(2) } = {}) {
  let step = 0;
  const check = async (tag) => {
    const s = loadStore(await readSnapshot(services), { versions });
    independentCheckReadableTexts(s, `${label} [cut ${step += 1}: ${tag}]`);
  };
  for (const u of writes.before ?? []) {
    await services.sheet.updateCells([u]);
    await check(`before ${u.tab}.${u.header}`);
  }
  for (const a of writes.appends ?? []) {
    const recs = a.records
      ?? (a.record ? [a.record] : parseTable(a.tab, [Object.keys(tabsSpec[a.tab].columns), a.values], { version: 2 }).records);
    for (const r of recs) {
      await services.sheet.appendRecords(a.tab, [r]);
      await check(`append ${a.tab}`);
    }
  }
  for (const u of writes.updates ?? []) {
    await services.sheet.updateCells([u]);
    await check(`update ${u.tab}.${u.header}`);
  }
  const finalStore = loadStore(await readSnapshot(services), { versions });
  independentCheckReadableTexts(finalStore, `${label} [final]`, { exact: true });
  return finalStore;
}

// ---- Finding 1: Covering text when two postings at one employer change in one save ----

test('F1a: mail check with bounce for emailed role and receipt for uncertain role covers Not confirmed: 2 at every cut', async () => {
  const j1 = ids.make(9101);
  const j2 = ids.make(9102);
  const j3 = ids.make(9103);
  const a1 = ids.make(9111);
  const a2 = ids.make(9112);
  const world = createWorld({
    version: 2,
    steps: track,
    change(all) {
      all.Jobs = [
        jobRecord('H', {
          jobId: j1, employer: 'Twin Co', employerKey: 'twin-co', title: 'Role One',
          postingId: 'TW-1', url: 'https://twin.example.test/1', historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: 'Not confirmed: 1.',
        }),
        jobRecord('H', {
          jobId: j2, employer: 'Twin Co', employerKey: 'twin-co', title: 'Role Two',
          postingId: 'TW-2', url: 'https://twin.example.test/2', historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, employerHistory: 'Open: 1.',
        }),
        jobRecord('H', {
          jobId: j3, employer: 'Twin Co', employerKey: 'twin-co', title: 'Role Three',
          postingId: 'TW-3', url: 'https://twin.example.test/3', historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Not confirmed: 1. Open: 1.',
        }),
      ];
      all.Applications = [
        applicationRecord('H', 'emailed', {
          applicationId: a1, attemptId: ids.make(9115), jobId: j1, channel: 'email', destination: 'jobs@twin.example.test',
          attemptedAt: '2026-12-23T22:00:00.000Z',
        }),
        applicationRecord('H', 'uncertain', {
          applicationId: a2, attemptId: ids.make(9116), jobId: j2, channel: 'web', destination: 'https://twin.example.test/2',
          attemptedAt: '2026-12-23T22:05:00.000Z',
        }),
      ];
      all.Replies = [];
      all.ApplicationHistory = [];
    },
  });
  try {
    await startRun(world, ids.run);
    const bounce = {
      messageId: 'msg-bounce-1', account: ME, from: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure) - Role One',
      text: 'Address not found: jobs@twin.example.test. Your message to Twin Co for Role One bounced.',
      receivedAt: '2026-12-23T22:35:00.000Z', kind: 'bounce',
    };
    const receipt = {
      messageId: 'msg-receipt-2', account: ME, from: 'no-reply@twin.example.test',
      subject: 'Application received: Role Two',
      text: 'Thank you for applying to Twin Co for Role Two.',
      receivedAt: '2026-12-23T22:36:00.000Z', kind: 'receipt',
    };
    const plan = await world.step('reconcile', {
      search: { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() },
      messages: [bounce, receipt],
    });
    assert.equal(plan.ok, true, plan.reason);
    const j3Before = (plan.before ?? []).find((u) => u.tab === 'Jobs' && u.header === 'employerHistory' && u.value === 'Not confirmed: 2.');
    assert.ok(j3Before, `expected Role Three covering text "Not confirmed: 2." in before, got: ${JSON.stringify(plan.before)}`);
    const finalStore = await applyWithCuts(world.services, plan, 'F1a bounce+receipt');
    assert.equal(finalStore.applications.find((a) => a.applicationId === a1).state, 'uncertain');
    assert.equal(finalStore.applications.find((a) => a.applicationId === a2).state, 'confirmed');
    assert.equal(finalStore.jobs.find((j) => j.jobId === j3).employerHistory, 'Not confirmed: 1. Open: 1.');
  } finally {
    world.cleanup();
  }
});

test('F1b: one search with rejection for one role and notApplied for site warning on another covers every cut', async (t) => {
  const j1 = ids.make(9121);
  const j2 = ids.make(9122);
  const j3 = ids.make(9123);
  const a2 = ids.make(9124);
  const appliedRow = makeSoundRow(
    { jobId: j1, postingId: 'SW-1', url: 'https://sw.example.test/1', title: 'Role One' },
    { position: 1, date: '2026-12-10', outcome: 'applied', confidence: 'confirmed', source: 'mail' },
  );
  const env = makeFindEnv(t, {
    change(all) {
      all.Jobs = [
        jobRecord('H', {
          jobId: j1, employer: 'Switch Co', employerKey: 'switch-co', title: 'Role One',
          postingId: 'SW-1', url: 'https://sw.example.test/1',
          historyRows: formatHistoryRows('', [appliedRow]),
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: 'Needs review: 1.',
        }),
        jobRecord('H', {
          jobId: j2, employer: 'Switch Co', employerKey: 'switch-co', title: 'Role Two',
          postingId: 'SW-2', url: 'https://sw.example.test/2',
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: 'Open: 1.',
        }),
        jobRecord('H', {
          jobId: j3, employer: 'Switch Co', employerKey: 'switch-co', title: 'Role Three',
          postingId: 'SW-3', url: 'https://sw.example.test/3',
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Needs review: 1. Open: 1.',
        }),
      ];
      all.Applications = [
        applicationRecord('H', 'parked', {
          applicationId: a2, jobId: j2, blockers: ['history'], nextAction: 'Site warning',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' }],
        }),
      ];
      all.ApplicationHistory = [appliedRow];
      all.Replies = [];
    },
  });

  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(locked.ok, true, locked.reason);
  await env.apply(locked.writes);
  const beforeStore = await env.store();
  const markJ2 = buildHistoryMark(beforeStore, beforeStore.jobs.find((j) => j.jobId === j2), { now: env.now() });

  const planned = find('plan', {
    ...(await env.read()),
    runId: locked.runId,
    width: 'mustHaves',
    sources: [],
    candidates: [],
    history: {
      entries: [{
        employer: 'Switch Co', role: 'Role One', postingId: 'SW-1', url: 'https://sw.example.test/1',
        evidence: 'rejection email', date: '2026-12-23', disposition: 'rejected', confidence: 'confirmed',
      }],
      resolutions: [{ jobId: j2, outcome: 'notApplied', mark: markJ2 }],
      mail: { checked: true, complete: true },
    },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);
  const j3Before = (planned.writes.before ?? []).find((u) => u.tab === 'Jobs' && u.id === j3 && u.header === 'employerHistory');
  assert.equal(j3Before?.value, 'Needs review: 2.');
  const finalStore = await applyWithCuts(env.services, planned.writes, 'F1b search rejection+notApplied');
  assert.equal(finalStore.jobs.find((j) => j.jobId === j3).employerHistory, 'Ended: 1.');
});

test('F1c: one batch answer about two jobs at one employer covers every cut', async () => {
  const j1 = ids.make(9131);
  const j2 = ids.make(9132);
  const j3 = ids.make(9133);
  const a1 = ids.make(9134);
  const a2 = ids.make(9135);
  const appliedRow = makeSoundRow(
    { jobId: j1, postingId: 'BA-1', url: 'https://ba.example.test/1', title: 'Role One' },
    { position: 1, date: '2026-12-10', outcome: 'applied', confidence: 'confirmed', source: 'mail' },
  );
  const world = createWorld({
    version: 2,
    start: '2026-12-24T13:59:00.000Z',
    steps: batch,
    change(all) {
      all.Jobs = [
        jobRecord('H', {
          jobId: j1, employer: 'Batch Twin', employerKey: 'batch-twin', title: 'Role One',
          postingId: 'BA-1', url: 'https://ba.example.test/1', selected: false,
          historyRows: formatHistoryRows('', [appliedRow]),
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: 'Needs review: 1.',
        }),
        jobRecord('H', {
          jobId: j2, employer: 'Batch Twin', employerKey: 'batch-twin', title: 'Role Two',
          postingId: 'BA-2', url: 'https://ba.example.test/2', selected: true,
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: 'Open: 1.',
        }),
        jobRecord('H', {
          jobId: j3, employer: 'Batch Twin', employerKey: 'batch-twin', title: 'Role Three',
          postingId: 'BA-3', url: 'https://ba.example.test/3', selected: false,
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Needs review: 1. Open: 1.',
        }),
      ];
      all.Applications = [
        applicationRecord('H', 'parked', {
          applicationId: a2, jobId: j2, blockers: ['history'], nextAction: 'Site warning',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' }],
        }),
      ];
      all.ApplicationHistory = [appliedRow];
      all.Replies = [];
      const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
      bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 1 });
    },
  });
  try {
    await startRun(world, ids.run);
    const s = await world.store();
    const m1 = buildHistoryMark(s, s.jobs.find((j) => j.jobId === j1), { now: world.now() });
    const m2 = buildHistoryMark(s, s.jobs.find((j) => j.jobId === j2), { now: world.now() });
    const res = await world.step('history', {
      resolutions: [
        { jobId: j1, outcome: 'rejected', date: '2026-12-20', mark: m1 },
        { jobId: j2, outcome: 'notApplied', mark: m2 },
      ],
    });
    assert.equal(res.ok, true, res.reason);
    const finalStore = await applyWithCuts(world.services, res, 'F1c batch two jobs');
    assert.equal(finalStore.jobs.find((j) => j.jobId === j3).employerHistory, 'Ended: 1.');
  } finally {
    world.cleanup();
  }
});

test('F1d: one posting with two attempts changing in the same save covers every cut without double-counting', async () => {
  const j1 = ids.make(9141);
  const j2 = ids.make(9142);
  const a1 = ids.make(9143);
  const a2 = ids.make(9144);
  const world = createWorld({
    version: 2,
    steps: track,
    change(all) {
      all.Jobs = [
        jobRecord('H', {
          jobId: j1, employer: 'One Post Co', employerKey: 'one-post-co', title: 'Same Role',
          postingId: 'OP-1', url: 'https://op.example.test/1', historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, employerHistory: NO_EMPLOYER_HISTORY,
        }),
        jobRecord('H', {
          jobId: j2, employer: 'One Post Co', employerKey: 'one-post-co', title: 'Other Role',
          postingId: 'OP-2', url: 'https://op.example.test/2', historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Not confirmed: 1.',
        }),
      ];
      all.Applications = [
        applicationRecord('H', 'emailed', {
          applicationId: a1, attemptId: ids.make(9145), jobId: j1, channel: 'email', destination: 'jobs@op-mail.example.test',
          attemptedAt: '2026-12-23T22:00:00.000Z',
        }),
        applicationRecord('H', 'uncertain', {
          applicationId: a2, attemptId: ids.make(9146), jobId: j1, channel: 'web', destination: 'https://op.example.test/1',
          attemptedAt: '2026-12-23T22:05:00.000Z',
        }),
      ];
      all.Replies = [];
      all.ApplicationHistory = [];
    },
  });
  try {
    await startRun(world, ids.run);
    const bounce = {
      messageId: 'op-bounce-1', account: ME, from: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure) - Same Role',
      text: 'Address not found: jobs@op-mail.example.test. Your message to One Post Co for Same Role bounced.',
      receivedAt: '2026-12-23T22:35:00.000Z', kind: 'bounce',
    };
    const receipt = {
      messageId: 'op-receipt-2', account: ME, from: 'no-reply@op.example.test',
      subject: 'Application received: Same Role',
      text: 'Thank you for applying to One Post Co for Same Role.',
      receivedAt: '2026-12-23T22:36:00.000Z', kind: 'receipt',
    };
    const plan = await world.step('reconcile', {
      search: { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() },
      messages: [bounce, receipt],
    });
    assert.equal(plan.ok, true, plan.reason);
    const finalStore = await applyWithCuts(world.services, plan, 'F1d two attempts one posting');
    assert.equal(finalStore.applications.find((a) => a.applicationId === a1).state, 'uncertain', 'bounce must move emailed -> uncertain');
    assert.equal(finalStore.applications.find((a) => a.applicationId === a2).state, 'confirmed', 'receipt must move uncertain -> confirmed');
    assert.equal(finalStore.jobs.find((j) => j.jobId === j2).employerHistory, 'Not confirmed: 1.');
  } finally {
    world.cleanup();
  }
});

// ---- Finding 2: Open warnings worked out in evidence order ----

test('F2: a warning added after a denial with the same time and words remains open', () => {
  const t1 = '2026-12-22T10:00:00.000Z';
  const app = applicationRecord('H', 'parked', {
    applicationId: ids.make(9201),
    jobId: ids.job.H,
    blockers: [],
    evidence: [
      { at: t1, kind: 'historyWarning', detail: 'Already applied' },
      { at: t1, kind: 'historyDenied', detail: 'Person said they did not apply', mark: 'm1', date: '2026-12-22', warnings: [t1] },
      { at: t1, kind: 'historyWarning', detail: 'Already applied' },
    ],
  });
  const open = openExplicitWarnings(app);
  assert.equal(open.length, 1, 'warning after denial must stay open even with same time and words');
  assert.equal(open[0].at, t1);
  assert.equal(hasOpenSiteWarning(app, { version: 2 }), true);
  assert.equal(openSiteWarnings([app], ids.job.H).length, 1);

  // A denial standing BEFORE any warning must lift nothing.
  const deniedBefore = applicationRecord('H', 'parked', {
    applicationId: ids.make(9202),
    jobId: ids.job.H,
    blockers: [],
    evidence: [
      { at: t1, kind: 'historyDenied', detail: 'Person said they did not apply', mark: 'm0', date: '2026-12-22', warnings: [t1] },
      { at: t1, kind: 'historyWarning', detail: 'Already applied' },
    ],
  });
  assert.equal(openExplicitWarnings(deniedBefore).length, 1, 'earlier denial cannot lift a warning that arrives after it');
});

// ---- Finding 3: Legacy warning preserved when a second warning arrives ----

test('F3: legacy warning without explicit evidence is preserved when a second warning arrives, named in question and denial, and repeat adds neither again', async () => {
  const oldAt = '2026-12-18T09:00:00.000Z';
  const appId = ids.app.H;
  const jobId = ids.job.H;
  const world = createWorld({
    version: 2,
    start: '2026-12-24T13:59:00.000Z',
    steps: batch,
    change(all) {
      all.Jobs = [all.Jobs.find((j) => j.jobId === jobId)];
      all.Jobs[0].historyRows = EMPTY_LIST;
      all.Jobs[0].applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
      all.Jobs[0].employerHistory = NO_EMPLOYER_HISTORY;
      all.Applications = [
        applicationRecord('H', 'parked', {
          applicationId: appId, jobId,
          blockers: ['history'],
          nextAction: 'Old warning from v1',
          updatedAt: oldAt,
          evidence: [],
        }),
      ];
      all.ApplicationHistory = [];
      all.Replies = [];
      const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
      bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 1 });
    },
  });
  try {
    await startRun(world, ids.run);
    // Freeze clock for the park call so we can test exact repeat idempotence too.
    const parkAt = '2026-12-24T14:00:00.000Z';
    world.time = Date.parse(parkAt) - 1000;
    const p1 = await world.step('park', { applicationIds: [appId], blocker: 'history', nextAction: 'Second warning on site' });
    assert.equal(p1.ok, true, p1.reason);
    await world.save(p1);

    let row = await world.row(appId);
    const warnings = row.evidence.filter((e) => e.kind === 'historyWarning');
    assert.equal(warnings.length, 2, `expected old + new warning in evidence, got ${JSON.stringify(row.evidence)}`);
    assert.equal(warnings[0].at, oldAt);
    assert.equal(warnings[1].at, parkAt);

    // Repeat the exact same park save at the exact same timestamp -> adds neither again.
    world.time = Date.parse(parkAt) - 1000;
    const pRepeat = await world.step('park', { applicationIds: [appId], blocker: 'history', nextAction: 'Second warning on site' });
    assert.equal(pRepeat.ok, true, pRepeat.reason);
    await world.save(pRepeat);
    row = await world.row(appId);
    assert.equal(row.evidence.filter((e) => e.kind === 'historyWarning').length, 2, 'repeating the save must add neither warning again');

    // Question names both dates.
    const store = await world.store();
    const q = describeHistoryQuestion(store, store.jobs[0], { now: world.now() });
    assert.deepEqual(q.siteWarnings.map((w) => w.date), ['2026-12-18', '2026-12-24']);

    // Denial names both warning timestamps and lifts both.
    const denied = await world.step('history', { resolutions: [{ jobId, outcome: 'notApplied', mark: q.mark }] });
    assert.equal(denied.ok, true, denied.reason);
    await world.save(denied);
    row = await world.row(appId);
    const denial = row.evidence.find((e) => e.kind === 'historyDenied');
    assert.deepEqual(denial.warnings, [oldAt, parkAt]);
    assert.equal(hasOpenSiteWarning(row, { version: 2 }), false);
    assert.equal(row.state, 'queued');
  } finally {
    world.cleanup();
  }
});

// ---- Finding 4: Second save that landed in part (and hand-deleted row) through Claude Code with `latest` ----

test('F4: cut after each row of a two-row second save and hand-deleted row after complete save through Claude Code with latest', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix2-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');

  const jobId = ids.make(9401);
  const jobSpec = { jobId, employer: 'TwoGap Co', employerKey: 'twogap-co', title: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1' };
  const gap1 = makeSoundRow(jobSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1' });
  const gap2 = makeSoundRow(jobSpec, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail-2' });
  const listWithTwoGaps = formatHistoryRows('', [gap1, gap2]);

  const makeSession = () => {
    const sub = mkdtempSync(join(base, 'run-'));
    const proj = join(sub, 'project');
    const locks = join(sub, 'locks');
    mkdirSync(join(proj, '.tapjob'), { recursive: true });
    writeFileSync(join(proj, 'resume.pdf'), 'synthetic resume bytes');
    const all = recordsV2();
    all.Profile = [
      ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key)),
      { ...SEARCH_SETTING },
      { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: NOW },
    ];
    all.Jobs = [jobRecord('H', {
      ...jobSpec,
      historyRows: listWithTwoGaps,
      applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
      employerHistory: NO_EMPLOYER_HISTORY,
    })];
    all.Applications = [];
    all.ApplicationHistory = [];
    all.Replies = [];

    const connector = createClaudeConnector({ address: ME });
    const tabList = Object.keys(tabsForVersion(2));
    const tabs = tabList.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
    const sheet = connector.add(ME, 'Tapjob - F4 Claude', { tabs });
    const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile: join(proj, 'resume.pdf'), installedRevision: 'practice' };
    writeFileSync(join(proj, '.tapjob', 'binding.json'), JSON.stringify(binding));

    let clock = Date.now() - 60_000;
    let callNum = 0;
    const session = 'claude-fix2';
    const nextNow = () => new Date(clock += 2000).toISOString();
    const runFind = (command, input = {}) => {
      const id = `r-${callNum += 1}`;
      const pre = { hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } };
      fillRead(pre, { project: proj, now: nextNow() });
      const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
      const raw = connector.call('get_spreadsheet', req);
      const post = { hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(sub, 't.jsonl'), cwd: proj };
      const kept = keepRead(post, { project: proj, now: nextNow(), lockRoot: locks });
      assert.match(kept.hookSpecificOutput.updatedMCPToolOutput, /Kept for the Tapjob script/);
      let taken;
      const res = find(command, { root: proj, read: 'latest', file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' }, accounts: [ME], now: nextNow(), ...input }, {
        session, project: proj, lockRoot: locks, versions: [1, 2], onRead: (r) => { taken = r; },
      });
      if (taken && res.writes) {
        const { writes, ...rest } = res;
        return keepSave(rest, { ...writes, writes }, { session, project: proj, taken, step: command, now: nextNow(), lockRoot: locks });
      }
      return res;
    };
    const sendSave = ({ cutAfterRequest = Infinity, cutAfterRowInAppend = Infinity } = {}) => {
      const id = `w-${callNum += 1}`;
      const ev = { hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] } };
      const filled = fillWrite(ev, { project: proj, now: nextNow(), lockRoot: locks });
      assert.ok(filled?.hookSpecificOutput?.updatedInput, `fillWrite denied: ${filled?.hookSpecificOutput?.permissionDecisionReason}`);
      let reqs = filled.hookSpecificOutput.updatedInput.requests;
      if (cutAfterRequest < reqs.length) reqs = reqs.slice(0, cutAfterRequest);
      if (Number.isFinite(cutAfterRowInAppend)) {
        reqs = reqs.map((req) => (req.appendCells ? { ...req, appendCells: { ...req.appendCells, rows: req.appendCells.rows.slice(0, cutAfterRowInAppend) } } : req));
      }
      const resp = connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
      endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project: proj });
      return reqs;
    };
    const storeNow = () => {
      const rawTabs = Object.fromEntries(sheet.tabs.map((tObj) => [
        tObj.title,
        { pages: [{ startRow: 1, count: tObj.rows.length, values: tObj.rows, more: false, grid: { before: tObj.rows.length, after: tObj.rows.length } }] },
      ]));
      return loadStore({ tabs: rawTabs }, { versions: [1, 2] });
    };
    return { sheet, connector, runFind, sendSave, storeNow };
  };

  // Part A: cut after row 1 of the two-row second save -> verify MUST NOT say ok: true, MUST hand out row 2, and settle.
  const sA = makeSession();
  const lockedA = sA.runFind('lock');
  assert.equal(lockedA.ok, true, lockedA.reason);
  sA.sendSave();
  const plannedA = sA.runFind('plan', {
    runId: lockedA.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: {
      entries: [
        // Two missing gap rows + one brand-new row -> forces 2 saves (save 1: new row + list; save 2: 2 gap rows).
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-2', date: '2026-12-02', disposition: 'rejected', confidence: 'confirmed' },
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-3', date: '2026-12-03', disposition: 'closed', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  });
  assert.equal(plannedA.ok, true, plannedA.reason);
  // Save 1 lands completely.
  sA.sendSave();
  // Verify hands out save 2 (2 gap rows).
  const v1 = sA.runFind('verify', { writes: 'latest' });
  assert.equal(v1.ok, false, 'verify after save 1 must hand out save 2');
  assert.ok(v1.save, 'save 2 must be queued via keepSave');
  // Cut save 2 after ONLY 1 of its 2 rows lands!
  sA.sendSave({ cutAfterRowInAppend: 1 });
  const afterPartialSave2 = await sA.storeNow();
  assert.equal(afterPartialSave2.applicationHistory.length, 2, 'new row + 1 of 2 gap rows landed');
  assert.equal(afterPartialSave2.historyIntegrity.get(jobId).whole, false);
  // Verify MUST say ok: false and hand out the missing 2nd gap row!
  const v2 = sA.runFind('verify', { writes: 'latest' });
  assert.equal(v2.ok, false, 'partial second save must NEVER be called complete');
  assert.ok(v2.save, 'missing row of second save must be queued');
  sA.sendSave();
  const v3 = sA.runFind('verify', { writes: 'latest' });
  assert.equal(v3.ok, true, `expected complete after missing row lands, got: ${v3.reason}`);
  const finalA = await sA.storeNow();
  assert.equal(finalA.applicationHistory.length, 3);
  assert.equal(finalA.historyIntegrity.get(jobId).whole, true);

  // Part B: complete save 2, then delete one row of save 2 by hand BEFORE final verify -> verify MUST NOT say ok: true!
  const sB = makeSession();
  const lockedB = sB.runFind('lock');
  sB.sendSave();
  sB.runFind('plan', {
    runId: lockedB.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: {
      entries: [
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-2', date: '2026-12-02', disposition: 'rejected', confidence: 'confirmed' },
        { employer: 'TwoGap Co', role: 'Support Engineer', postingId: 'TG-1', url: 'https://twogap.example.test/1', evidence: 'mail-3', date: '2026-12-03', disposition: 'closed', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  });
  sB.sendSave(); // save 1
  const vb1 = sB.runFind('verify', { writes: 'latest' });
  assert.equal(vb1.ok, false);
  sB.sendSave(); // save 2 lands completely!
  // Delete gap1 by hand from ApplicationHistory tab before calling verify.
  const tab = sB.sheet.tabs.find((tObj) => tObj.title === APPLICATION_HISTORY_TAB).rows;
  const gap1Idx = tab.findIndex((r, i) => i > 0 && r[0] === gap1.eventId);
  assert.ok(gap1Idx > 0);
  tab.splice(gap1Idx, 1);
  const vb2 = sB.runFind('verify', { writes: 'latest' });
  assert.equal(vb2.ok, false, 'hand-deleted row after complete save must NOT be called complete');
  assert.ok(vb2.save, 'verify must queue the deleted row');
  sB.sendSave();
  const vb3 = sB.runFind('verify', { writes: 'latest' });
  assert.equal(vb3.ok, true, vb3.reason);
  assert.equal((await sB.storeNow()).historyIntegrity.get(jobId).whole, true);
});

// ---- Finding 5: Edited readable text must not stop retry of a new job ----

test('F5: edited readable text on newly appended job does not cause conflicting retry, and re-verifying after final text works', async (t) => {
  // Unit check on reconcileAppend
  const intended = [{
    ...jobRecord('H', {
      jobId: ids.make(9501), historyRows: EMPTY_LIST,
      applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
    }),
  }];
  const edited = [{
    ...intended[0],
    applicationStatus: 'Hand-edited status',
    employerHistory: 'Hand-edited summary',
  }];
  const rec = reconcileAppend('Jobs', intended, edited, { version: 2 });
  assert.deepEqual(rec, { landed: [ids.make(9501)], missing: [], conflicting: [] });

  // End-to-end find.plan + edit readable text + verify retry + re-verify after final text
  const env = makeFindEnv(t, {
    change(all) {
      all.Jobs = [];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  await env.apply(locked.writes);
  const planned = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: {
      entries: [
        { employer: 'Fresh Co', role: 'Engineer', postingId: 'FR-1', url: 'https://fresh.example.test/1', evidence: 'mail', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'Fresh Co', role: 'Engineer', postingId: 'FR-1', url: 'https://fresh.example.test/1', evidence: 'mail', date: '2026-12-15', disposition: 'rejected', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);
  // Apply ONLY the Jobs append (leave ApplicationHistory missing so retry is needed).
  const jobsAppend = planned.writes.appends.find((a) => a.tab === 'Jobs');
  await env.services.sheet.appendRecords('Jobs', jobsAppend.records);
  // Edit both readable columns on the newly appended job by hand!
  const snapF5 = await readSnapshot(env.services, ['Jobs']);
  const jobHeader = snapF5.tabs.Jobs.pages[0].values[0];
  await env.services.sheet.updateCells([
    { tab: 'Jobs', row: 2, column: jobHeader.indexOf('applicationStatus'), value: 'Edited by hand' },
    { tab: 'Jobs', row: 2, column: jobHeader.indexOf('employerHistory'), value: 'Edited by hand' },
  ]);
  // Verify MUST NOT refuse with "does not match what was being written" — it must retry missing rows and fix readable texts!
  const retry = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(retry.ok, false, 'missing ApplicationHistory rows still need to land');
  assert.ok(retry.writes, `expected retry writes instead of refusal: ${retry.reason}`);
  await env.apply(retry.writes);
  // Verify again (lowers readable text from Applied to Ended if needed, then succeeds)
  let done = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  if (!done.ok && done.writes) {
    await env.apply(done.writes);
    done = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  }
  assert.equal(done.ok, true, `re-verifying the same plan after final text must succeed: ${done.reason}`);
  const finalStore = await env.store();
  assert.equal(finalStore.jobs[0].applicationStatus, APPLICATION_STATUS.ENDED);
  independentCheckReadableTexts(finalStore, 'F5 final', { exact: true });
});

// ---- Finding 6: Retry never confirms historyCoverage before its rows (including new Profile row) ----

test('F6: initial save and retry always place historyCoverage strictly after Jobs, ApplicationHistory, and dependent updates, even with a new Profile row', async (t) => {
  const env = makeFindEnv(t, {
    change(all) {
      // Remove historyCoverage so it is a brand-new Profile row!
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
      all.Jobs = [];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  await env.apply(locked.writes);
  const planned = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: {
      entries: [
        { employer: 'Order Co', role: 'Support Engineer', postingId: 'OR-1', url: 'https://order.example.test/1', evidence: 'mail', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);

  // Check order in initial save: Jobs -> ApplicationHistory -> Profile(historyCoverage)
  const checkCoverageAfterRows = (writes, label) => {
    const appends = writes.appends ?? [];
    const jobsIdx = appends.findIndex((a) => a.tab === 'Jobs');
    const histIdx = appends.findIndex((a) => a.tab === APPLICATION_HISTORY_TAB);
    const covIdx = appends.findIndex((a) => a.tab === 'Profile' && a.records.some((r) => r.key === 'historyCoverage'));
    if (covIdx >= 0) {
      if (jobsIdx >= 0) assert.ok(jobsIdx < covIdx, `${label}: Jobs must precede Profile(historyCoverage)`);
      if (histIdx >= 0) assert.ok(histIdx < covIdx, `${label}: ApplicationHistory must precede Profile(historyCoverage)`);
    }
  };
  checkCoverageAfterRows(planned.writes, 'initial plan');

  // Now simulate NOTHING landed yet and call `verify` (retry)!
  const retry = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(retry.ok, false);
  assert.ok(retry.writes, retry.reason);
  checkCoverageAfterRows(retry.writes, 'retry verify');
});

// ---- Finding 7: Copying the old cell uses BOTH saves when gap + new entry exist ----

test('F7: copying old cell with gap + new entry runs all plan.saves in both find and batch', async (t) => {
  const jobId = ids.make(9701);
  const jobSpec = { jobId, employer: 'OldCell Co', employerKey: 'oldcell-co', title: 'Support Engineer', postingId: 'OC-1', url: 'https://oldcell.example.test/1' };
  const gapEntry = { source: 'old-mail-1', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' };
  const newEntry = { source: 'old-mail-2', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' };
  const gapRow = makeSoundRow(jobSpec, { position: 1, ...gapEntry, role: '' });
  const oldText = JSON.stringify([gapEntry, newEntry]);
  // historyRows lists gapRow (missing from ApplicationHistory!) with digest of oldText BEFORE newEntry was added.
  const staleList = formatHistoryRows('[]', [gapRow]);

  // Verify planOldCellCopy itself produces 2 saves for this setup.
  const env = makeFindEnv(t, {
    change(all) {
      all.Jobs = [jobRecord('H', {
        ...jobSpec,
        oldHistory: oldText,
        historyRows: staleList,
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const initStore = await env.store();
  const directCopy = planOldCellCopy(initStore, initStore.jobs[0], { now: env.now() });
  assert.equal(directCopy.ok, true);
  assert.equal(directCopy.saves.length, 2, 'setup must produce a 2-save old-cell copy plan');

  // Test through find.plan -> verify!
  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  await env.apply(locked.writes);
  const s1 = await env.store();
  const mark1 = buildHistoryMark(s1, s1.jobs[0], { now: env.now() });
  const copyRes = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: { resolutions: [{ jobId, outcome: 'rejected', date: '2026-12-05', mark: mark1 }] },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(copyRes.ok, false);
  assert.equal(copyRes.code, 'UNCOPIED_OLD_HISTORY');
  assert.equal(copyRes.writes.ledger?.evidence?.[0]?.stages?.length, 2, 'find.plan old-cell copy must record both stages in the ledger');
  await env.apply(copyRes.writes);
  const v2 = find('verify', { ...(await env.read()), writes: copyRes.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(v2.ok, false, 'verify must hand out save 2 of old-cell copy');
  await env.apply(v2.writes);
  const v3 = find('verify', { ...(await env.read()), writes: v2.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(v3.ok, true, v3.reason);
  const afterFindCopy = await env.store();
  assert.equal(afterFindCopy.applicationHistory.length, 2, 'both old-cell entries must now be copied');

  // Test through batch.history too (D3: one save without `next`; repeating from a fresh read gives save 2)!
  const world = createWorld({
    version: 2,
    start: '2026-12-24T13:59:00.000Z',
    steps: batch,
    change(all) {
      all.Jobs = [jobRecord('H', {
        ...jobSpec,
        oldHistory: oldText,
        historyRows: staleList,
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
      const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
      bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 0 });
    },
  });
  try {
    await startRun(world, ids.run);
    const bs = await world.store();
    const bMark = buildHistoryMark(bs, bs.jobs[0], { now: world.now() });
    const bCopy1 = await world.step('history', { resolutions: [{ jobId, outcome: 'rejected', date: '2026-12-05', mark: bMark }] });
    assert.equal(bCopy1.ok, false);
    assert.equal(bCopy1.code, 'UNCOPIED_OLD_HISTORY');
    assert.equal(bCopy1.next, undefined, 'D3: batch old-cell copy is one save without next');
    assert.match(bCopy1.reason, /repeat/i);
    await world.save(bCopy1);
    const bCopy2 = await world.step('history', { resolutions: [{ jobId, outcome: 'rejected', date: '2026-12-05', mark: bMark }] });
    assert.equal(bCopy2.ok, false);
    assert.equal(bCopy2.code, 'UNCOPIED_OLD_HISTORY');
    assert.equal(bCopy2.next, undefined);
    await world.save(bCopy2);
    const afterBatchCopy = await world.store();
    assert.equal(afterBatchCopy.applicationHistory.length, 2, 'both old-cell entries copied via repeated batch.history');
  } finally {
    world.cleanup();
  }
});

// ---- Finding 8: Repeating "did not apply" in a search repairs a half-done save ----

test('F8: repeating notApplied in find.plan repairs a half-done save where denial and blocker removal landed while parked remained', async (t) => {
  const jobId = ids.make(9801);
  const appId = ids.make(9802);
  const warnAt = '2026-12-22T10:00:00.000Z';
  const env = makeFindEnv(t, {
    change(all) {
      all.Jobs = [jobRecord('H', {
        jobId, employer: 'HalfDone Co', employerKey: 'halfdone-co', title: 'Support Engineer',
        postingId: 'HD-1', url: 'https://halfdone.example.test/1',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: appId, jobId,
        blockers: ['history'],
        nextAction: 'Site warning',
        evidence: [{ at: warnAt, kind: 'historyWarning', detail: 'Site warning' }],
      })];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  await env.apply(locked.writes);
  const sBefore = await env.store();
  const mark = buildHistoryMark(sBefore, sBefore.jobs[0], { now: env.now() });

  const planned = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: { resolutions: [{ jobId, outcome: 'notApplied', mark }], mail: { checked: true, complete: true } },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);

  // Land ONLY evidence + blockers removal (cut BEFORE state: 'queued' and nextAction: '')!
  const partialUpdates = planned.writes.updates.filter((u) => !(u.tab === 'Applications' && ['state', 'nextAction'].includes(u.header)));
  for (const u of partialUpdates) await env.services.sheet.updateCells([u]);
  const mid = await env.store();
  assert.equal(mid.applications[0].state, 'parked');
  assert.deepEqual(mid.applications[0].blockers, []);
  assert.ok(mid.applications[0].evidence.some((e) => e.kind === 'historyDenied' && e.mark === mark));

  // In the same run, a second `plan` refuses with LEDGER_PENDING while `verify` finishes the cut save.
  const blockedSameRun = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: { resolutions: [{ jobId, outcome: 'notApplied', mark }], mail: { checked: true, complete: true } },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(blockedSameRun.ok, false);
  assert.equal(blockedSameRun.code, 'LEDGER_PENDING');
  assert.match(blockedSameRun.reason, /verify/i);

  // Stopping the run and starting a new run lets repeating notApplied in `find.plan` repair parked -> queued!
  const unlocked = find('unlock', { ...(await env.read()), runId: locked.runId, stop: 'stopped' }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(unlocked.ok, true, unlocked.reason);
  await env.apply(unlocked.writes);
  const locked2 = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(locked2.ok, true, locked2.reason);
  await env.apply(locked2.writes);

  const repeated = find('plan', {
    ...(await env.read()),
    runId: locked2.runId, width: 'mustHaves', sources: [], candidates: [],
    history: { resolutions: [{ jobId, outcome: 'notApplied', mark }], mail: { checked: true, complete: true } },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(repeated.ok, true, repeated.reason);
  await env.apply(repeated.writes);
  const after = await env.store();
  assert.equal(after.applications[0].state, 'queued', 'repeating notApplied in find.plan must release parked -> queued');
  assert.equal(after.applications[0].nextAction, '');
});

// ---- Point 11: batch.next never hands out a job with an open warning that has no blocker ----

test('P11: batch.next never hands out a job with an open site warning whose history blocker did not land (away and here)', async () => {
  for (const mode of ['away', 'here']) {
    const jobId = ids.job.H;
    const appId = ids.app.H;
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Jobs = [all.Jobs.find((j) => j.jobId === jobId)];
        all.Jobs[0].selected = true;
        all.Jobs[0].historyRows = EMPTY_LIST;
        all.Jobs[0].applicationStatus = APPLICATION_STATUS.NONE;
        all.Jobs[0].employerHistory = NO_EMPLOYER_HISTORY;
        all.Applications = [
          applicationRecord('H', 'queued', {
            applicationId: appId, jobId, blockers: [], evidence: [], nextAction: '',
          }),
        ];
        all.ApplicationHistory = [];
        all.Replies = [];
        const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
        bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 1 });
      },
    });
    try {
      await startRun(world, ids.run);
      // Plan batch.park with blocker: 'history', then CUT after ONLY `evidence` lands (no blocker, still queued!).
      const parked = await world.step('park', { applicationIds: [appId], blocker: 'history', nextAction: 'Site says already applied' });
      assert.equal(parked.ok, true, parked.reason);
      const evUpdate = parked.updates.find((u) => u.tab === 'Applications' && u.header === 'evidence');
      assert.ok(evUpdate);
      await world.services.sheet.updateCells([evUpdate]);
      const midRow = await world.row(appId);
      assert.equal(midRow.state, 'queued');
      assert.deepEqual(midRow.blockers, []);
      assert.equal(midRow.evidence.some((e) => e.kind === 'historyWarning'), true);

      // batch.next MUST NOT hand out this job, AND must park it with the 'history' blocker!
      const nxt = await world.step('next', { mode });
      assert.equal(nxt.ok, true, nxt.reason);
      assert.equal(nxt.job, undefined, `mode=${mode}: must not hand out job with open warning and no blocker`);
      assert.equal(nxt.done, true, `mode=${mode}`);
      await world.save(nxt);
      const afterRow = await world.row(appId);
      assert.equal(afterRow.state, 'parked', `mode=${mode}`);
      assert.ok(afterRow.blockers.includes('history'), `mode=${mode}`);

      // Also test when row is already `parked` with NO `history` blocker (e.g. only `signIn` cleared or empty blockers in `here` mode).
      if (mode === 'here') {
        const snapApp = await readSnapshot(world.services, ['Applications']);
        const appHeader = snapApp.tabs.Applications.pages[0].values[0];
        await world.services.sheet.updateCells([{ tab: 'Applications', row: 2, column: appHeader.indexOf('blockers'), value: '[]' }]);
        const nxtHere = await world.step('next', { mode: 'here', applicationId: appId });
        assert.equal(nxtHere.ok, true, nxtHere.reason);
        assert.equal(nxtHere.job, undefined, 'here mode must not hand out parked job with open warning and empty blockers');
      }
    } finally {
      world.cleanup();
    }
  }
});

// ---- Point 12: Independent checker reports a text that stays too high after a complete save ----

test('P12: independentCheckReadableTexts with exact: true catches a status or employerHistory that stays too high', () => {
  const store = {
    jobs: [
      jobRecord('H', {
        jobId: ids.make(9901), employer: 'Exact Co', employerKey: 'exact-co', title: 'Role A',
        postingId: 'EX-1', url: 'https://ex.example.test/1', history: [],
        applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, // too high! actual is NONE
        employerHistory: NO_EMPLOYER_HISTORY,
      }),
      jobRecord('H', {
        jobId: ids.make(9902), employer: 'Exact Co', employerKey: 'exact-co', title: 'Role B',
        postingId: 'EX-2', url: 'https://ex.example.test/2', history: [],
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: 'Not confirmed: 1.', // too high! actual is None recorded
      }),
    ],
    applications: [],
    replies: [],
    historyIntegrity: new Map([
      [ids.make(9901), { whole: true }],
      [ids.make(9902), { whole: true }],
    ]),
  };
  // Mid-save mode allows a covering text that is higher than actual.
  independentCheckReadableTexts(store, 'mid-save');
  // Complete-save exact mode MUST reject both too-high texts!
  assert.throws(() => independentCheckReadableTexts(store, 'complete-status', { exact: true }), /applicationStatus/);
  store.jobs[0].applicationStatus = APPLICATION_STATUS.NONE;
  assert.throws(() => independentCheckReadableTexts(store, 'complete-emp', { exact: true }), /employerHistory/);
  store.jobs[1].employerHistory = NO_EMPLOYER_HISTORY;
  independentCheckReadableTexts(store, 'complete-ok', { exact: true });
});

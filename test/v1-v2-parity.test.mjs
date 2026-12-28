// Full v1 vs v2 parity suite running scenarios across all seven core domains
// (`apply-batch`, `attempt`, `mail-attempt`, `late-mail`, `track`, `find`, and
// `history-unblocks`) on BOTH a v1 practice world and a v2 practice world,
// comparing saved state (Jobs, Applications with full evidence, Answers, Replies,
// Profile records, historyCoverage including first and told), step answers,
// and the next job handed out (`next`), plus planted-fault tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as prepareCli from '../skills/tapjob-apply/prepare/cli.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { createWorld, startRun, stopRun, applyOnce, reconcileRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { SCHEMA_VERSION } from '../skills/shared/lib/schema.mjs';
import { describeHistoryQuestion, eventIdFor, formatHistoryRows, oldHistoryDigest } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { ids, jobRecord, NOW, records, recordsV2 } from '../skills/shared/fixtures/records.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const VALID_MANIFEST = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const manifestFor = (applicationId, extra = {}) => structuredClone({ ...VALID_MANIFEST, applicationId, ...extra });
const ME = 'person@example.test';
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

// Normalize saved state for exact v1 vs v2 comparison:
// compares Jobs, Applications (with full non-v2-warning evidence entries), Answers,
// Replies, historyCoverage (including first & told), and every Profile record except schemaVersion.
function normalizeState(store) {
  const profileRecords = (store.profileRows ?? [])
    .filter((r) => r.key !== 'schemaVersion')
    .map((r) => ({ key: r.key, value: r.value, scope: r.scope, source: r.source }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    historyCoverage: store.profile.historyCoverage ?? null,
    profileRecords,
    jobs: store.jobs.map((j) => ({
      jobId: j.jobId,
      employer: j.employer,
      title: j.title,
      verification: j.verification,
      selected: j.selected,
      dismissed: j.dismissed,
      reason: j.reason,
      history: j.history.map((h) => ({ source: h.source, date: h.date, outcome: h.outcome, confidence: h.confidence })),
    })),
    applications: store.applications.map((a) => ({
      applicationId: a.applicationId,
      jobId: a.jobId,
      state: a.state,
      blockers: a.blockers,
      nextAction: a.nextAction,
      replyState: a.replyState,
      channel: a.channel,
      destination: a.destination,
      mailDay: a.mailDay,
      evidence: a.evidence.filter((e) => !['historyWarning', 'historyDenied'].includes(e.kind)),
    })),
    answers: store.answers.map((a) => ({ answerId: a.answerId, value: a.value })),
    replies: store.replies.map((r) => ({ replyId: r.replyId, applicationId: r.applicationId, kind: r.kind, match: r.match })),
  };
}

function makeSoundEvent(job, fields) {
  const base = {
    jobId: job.jobId,
    position: fields.position,
    date: fields.date ?? '',
    outcome: fields.outcome,
    confidence: fields.confidence,
    source: fields.source ?? 'mail',
    postingMatch: job.postingId || job.url ? (fields.confidence === 'confirmed' ? 'exact' : 'unclear') : 'employerOnly',
    role: fields.role ?? job.title ?? '',
    recordedAt: NOW,
    replaces: fields.replaces ?? [],
    answerTo: fields.answerTo ?? '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

function makeFindParityEnv(t, version, change) {
  const base = mkdtempSync(join(tmpdir(), `tapjob-parity-v${version}-`));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(root, '.tapjob'), { recursive: true });
  const resumeFile = join(root, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');
  const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice' };
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = version === 2 ? recordsV2() : records();
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  change?.(all, version);
  const services = createPracticeServices(all, { version });
  const versions = version === 2 ? [1, 2] : [SCHEMA_VERSION];
  let clock = Date.parse(NOW);
  let seq = 5000;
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
  return { root, lockRoot, binding, services, versions, newId, read, apply, store };
}

// ============================================================================
// 1. apply-batch parity: offer, approve, ready, park (history), history(notApplied),
//    answer, next, block, report — compares saved state, profile, evidence, and next!
// ============================================================================

async function runApplyBatchParity(t, { batchSteps = batch } = {}) {
  const runScenario = async (version) => {
    // Part A: fresh open list -> offer -> approve -> ready!
    const wOpen = createWorld({
      version,
      steps: { ...batchSteps, ...track },
      change: (all) => {
        all.Applications = [];
        all.Answers = [];
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Jobs = ['A', 'B'].map((l) => jobRecord(l, {
          url: `https://${l.toLowerCase()}.example.test/job`,
          ...(version === 2 && { historyRows: oldHistoryDigest(''), applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY }),
        }));
        if (version === 2) all.ApplicationHistory = [];
      },
    });
    t.after(() => wOpen.cleanup());
    await startRun(wOpen, ids.run);
    const offered = await wOpen.step('offer', { listId: ids.list });
    assert.equal(offered.ok, true, offered.reason);
    await wOpen.save(offered);
    const approved = await wOpen.step('approve', { listId: ids.list, mode: 'away' });
    assert.equal(approved.ok, true, approved.reason);
    await wOpen.save(approved);
    const ready = await wOpen.step('ready', { batchId: approved.batchId });
    assert.equal(ready.ready, true, ready.reason);
    await wOpen.save(ready);
    await stopRun(wOpen);
    const openStore = await wOpen.store();
    if (version === 2) independentCheckReadableTexts(openStore, 'apply-batch offer/approve parity', { exact: true });

    // Part B: park (history), history(notApplied), answer, next, block, report
    const w = createWorld({ version, steps: { ...batchSteps, ...track } });
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const pF = await w.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you applied before' });
    assert.equal(pF.ok, true);
    await w.save(pF);

    const sBefore = await w.store();
    const mark = version === 2 ? describeHistoryQuestion(sBefore, sBefore.jobs.find((j) => j.jobId === ids.job.F), { now: w.now() }).mark : undefined;
    const hRes = await w.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', ...(mark && { mark }) }] });
    assert.equal(hRes.ok, true, hRes.reason);
    await w.save(hRes);

    const aRes = await w.step('answer', { answerId: ids.answerStart, value: '2027-01-15' });
    assert.equal(aRes.ok, true, aRes.reason);
    await w.save(aRes);

    const nextAway = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(nextAway.ok, true, nextAway.reason);
    await w.save(nextAway);

    const nextHere = await w.step('next', { mode: 'here', applicationId: ids.app.C });
    assert.equal(nextHere.ok, true, nextHere.reason);
    await w.save(nextHere);

    const blk = await w.step('block', { site: 'jobs.example.test' });
    assert.equal(blk.ok, true);
    await w.save(blk);

    const rep = await w.step('report', { mode: 'here' });
    assert.equal(rep.ok, true);

    await stopRun(w);
    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'apply-batch parity', { exact: true });
    return {
      offerCount: offered.count,
      approvedCount: approved.count,
      openState: normalizeState(openStore),
      historyJobs: hRes.jobs.map((j) => ({ jobId: j.jobId, ready: j.ready })),
      nextAwayJob: nextAway.job?.applicationId ?? null,
      nextHereJob: nextHere.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.nextAwayJob, ids.app.F, 'v2 next(away) must hand out F after notApplied');
  assert.deepEqual(r2, r1);
}

test('v1 vs v2 parity: apply-batch (offer, approve, ready, park, history notApplied, answer, next)', (t) => runApplyBatchParity(t));

// ============================================================================
// 2. attempt parity: begin, record, dispatch, finish (validationRejection),
//    close, planRetry, next hands out retry row!
// ============================================================================

test('v1 vs v2 parity: attempt (web submit, validationRejection, planRetry, next hands out retry)', async (t) => {
  const runScenario = async (version) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const aE = all.Applications.find((a) => a.applicationId === ids.app.E);
        aE.state = 'confirmed';
        aE.evidence.push({ at: NOW, kind: 'receipt', detail: 'confirmed' });
        if (version === 2) all.Jobs.find((j) => j.jobId === ids.job.E).applicationStatus = APPLICATION_STATUS.APPLIED;
      },
    });
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const mH = manifestFor(ids.app.H);
    const rej = await applyOnce(w, mH, {
      site: () => ({ kind: 'validationRejection', message: 'Missing phone', fields: ['Phone'] }),
    });
    assert.equal(rej.ok, true);
    assert.equal(rej.state, 'rejected');

    const mailCheck = await reconcileRun(w, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() }, messages: [] });
    assert.equal(mailCheck.ok, true);

    const retried = await w.step('planRetry', { applicationId: ids.app.H });
    assert.equal(retried.ok, true, retried.reason);
    await w.save(retried);

    const nxt = await w.step('next', { mode: 'here', applicationId: retried.applicationId });
    assert.equal(nxt.ok, true, nxt.reason);
    await w.save(nxt);

    await stopRun(w);
    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'attempt parity', { exact: true });
    return {
      retryId: retried.applicationId,
      nextJob: nxt.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.nextJob, r2.retryId);
  assert.deepEqual(r2, r1);
});

// ============================================================================
// 3. mail-attempt parity: email channel send + receipt confirmation + next skips
// ============================================================================

test('v1 vs v2 parity: mail-attempt (email channel send, receipt, next skips sent job)', async (t) => {
  const TO = 'hiring@employer-h.example.test';
  const subject = 'Synthetic Person · Example Role';
  const body = 'Hello. My resume is attached.';
  const mailManifest = {
    ...VALID_MANIFEST,
    applicationId: ids.app.H,
    channel: 'email',
    destination: TO,
    fields: [{ name: 'Recipient', digest: sha256(TO) }, { name: 'Subject', digest: sha256(subject) }, { name: 'Body', digest: sha256(body) }],
    permissions: [...VALID_MANIFEST.permissions, { kind: 'emailApplication', version: VALID_MANIFEST.permissions[0].version }],
  };
  const message = { from: ME, to: [TO], cc: [], bcc: [], subject, body, attachments: ['resume.pdf'] };
  const posting = { url: mailManifest.postingUrl, asksForEmail: true, recipient: TO };
  const runScenario = async (version) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const aH = all.Applications.find((a) => a.applicationId === ids.app.H);
        aH.channel = 'email';
        aH.destination = TO;
      },
    });
    w.transport = { name: 'practice-mail', singleAction: true, automaticRetries: false };
    writeFileSync(join(w.root, '.tapjob', 'mail-check.json'), JSON.stringify({
      checkVersion: 1, check: 'tapjob-skills/8b', result: 'passed', checkedAt: '2026-12-22T00:00:00Z',
      account: ME, deviceId: ids.device, path: 'practice-mail',
    }));
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const sent = await applyOnce(w, structuredClone(mailManifest), {
      action: 'send',
      begin: { posting },
      show: { message },
      site: async () => {
        await w.services.mail.send(message);
        return { kind: 'sentMessage', messageId: 'msg-h-sent-1', from: ME, to: [TO], sentAt: w.now() };
      },
    });
    assert.equal(sent.ok, true, sent.reason);
    assert.equal(sent.state, 'emailed');

    // Follow up with a receipt email confirming the mailed application!
    w.later(0.1);
    const rec = await reconcileRun(w, {
      search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() },
      messages: [{
        messageId: 'msg-h-receipt-1', account: ME, from: 'no-reply@employer-h.example.test',
        subject: 'Application received: Example Role',
        text: 'Thank you for applying to Employer H for Example Role.',
        receivedAt: w.now(), kind: 'receipt',
      }],
    });
    assert.equal(rec.ok, true, rec.reason);
    assert.equal((await w.row(ids.app.H)).state, 'confirmed');

    const nxt = await w.step('next', { mode: 'away', applicationId: ids.app.H });
    assert.equal(nxt.ok, true);
    await w.save(nxt);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'mail-attempt parity', { exact: true });
    return {
      sentState: sent.state,
      afterReceiptState: (await w.row(ids.app.H)).state,
      nextNotDue: nxt.notDue ?? null,
      nextJob: nxt.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.afterReceiptState, 'confirmed');
  assert.deepEqual(r2, r1);
});

// ============================================================================
// 4. late-mail parity: rejected attempt holds employer until mail is checked,
//    then next hands out job once mail search confirms no late receipt
// ============================================================================

test('v1 vs v2 parity: late-mail (held until mail checked, then next hands out job)', async (t) => {
  const runScenario = async (version) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const aH = all.Applications.find((a) => a.applicationId === ids.app.H);
        aH.state = 'rejected';
        aH.attemptedAt = '2026-12-22T10:00:00Z';
        aH.updatedAt = '2026-12-22T10:05:00Z';
        aH.evidence.push({ at: '2026-12-22T10:05:00Z', kind: 'validationRejection', detail: 'bad field' });
        const jH = all.Jobs.find((j) => j.jobId === ids.job.H);
        const jH2 = { ...jH, jobId: '00000000-0000-4000-8000-000000000891', title: 'Role H2', postingId: 'P-H2', url: 'https://jobs.example.test/H2', number: 20 };
        jH.selected = false;
        if (version === 2) {
          jH2.historyRows = oldHistoryDigest('');
          jH2.applicationStatus = APPLICATION_STATUS.NONE;
          jH2.employerHistory = NO_EMPLOYER_HISTORY;
        }
        all.Jobs.push(jH2);
        all.Applications.push({
          ...all.Applications.find((a) => a.applicationId === ids.app.F),
          applicationId: '00000000-0000-4000-8000-000000000892',
          jobId: jH2.jobId,
          state: 'queued',
          blockers: [],
        });
      },
    });
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const beforeCheck = await w.step('next', { mode: 'away', applicationId: '00000000-0000-4000-8000-000000000892' });
    const checked = await reconcileRun(w, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() }, messages: [] });
    assert.equal(checked.ok, true);

    const afterCheck = await w.step('next', { mode: 'away', applicationId: '00000000-0000-4000-8000-000000000892' });
    assert.equal(afterCheck.ok, true, afterCheck.reason);
    await w.save(afterCheck);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'late-mail parity', { exact: true });
    return {
      heldBeforeCheck: beforeCheck.job?.applicationId !== '00000000-0000-4000-8000-000000000892',
      handedAfterCheck: afterCheck.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.heldBeforeCheck, true);
  assert.equal(r2.handedAfterCheck, '00000000-0000-4000-8000-000000000892');
  assert.deepEqual(r2, r1);
});

test('late-mail with both H and H2 ticked at one employer: v1 hands H2 out and prepare parks it, v2 parks H2 at next; with several applications allowed both hand H2 out', async (t) => {
  const appH2 = '00000000-0000-4000-8000-000000000892';
  const setupBothTicked = (version, { allowSeveral = false } = {}) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        if (allowSeveral) {
          const setting = all.Profile.find((p) => p.key === 'onePerEmployer');
          if (setting) setting.value = 'false';
          else all.Profile.push({ key: 'onePerEmployer', value: 'false', scope: '', source: 'person', updatedAt: NOW });
        }
        const aH = all.Applications.find((a) => a.applicationId === ids.app.H);
        aH.state = 'rejected';
        aH.attemptedAt = '2026-12-22T10:00:00Z';
        aH.updatedAt = '2026-12-22T10:05:00Z';
        aH.evidence.push({ at: '2026-12-22T10:05:00Z', kind: 'validationRejection', detail: 'bad field' });
        const jH = all.Jobs.find((j) => j.jobId === ids.job.H);
        const jH2 = { ...jH, jobId: '00000000-0000-4000-8000-000000000891', title: 'Role H2', postingId: 'P-H2', url: 'https://jobs.example.test/H2', number: 20 };
        // Both jH and jH2 stay selected: true.
        if (version === 2) {
          jH2.historyRows = oldHistoryDigest('');
          jH2.applicationStatus = APPLICATION_STATUS.NONE;
          jH2.employerHistory = NO_EMPLOYER_HISTORY;
        }
        const batchRow = all.Profile.find((p) => p.key === `batch/${ids.batch}`);
        const batchVal = JSON.parse(batchRow.value);
        batchVal.count += 1;
        batchRow.value = JSON.stringify(batchVal);
        all.Jobs.push(jH2);
        all.Applications.push({
          ...all.Applications.find((a) => a.applicationId === ids.app.F),
          applicationId: appH2,
          jobId: jH2.jobId,
          destination: jH2.url,
          state: 'queued',
          blockers: [],
          evidence: [{ at: NOW, kind: 'approved', detail: 'Approved', title: jH2.title, url: jH2.url }],
        });
      },
    });
    t.after(() => w.cleanup());
    return w;
  };

  // Default onePerEmployer: v1 hands H2 out and prepare parks it; v2 parks H2 at next.
  {
    const w1 = setupBothTicked(1);
    await startRun(w1, ids.run);
    assert.equal((await reconcileRun(w1, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w1.now() }, messages: [] })).ok, true);
    const nxt1 = await w1.step('next', { mode: 'away', applicationId: appH2 });
    assert.equal(nxt1.ok, true, nxt1.reason);
    assert.equal(nxt1.job?.applicationId, appH2, 'v1 next hands H2 out');
    await w1.save(nxt1);
    const snap = await readSnapshot(w1.services);
    w1.time += 1000;
    const prep = await prepareCli.step({
      project: w1.root, applicationId: appH2, runId: w1.runId, now: w1.now(),
      accounts: await w1.services.mail.accounts(), file: await w1.services.sheet.fileMetadata(), tabs: snap.tabs,
      jurisdiction: 'US', posting: { url: 'https://jobs.example.test/H2', title: 'Role H2' },
      facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      channel: 'web', form: {
        url: 'https://jobs.example.test/H2',
        fields: [{ key: 'name', label: 'Full name', type: 'text', required: true, visible: true, submitsForm: false, about: 'applicant', meaning: 'fullName', value: '' }],
        captcha: false, guardTripped: 0, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false,
      }, round: 1,
    }, { lockRoot: w1.lockRoot });
    assert.equal(prep.status, 'parked', `v1 prepare parks H2: ${JSON.stringify(prep.reasons)}`);
    await w1.save({ updates: prep.update });
    const row1 = await w1.row(appH2);
    assert.equal(row1.state, 'parked');
    assert.deepEqual(row1.blockers, ['historyRule']);
  }
  {
    const w2 = setupBothTicked(2);
    await startRun(w2, ids.run);
    assert.equal((await reconcileRun(w2, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w2.now() }, messages: [] })).ok, true);
    const nxt2 = await w2.step('next', { mode: 'away', applicationId: appH2 });
    assert.equal(nxt2.ok, true, nxt2.reason);
    assert.notEqual(nxt2.job?.applicationId, appH2, 'v2 next does not hand H2 out');
    await w2.save(nxt2);
    const row2 = await w2.row(appH2);
    assert.equal(row2.state, 'parked');
    assert.deepEqual(row2.blockers, ['historyRule']);
  }

  // With several applications per employer allowed: both v1 and v2 hand H2 out.
  for (const version of [1, 2]) {
    const w = setupBothTicked(version, { allowSeveral: true });
    await startRun(w, ids.run);
    assert.equal((await reconcileRun(w, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() }, messages: [] })).ok, true);
    const nxt = await w.step('next', { mode: 'away', applicationId: appH2 });
    assert.equal(nxt.ok, true, `v${version}: ${nxt.reason}`);
    assert.equal(nxt.job?.applicationId, appH2, `v${version}: with several applications allowed, next hands H2 out`);
  }
});

// ============================================================================
// 5. track parity: reconcile receipt, bounce, AND rejection reply!
// ============================================================================

test('v1 vs v2 parity: track (receipt confirms submitted, bounce makes emailed uncertain, rejection marks ended)', async (t) => {
  const runScenario = async (version) => {
    const w = createWorld({ version, steps: { ...batch, ...track } });
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const rec = await reconcileRun(w, {
      search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() },
      messages: [
        { messageId: 'm-receipt-a', account: ME, from: 'no-reply@employer-a.example.test', subject: 'Application received for Example Role', text: 'We received your application for Example Role at Employer A', receivedAt: '2026-12-23T22:25:00Z', kind: 'receipt' },
        { messageId: 'm-bounce-b', account: ME, from: 'mailer-daemon@employer-b.example.test', subject: 'Undeliverable: Example Role', text: 'Delivery failed to hiring@employer-b.example.test for Example Role', receivedAt: '2026-12-23T22:26:00Z', kind: 'bounce' },
        { messageId: 'm-reject-a', account: ME, from: 'recruiting@employer-a.example.test', subject: 'Update on Example Role', text: 'Thank you for applying to Employer A for Example Role. Unfortunately we will not be moving forward.', receivedAt: '2026-12-23T22:27:00Z', kind: 'rejection' },
      ],
    });
    assert.equal(rec.ok, true, rec.reason);
    await stopRun(w);

    const finalStore = await w.store();
    assert.ok(finalStore.replies.some((r) => r.applicationId === ids.app.A && r.kind === 'rejection' && r.match === 'matched'), 'rejection reply must match A');
    if (version === 2) {
      assert.equal(finalStore.jobs.find((j) => j.jobId === ids.job.A).applicationStatus, APPLICATION_STATUS.ENDED);
      independentCheckReadableTexts(finalStore, 'track parity', { exact: true });
    }
    return {
      changed: rec.changed,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.deepEqual(r2, r1);
});

// ============================================================================
// 6. find parity: check (including historyFirst, historyFrom, historyKnown),
//    lock, plan (candidates + entries + firstApplied + dated resolution -> told),
//    trim, verify, unlock — compares coverage, first, told, profile, and evidence!
// ============================================================================

async function runFindParity(t, { findFn = find } = {}) {
  const runScenario = async (version) => {
    const h = makeFindParityEnv(t, version, (all) => {
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
    });
    const chk0 = findFn('check', await h.read(), { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(chk0.ok, true);

    const locked = findFn('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(locked.ok, true);
    await h.apply(locked.writes);
    const { runId } = locked;

    const planned = findFn('plan', {
      ...(await h.read()), runId, width: 'everything', sources: ['careers'],
      candidates: [
        {
          source: 'careers', pass: 1, sourceKind: 'careers', employer: 'Parity Corp', title: 'Support Engineer',
          location: 'Remote (US)', postingId: 'PC-1', url: 'https://parity.example.test/1', aliases: [],
          destination: { trusted: true, open: true }, checkedAt: NOW, titleMatch: 'yes', locationMatch: 'yes',
          jurisdiction: 'US', eligibility: [], mustHaves: [], pay: {}, fit: 'strong', reason: 'Strong match',
          requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' },
        },
        {
          source: 'careers', pass: 1, sourceKind: 'careers', employer: 'Parity Corp', title: 'Support Lead',
          location: 'Remote (US)', postingId: 'PC-2', url: 'https://parity.example.test/2', aliases: [],
          destination: { trusted: true, open: true }, checkedAt: NOW, titleMatch: 'yes', locationMatch: 'yes',
          jurisdiction: 'US', eligibility: [], mustHaves: [], pay: {}, fit: 'fair', reason: 'Second role at same employer',
          requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' },
        },
      ],
      passes: [{ source: 'careers', pass: 1, query: 'support engineer remote', cursor: '', complete: true, gaps: [] }],
      history: {
        answered: true, firstApplied: '2025-06-01',
        sources: [{ name: 'old notes', read: true }],
        mail: { checked: true, complete: true },
        entries: [{ employer: 'Old Co', role: 'Analyst', postingId: 'OC-1', url: 'https://old.example.test/1', date: '2026-11-15', disposition: 'applied', evidence: 'old mail', confidence: 'ambiguous' }],
      },
    }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(planned.ok, true, planned.reason);
    await h.apply(planned.writes);
    const v1 = findFn('verify', { ...(await h.read()), writes: planned.writes }, { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(v1.ok, true, v1.reason);

    // Resolve the ambiguous entry with an earlier date so `historyCoverage.told` is also set and compared!
    const sMid0 = await h.store();
    const oldCo = sMid0.jobs.find((j) => j.postingId === 'OC-1');
    const oldMark = version === 2 ? describeHistoryQuestion(sMid0, oldCo, { now: NOW }).mark : undefined;
    const planned2 = findFn('plan', {
      ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
      history: {
        answered: true, firstApplied: '2025-06-01',
        sources: [{ name: 'old notes', read: true }],
        mail: { checked: true, complete: true },
        resolutions: [{ jobId: oldCo.jobId, outcome: 'applied', date: '2025-02-10', ...(oldMark && { mark: oldMark }) }],
      },
    }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(planned2.ok, true, planned2.reason);
    await h.apply(planned2.writes);
    const v2 = findFn('verify', { ...(await h.read()), writes: planned2.writes }, { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(v2.ok, true, v2.reason);

    const { listId } = planned.summary;
    const sMid = await h.store();
    const pc1 = sMid.jobs.find((j) => j.postingId === 'PC-1');
    const trimmed = findFn('trim', { ...(await h.read()), runId, listId, remove: [pc1.number] }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(trimmed.ok, true, trimmed.reason);
    await h.apply(trimmed.writes);

    const unlocked = findFn('unlock', { ...(await h.read()), runId, stop: 'done' }, { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(unlocked.ok, true);
    await h.apply(unlocked.writes);

    const chkFinal = findFn('check', await h.read(), { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(chkFinal.ok, true);

    const finalStore = await h.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'find parity', { exact: true });
    return {
      listCount: finalStore.jobs.filter((j) => j.listId === listId).length,
      checkDates: {
        historyFirst: chkFinal.historyFirst,
        historyFrom: chkFinal.historyFrom,
        historyKnown: chkFinal.historyKnown,
        historyUndated: chkFinal.historyUndated,
      },
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.checkDates.historyFirst, '2025-06-01');
  assert.equal(r2.state.historyCoverage.first, '2025-06-01');
  assert.equal(r2.state.historyCoverage.told, '2025-02-10');
  assert.deepEqual(r2, r1);
}

test('v1 vs v2 parity: find (check, historyFirst/told/coverage, lock, plan, trim, verify, unlock)', (t) => runFindParity(t));

// ============================================================================
// 7. history-unblocks parity: ambiguous history entry holds a queued job via
//    historyRule, person answers rejected -> unblocks job -> next hands it out!
// ============================================================================

test('v1 vs v2 parity: history-unblocks (ambiguous history on sibling role holds job, rejected answer unblocks, next hands out)', async (t) => {
  const sibId = '00000000-0000-4000-8000-000000000895';
  const runScenario = async (version) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
        const aF = all.Applications.find((a) => a.applicationId === ids.app.F);
        aF.state = 'parked';
        aF.blockers = ['historyRule'];
        aF.nextAction = 'Prior history or another application rules this one out.';
        const jSib = {
          ...jF,
          jobId: sibId,
          title: 'Earlier Role F',
          postingId: 'P-F-OLD',
          url: 'https://jobs.example.test/F-old',
          listId: null,
          number: null,
          selected: false,
        };
        if (version === 1) {
          jSib.history = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous' }];
        } else {
          const ev = makeSoundEvent(jSib, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', source: 'mail' });
          all.ApplicationHistory.push(ev);
          jSib.historyRows = formatHistoryRows('', [ev]);
          jSib.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
          jSib.employerHistory = NO_EMPLOYER_HISTORY;
          jF.employerHistory = 'Needs review: 1.';
        }
        all.Jobs.push(jSib);
      },
    });
    t.after(() => w.cleanup());
    await startRun(w, ids.run);

    const beforeNxt = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(beforeNxt.ok, true);
    const handedBefore = beforeNxt.job?.applicationId === ids.app.F;

    const sBefore = await w.store();
    const mark = version === 2 ? describeHistoryQuestion(sBefore, sBefore.jobs.find((j) => j.jobId === sibId), { now: w.now() }).mark : undefined;
    const hRes = await w.step('history', { resolutions: [{ jobId: sibId, outcome: 'rejected', date: '2026-12-10', ...(mark && { mark }) }] });
    assert.equal(hRes.ok, true, hRes.reason);
    await w.save(hRes);

    const afterNxt = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(afterNxt.ok, true, afterNxt.reason);
    await w.save(afterNxt);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'history-unblocks parity', { exact: true });
    return {
      handedBefore,
      handedAfter: afterNxt.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.equal(r2.handedBefore, false);
  assert.equal(r2.handedAfter, ids.app.F);
  assert.deepEqual(r2, r1);
});

// ============================================================================
// Planted-fault parity detectors (Point 9):
// Both faults MUST fail the parity harness above.
// ============================================================================

test('parity planted faults: always-refused offer and wrong historyFirst date on v2 both fail parity', async (t) => {
  // Planted fault 1: `offer` is always refused -> apply-batch parity MUST reject!
  const brokenBatch = {
    ...batch,
    offer: () => ({ ok: false, reason: 'planted offer refusal' }),
  };
  await assert.rejects(() => runApplyBatchParity(t, { batchSteps: brokenBatch }), /planted offer refusal/);

  // Planted fault 2: wrong `historyFirst` date on version 2 -> find parity MUST reject!
  const brokenFind = (command, input, options) => {
    const res = find(command, input, options);
    if (command === 'check' && options?.versions?.includes(2) && res.historyFirst) {
      return { ...res, historyFirst: '2020-01-01' };
    }
    return res;
  };
  await assert.rejects(() => runFindParity(t, { findFn: brokenFind }), /2020-01-01|2025-06-01/);
});

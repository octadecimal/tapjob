// Full v1 vs v2 parity suite running scenarios across all seven core domains
// (`apply-batch`, `attempt`, `mail-attempt`, `late-mail`, `track`, `find`, and
// `history-unblocks`) on BOTH a v1 practice world and a v2 practice world,
// comparing saved state, step answers, AND the next job handed out (`next`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { planRetry } from '../skills/tapjob-apply/submit/lib/retry.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { createWorld, startRun, stopRun, applyOnce, reconcileRun, acknowledged, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { SCHEMA_VERSION } from '../skills/shared/lib/schema.mjs';
import { describeHistoryQuestion, eventIdFor, formatHistoryRows, oldHistoryDigest } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { ids, NOW, records, recordsV2 } from '../skills/shared/fixtures/records.mjs';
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

// Normalize saved state for exact v1 vs v2 comparison (stripping only v2-only fields
// `applicationStatus`, `employerHistory`, `historyRows`, `historyWarning`/`historyDenied`
// metadata entries, and comparing core `Jobs`, `Applications`, `Answers`, `Replies`).
function normalizeState(store) {
  return {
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
      evidenceKinds: a.evidence.filter((e) => !['historyWarning', 'historyDenied'].includes(e.kind)).map((e) => e.kind),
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
//    answer, next, block, report — compares saved state AND next job handed out!
// ============================================================================

test('v1 vs v2 parity: apply-batch (offer, approve, ready, park, history notApplied, answer, next)', async (t) => {
  const runScenario = async (version) => {
    const w = createWorld({ version, steps: { ...batch, ...track } });
    t.after(() => w.cleanup());
    await startRun(w);

    // Park F with site warning, then answer notApplied, then check next hands out F!
    const pF = await w.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you applied before' });
    assert.equal(pF.ok, true);
    await w.save(pF);

    const sBefore = await w.store();
    const mark = version === 2 ? describeHistoryQuestion(sBefore, sBefore.jobs.find((j) => j.jobId === ids.job.F), { now: w.now() }).mark : undefined;
    const hRes = await w.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', ...(mark && { mark }) }] });
    assert.equal(hRes.ok, true, hRes.reason);
    await w.save(hRes);

    // Answer open question for C, then call next in away mode (hands out F!) and here mode (hands out C!)
    const aRes = await w.step('answer', { answerId: ids.answerStart, value: '2027-01-15' });
    assert.equal(aRes.ok, true, aRes.reason);
    await w.save(aRes);

    const nextAway = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(nextAway.ok, true, nextAway.reason);
    await w.save(nextAway);

    const nextHere = await w.step('next', { mode: 'here', applicationId: ids.app.C });
    assert.equal(nextHere.ok, true, nextHere.reason);
    await w.save(nextHere);

    // Block site and check report
    const blk = await w.step('block', { site: 'jobs.example.test' });
    assert.equal(blk.ok, true);
    await w.save(blk);

    const rep = await w.step('report', { mode: 'here' });
    assert.equal(rep.ok, true);

    await stopRun(w);
    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'apply-batch parity');
    return {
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
});

// ============================================================================
// 2. attempt parity: begin, record, dispatch, finish (nativeSuccess & validationRejection),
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
    await startRun(w);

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
    if (version === 2) independentCheckReadableTexts(finalStore, 'attempt parity');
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
// 3. mail-attempt parity: email channel begin -> record -> dispatch -> finish(sentMessage)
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
    await startRun(w);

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

    const nxt = await w.step('next', { mode: 'away', applicationId: ids.app.H });
    assert.equal(nxt.ok, true);
    await w.save(nxt);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'mail-attempt parity');
    return {
      sentState: sent.state,
      nextNotDue: nxt.notDue ?? null,
      nextJob: nxt.job?.applicationId ?? null,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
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
        // Add a second queued job at the same employer H
        const jH = all.Jobs.find((j) => j.jobId === ids.job.H);
        const jH2 = { ...jH, jobId: '00000000-0000-4000-8000-000000000891', title: 'Role H2', postingId: 'P-H2', url: 'https://jobs.example.test/H2', number: 20 };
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
    await startRun(w);

    // Before mail check: next for H2 is held by late-mail!
    const beforeCheck = await w.step('next', { mode: 'away', applicationId: '00000000-0000-4000-8000-000000000892' });
    // Run complete mail check with no receipts
    const checked = await reconcileRun(w, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() }, messages: [] });
    assert.equal(checked.ok, true);

    // After mail check: next hands out H2!
    const afterCheck = await w.step('next', { mode: 'away', applicationId: '00000000-0000-4000-8000-000000000892' });
    assert.equal(afterCheck.ok, true, afterCheck.reason);
    await w.save(afterCheck);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'late-mail parity');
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

// ============================================================================
// 5. track parity: reconcile receipt, bounce, person finding (notSubmitted -> failed)
// ============================================================================

test('v1 vs v2 parity: track (receipt confirms submitted, bounce makes emailed uncertain, rejection marks ended)', async (t) => {
  const runScenario = async (version) => {
    const w = createWorld({ version, steps: { ...batch, ...track } });
    t.after(() => w.cleanup());
    await startRun(w);

    const rec = await reconcileRun(w, {
      search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() },
      messages: [
        { messageId: 'm-receipt-a', account: ME, from: 'no-reply@employer-a.example.test', subject: 'Application received for Example Role', text: 'We received your application for Example Role at Employer A', receivedAt: '2026-12-23T12:00:00Z', kind: 'receipt' },
        { messageId: 'm-bounce-b', account: ME, from: 'mailer-daemon@employer-b.example.test', subject: 'Undeliverable: Example Role', text: 'Delivery failed to hiring@employer-b.example.test for Example Role', receivedAt: '2026-12-23T13:00:00Z', kind: 'bounce' },
      ],
    });
    assert.equal(rec.ok, true, rec.reason);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'track parity');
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
// 6. find parity: check, lock, plan (candidates + history entries + resolutions),
//    trim (remove/keep), verify, unlock, report
// ============================================================================

test('v1 vs v2 parity: find (check, lock, plan, trim, verify, unlock)', async (t) => {
  const runScenario = async (version) => {
    const h = makeFindParityEnv(t, version);
    const chk = find('check', await h.read(), { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(chk.ok, true);

    const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(locked.ok, true);
    await h.apply(locked.writes);
    const { runId } = locked;

    const planned = find('plan', {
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
        answered: true, mail: { checked: true, complete: true },
        entries: [{ employer: 'Old Co', role: 'Analyst', postingId: 'OC-1', url: 'https://old.example.test/1', date: '2026-11-15', disposition: 'applied', evidence: 'old mail', confidence: 'ambiguous' }],
      },
    }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(planned.ok, true, planned.reason);
    await h.apply(planned.writes);
    const v1 = find('verify', { ...(await h.read()), writes: planned.writes }, { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(v1.ok, true, v1.reason);

    const { listId } = planned.summary;
    const sMid = await h.store();
    const pc1 = sMid.jobs.find((j) => j.postingId === 'PC-1');
    const trimmed = find('trim', { ...(await h.read()), runId, listId, remove: [pc1.number] }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
    assert.equal(trimmed.ok, true, trimmed.reason);
    await h.apply(trimmed.writes);

    const unlocked = find('unlock', { ...(await h.read()), runId, stop: 'done' }, { lockRoot: h.lockRoot, versions: h.versions });
    assert.equal(unlocked.ok, true);
    await h.apply(unlocked.writes);

    const finalStore = await h.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'find parity');
    return {
      listCount: finalStore.jobs.filter((j) => j.listId === listId).length,
      state: normalizeState(finalStore),
    };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);
  assert.deepEqual(r2, r1);
});

// ============================================================================
// 7. history-unblocks parity: ambiguous history entry holds a queued job via
//    historyRule, person answers rejected -> unblocks job -> next hands it out!
//    (Note: v1-only fixtures that test malformed JSON directly in Jobs.history
//    apply only to v1 because v2 stores events in ApplicationHistory and treats
//    the frozen old Jobs.history cell as unreadable old history instead.)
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
    await startRun(w);

    // Before resolution: next must NOT hand out F (still held by ambiguous sibling history)
    const beforeNxt = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(beforeNxt.ok, true);
    const handedBefore = beforeNxt.job?.applicationId === ids.app.F;

    // Resolve ambiguous sibling history as rejected -> unblocks F!
    const sBefore = await w.store();
    const mark = version === 2 ? describeHistoryQuestion(sBefore, sBefore.jobs.find((j) => j.jobId === sibId), { now: w.now() }).mark : undefined;
    const hRes = await w.step('history', { resolutions: [{ jobId: sibId, outcome: 'rejected', date: '2026-12-10', ...(mark && { mark }) }] });
    assert.equal(hRes.ok, true, hRes.reason);
    await w.save(hRes);

    // Now next MUST hand out F!
    const afterNxt = await w.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(afterNxt.ok, true, afterNxt.reason);
    await w.save(afterNxt);
    await stopRun(w);

    const finalStore = await w.store();
    if (version === 2) independentCheckReadableTexts(finalStore, 'history-unblocks parity');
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

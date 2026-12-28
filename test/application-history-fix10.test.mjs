// Fix round 10 tests: simplified `hasCertainApplicationRecord` rule for site warnings
// (Tests 1–5 + planted-fault regression tests).
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { hasOpenSiteWarning, historyCovered, HISTORY_OUTCOMES, holders, MAIL_GAP, openHistory, RULED_OUT, unsettled } from '../skills/shared/lib/history.mjs';
import { buildHistoryMark, eventIdFor, formatHistoryRows, NOT_KEPT } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2 } from '../skills/shared/fixtures/records.mjs';

const ME = 'person@example.test';
const EMPTY_LIST = formatHistoryRows('', []);
const V2_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', APPLICATION_HISTORY_TAB];
const COVERED = { confirmed: true, confirmedNoPriorHistory: true, sources: [], from: '', to: '', gaps: [], undated: [] };
const CONFIRMED_MAIL = { confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: [MAIL_GAP], undated: [] };
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

function makeSoundRow(job, fields) {
  const base = {
    jobId: job.jobId,
    position: fields.position,
    date: fields.date ?? '2026-12-01',
    outcome: fields.outcome,
    confidence: fields.confidence ?? 'confirmed',
    source: fields.source ?? 'mail',
    postingMatch: fields.postingMatch ?? (job.postingId || job.url ? 'exact' : 'employerOnly'),
    role: fields.role ?? job.title ?? '',
    recordedAt: fields.recordedAt ?? NOW,
    replaces: fields.replaces ?? [],
    answerTo: fields.answerTo ?? '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

function makeEnv(t, { version = 2, change, covered = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `tapjob-fix10-v${version}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, 'project');
  const lockRoot = join(dir, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  mkdirSync(lockRoot, { recursive: true });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = version === 2 ? recordsV2() : records();
  all.Profile = all.Profile.filter((p) => !['lock', 'search', 'historyCoverage'].includes(p.key) && !p.key.startsWith('batch/') && !p.key.startsWith('coverage/') && !p.key.startsWith('run/'));
  all.Profile.push(SEARCH_SETTING);
  all.Profile.push({ key: 'historyCoverage', scope: '', source: 'person', updatedAt: NOW, value: JSON.stringify(covered ? COVERED : CONFIRMED_MAIL) });
  all.Jobs = [];
  all.Applications = [];
  if (version === 2) all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);
  const tabSet = Object.keys(tabsForVersion(version));
  const versions = version === 2 ? [1, 2] : [1];
  const services = createPracticeServices(all, { version });
  let clock = Date.parse(NOW);
  let seq = 9800;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 1000) => new Date(clock += ms).toISOString();
  const read = async () => ({
    root: project, binding, accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), tabs: (await readSnapshot(services, tabSet)).tabs,
    now: tick(),
  });
  const flattenOps = (w) => {
    const ops = [];
    for (const u of (w?.before ?? w?.writes?.before ?? [])) ops.push({ kind: 'cell', u });
    for (const a of (w?.appends ?? w?.writes?.appends ?? [])) {
      for (const rec of (a.records ?? [a.record])) ops.push({ kind: 'append', tab: a.tab, rec });
    }
    for (const u of (w?.updates ?? w?.writes?.updates ?? [])) ops.push({ kind: 'cell', u });
    return ops;
  };
  const applyOps = async (ops) => {
    for (const op of ops) {
      if (op.kind === 'cell') await services.sheet.updateCells([op.u]);
      else await services.sheet.appendRecords(op.tab, [op.rec]);
    }
  };
  const apply = async (w) => {
    if (!w) return;
    await applyOps(flattenOps(w));
  };
  const store = async () => loadStore(await readSnapshot(services, tabSet), { tabs: tabSet, versions });
  const findOpts = { project, lockOptions: { root: lockRoot }, versions, canApply: true };
  const runEnv = (now) => ({ now, lockRoot, versions });
  const startApply = async () => {
    const runId = newId();
    const inp = await read();
    const res = runMod.start({ ...inp, runId }, runEnv(inp.now));
    assert.equal(res.ok, true, `startApply failed: ${res.reason}`);
    await apply(res);
    return runId;
  };
  const stopApply = async (runId) => {
    const s1 = await read();
    const r1 = runMod.stop({ ...s1, runId }, runEnv(s1.now));
    assert.equal(r1.ok, true, `stopApply failed: ${r1.reason}`);
    await apply(r1);
    const s2 = await read();
    const r2 = runMod.stopped({ ...s2, runId }, runEnv(s2.now));
    assert.equal(r2.ok, true, `stopped failed: ${r2.reason}`);
  };
  const setCovered = async () => {
    const snap = await readSnapshot(services, tabSet);
    const pRows = snap.tabs.Profile.pages[0].values;
    const pHdr = pRows[0];
    const hcRowIdx = pRows.findIndex((r, i) => i > 0 && r[pHdr.indexOf('key')] === 'historyCoverage');
    await services.sheet.updateCells([{ tab: 'Profile', row: hcRowIdx + 1, column: pHdr.indexOf('value'), value: JSON.stringify(COVERED) }]);
  };
  return { version, tabSet, versions, services, project, lockRoot, binding, read, apply, flattenOps, applyOps, store, tick, newId, findOpts, runEnv, startApply, stopApply, setCovered };
}

function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

// Check five-way agreement across check.historyQuestion, check.approval,
// batch.offer, statusScreen, and find.report when lock is free.
async function checkAgreement(env, openListId, label, { checkOffer = true } = {}) {
  const snap = await readSnapshot(env.services, env.tabSet);
  const accounts = await env.services.mail.accounts();
  const file = await env.services.sheet.fileMetadata();
  const baseRead = () => ({ root: env.project, binding: env.binding, accounts, file, tabs: snap.tabs, now: env.tick() });

  const chk = find('check', baseRead(), env.findOpts);
  assert.equal(chk.ok, true, `${label}: check failed: ${chk.reason}`);
  const asked = chk.historyQuestion?.unsettled ?? [];
  const asksSomething = asked.length > 0;
  const st = loadStore(snap, { tabs: env.tabSet, versions: env.versions });
  const isMailOnly = st.profile.historyCoverage?.confirmed === true
    && Array.isArray(st.profile.historyCoverage?.gaps)
    && st.profile.historyCoverage.gaps.length === 1
    && st.profile.historyCoverage.gaps[0] === MAIL_GAP;

  const rep = find('report', baseRead(), env.findOpts);
  assert.equal(rep.ok, true, `${label}: report failed: ${rep.reason}`);

  const stInp = baseRead();
  const stOut = statusScreen({
    view: 'summary', now: stInp.now, binding: stInp.binding, accounts: stInp.accounts, file: stInp.file, tabs: stInp.tabs,
  }, { lockRoot: env.lockRoot, versions: env.versions });
  assert.equal(stOut.blocked, false, `${label}: status blocked: ${stOut.text}`);

  if (isMailOnly) {
    assert.equal(/Finish the history check/.test(chk.approval.first), !asksSomething, `${label}: check.approval disagrees (asksSomething=${asksSomething}, first=${chk.approval.first})`);
    assert.match(rep.screen, /finish my history check/i, `${label}: the report should direct the agent to finish the mail check`);
    assert.doesNotMatch(rep.screen, /Answer the questions about your earlier applications/, label);
    assert.equal(/finish my history check/i.test(stOut.text), !asksSomething, `${label}: statusScreen disagrees (asksSomething=${asksSomething})`);

    if (checkOffer) {
      const rId = await env.startApply();
      const offInp = await env.read();
      const off = batch.offer({ ...offInp, runId: rId, listId: openListId }, env.runEnv(offInp.now));
      assert.equal(off.ok, false, label);
      assert.equal(off.finish === 'historyCheck', !asksSomething, `${label}: batch.offer disagrees (asksSomething=${asksSomething}, finish=${off.finish})`);
      await env.stopApply(rId);
    }
  }
  return { chk, asked, asksSomething, store: st };
}

// Rule oracle for whether a v2 job MUST be asked about in `check.historyQuestion`:
// whole + no unsettled + current certain application record (outcome !== 'notApplied') -> no site-warning question.
function expectedAskedForJob(store, jobId, now) {
  const job = store.jobs.find((j) => j.jobId === jobId);
  const info = store.historyIntegrity?.get(jobId);
  if (!info || !info.whole) return true;
  const covered = historyCovered(store.profile);
  if (!covered && job.history.some(unsettled)) return true;
  if (covered && store.jobs.some((j) => j.selected && !j.dismissed && j.verification !== 'closed' && holders(store, store.jobs, j, now).some((h) => h.jobId === jobId))) {
    return true;
  }
  const hasWarn = store.applications.some((app) => app.jobId === jobId && hasOpenSiteWarning(app, { version: 2 }));
  if (!hasWarn) return false;
  if (job.history.some(unsettled)) return true;
  const hasCertainApp = (info.currentRows ?? []).some((r) => HISTORY_OUTCOMES.includes(r.outcome)
    && r.outcome !== 'uncertain'
    && r.outcome !== 'notApplied'
    && r.confidence !== 'ambiguous'
    && r.confidence !== NOT_KEPT);
  return !hasCertainApp;
}

// ============================================================================
// Test 1 (fix10): park(history), "applied", later park(history), check ->
// no question; all places agree; job never offered/handed out; volunteered
// "rejected" still works through the returned question.
// ============================================================================

test('T1 (fix10): park(history), applied, later park(history) gives no question (both writers); job held; volunteered rejected still works', async (t) => {
  const openListId = ids.make(9811);
  for (const writer of ['batch.history', 'find.plan']) {
    const label = `T1 writer=${writer}`;
    const env = makeEnv(t, {
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'AppliedTwice Co', employerKey: 'appliedtwice-co', title: 'Support Engineer',
          postingId: 'AT-1', url: 'https://at.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const jOpen = jobRecord('A', {
          jobId: ids.job.A, employer: 'CleanOpen Co', employerKey: 'cleanopen-co', title: 'Support Engineer',
          postingId: 'CO-1', url: 'https://co.example.test/1', listId: openListId, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF, jOpen];
        all.Applications = [applicationRecord('F', 'queued', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
          evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
        })];
      },
    });

    // 1. park(history)
    const r1 = await env.startApply();
    const p1 = await env.read();
    await env.apply(batch.park({ ...p1, runId: r1, applicationIds: [ids.app.F], blocker: 'history', nextAction: 'First warning' }, env.runEnv(p1.now)));
    await env.stopApply(r1);

    const before = await checkAgreement(env, openListId, `${label} before`);
    const q1 = before.asked.find((x) => x.jobId === ids.job.F);
    assert.ok(q1?.mark, `${label}: must ask before answer`);

    // 2. Answer "applied" through writer
    if (writer === 'batch.history') {
      const r2 = await env.startApply();
      const h2 = await env.read();
      const ans = batch.history({ ...h2, runId: r2, resolutions: [{ jobId: ids.job.F, outcome: 'applied', date: '2026-12-20', mark: q1.mark }] }, env.runEnv(h2.now));
      assert.equal(ans.ok, true, ans.reason);
      await env.apply(ans);
      await env.stopApply(r2);
    } else {
      const lk = find('lock', await env.read(), env.findOpts);
      await env.apply(lk.writes);
      const pl = find('plan', {
        ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
        history: { resolutions: [{ jobId: ids.job.F, outcome: 'applied', date: '2026-12-20', mark: q1.mark }] }, passes: [],
      }, env.findOpts);
      assert.equal(pl.ok, true, pl.reason);
      await env.apply(pl.writes);
      await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
    }

    // 3. A later park(history)
    const r3 = await env.startApply();
    const p3 = await env.read();
    await env.apply(batch.park({ ...p3, runId: r3, applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Second warning' }, env.runEnv(p3.now)));
    await env.stopApply(r3);

    // 4. check: NO question, all 5 places agree, "finish my history check" offered!
    const after = await checkAgreement(env, openListId, `${label} after second park`);
    assert.deepEqual(after.asked, [], `${label}: must ask nothing after applied + later park(history)`);

    // 5. Even when covered, F is never offered or handed out (Away or Here).
    await env.setCovered();
    const covChk = find('check', await env.read(), env.findOpts);
    assert.equal(covChk.historyQuestion, null, label);
    assert.equal(covChk.approval.ok, true, label);
    assert.equal(covChk.approval.jobs.some((j) => j.url === 'https://at.example.test/1'), false, `${label}: F must never be in approval.jobs`);
    const r4 = await env.startApply();
    for (const mode of ['away', 'here']) {
      const nInp = await env.read();
      const nxt = batch.next({ ...nInp, runId: r4, mode }, env.runEnv(nInp.now));
      assert.equal(nxt.ok, true, nxt.reason);
      assert.notEqual(nxt.job?.jobId, ids.job.F, `${label} mode=${mode}: F must never be handed out`);
    }

    // 6. Volunteered "rejected" without mark returns question with mark, and sending with that mark saves it!
    const v1 = await env.read();
    const volRefused = batch.history({ ...v1, runId: r4, resolutions: [{ jobId: ids.job.F, outcome: 'rejected', date: '2026-12-22' }] }, env.runEnv(v1.now));
    assert.equal(volRefused.ok, false, `${label}: volunteered answer without mark must return STALE_MARK with ask`);
    assert.equal(volRefused.code, 'STALE_MARK', label);
    const retQ = volRefused.ask?.find((x) => x.jobId === ids.job.F);
    assert.ok(retQ?.mark, `${label}: returned question must carry mark`);
    const v2 = await env.read();
    const volSaved = batch.history({ ...v2, runId: r4, resolutions: [{ jobId: ids.job.F, outcome: 'rejected', date: '2026-12-22', mark: retQ.mark }] }, env.runEnv(v2.now));
    assert.equal(volSaved.ok, true, `${label}: volunteered rejected with returned mark must succeed: ${volSaved.reason}`);
    await env.apply(volSaved);
    await env.stopApply(r4);

    const finalStore = await env.store();
    const finalJob = finalStore.jobs.find((j) => j.jobId === ids.job.F);
    assert.equal(openHistory(finalJob), false, `${label}: volunteered rejected must end open application`);
    assert.ok(finalJob.history.some((h) => h.outcome === 'rejected'), label);
    assert.equal(find('check', await env.read(), env.findOpts).historyQuestion, null, `${label}: still no question after volunteered rejected`);
  }
});

// ============================================================================
// Test 2 (fix10): park(history), "notApplied" saved only up to denial in
// evidence, stop, new run: question asked; applied/rejected/withdrawn each end
// it after one answer with no rows added by a repeat; notApplied ends & releases.
// ============================================================================

test('T2 (fix10): cut notApplied (denial in evidence, blocker still standing) asks; applied/rejected/withdrawn end it with idempotent repeat; notApplied releases', async (t) => {
  const openListId = ids.make(9821);
  for (const writer of ['batch.history', 'find.plan']) {
    for (const outcome of ['applied', 'rejected', 'withdrawn', 'notApplied']) {
      const label = `T2 writer=${writer} outcome=${outcome}`;
      const env = makeEnv(t, {
        covered: outcome === 'notApplied',
        change(all) {
          all.Profile.push({
            key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
            value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
          });
          const jF = jobRecord('F', {
            jobId: ids.job.F, employer: 'HalfDenial Co', employerKey: 'halfdenial-co', title: 'Support Engineer',
            postingId: 'HD-1', url: 'https://hd.example.test/1', listId: ids.list, number: 1, selected: true,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          });
          const jOpen = jobRecord('A', {
            jobId: ids.job.A, employer: 'CleanOpen Co', employerKey: 'cleanopen-co', title: 'Support Engineer',
            postingId: 'CO-2', url: 'https://co2.example.test/1', listId: openListId, number: 1, selected: true,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          });
          all.Jobs = [jF, jOpen];
          all.Applications = [applicationRecord('F', 'queued', {
            applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
            evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
          })];
        },
      });

      // park(history)
      const r1 = await env.startApply();
      const p1 = await env.read();
      await env.apply(batch.park({ ...p1, runId: r1, applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site warning' }, env.runEnv(p1.now)));
      const m1 = buildHistoryMark(await env.store(), (await env.store()).jobs.find((j) => j.jobId === ids.job.F), { now: env.tick() });

      // "notApplied" saved ONLY up to the denial in evidence (before blockers clears!), then stop.
      const h1 = await env.read();
      const na = batch.history({ ...h1, runId: r1, resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: m1 }] }, env.runEnv(h1.now));
      assert.equal(na.ok, true, na.reason);
      const snap = await readSnapshot(env.services, V2_TABS);
      const hdr = snap.tabs.Applications.pages[0].values[0];
      const evCol = hdr.indexOf('evidence');
      const evCell = na.updates.find((u) => u.tab === 'Applications' && u.column === evCol);
      assert.ok(evCell, `${label}: notApplied must write evidence denial cell`);
      await env.services.sheet.updateCells([evCell]);
      await env.stopApply(r1);

      // New run: check MUST ask the question!
      const mid = await checkAgreement(env, openListId, `${label} mid`);
      const q = mid.asked.find((x) => x.jobId === ids.job.F);
      assert.ok(q?.mark, `${label}: standing blocker with denial in evidence must still ask`);

      // Answer with `outcome` through `writer` (using fresh mark `q.mark`, matching what a new run sees from `check`).
      const sendAnswer = async (mark) => {
        const resObj = { jobId: ids.job.F, outcome, ...(outcome !== 'notApplied' && { date: '2026-12-20' }), mark };
        if (writer === 'batch.history') {
          const r = await env.startApply();
          const inp = await env.read();
          const res = batch.history({ ...inp, runId: r, resolutions: [resObj] }, env.runEnv(inp.now));
          assert.equal(res.ok, true, `${label}: ${res.reason}`);
          const addedRows = (res.appends ?? []).filter((a) => a.tab === APPLICATION_HISTORY_TAB).length;
          await env.apply(res);
          await env.stopApply(r);
          return addedRows;
        }
        const lk = find('lock', await env.read(), env.findOpts);
        await env.apply(lk.writes);
        const mailArg = outcome === 'notApplied' ? { mail: { checked: true, complete: true } } : {};
        const pl = find('plan', {
          ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: { ...mailArg, resolutions: [resObj] }, passes: [],
        }, env.findOpts);
        assert.equal(pl.ok, true, `${label}: ${pl.reason}`);
        const addedRows = (pl.writes.appends ?? []).filter((a) => a.tab === APPLICATION_HISTORY_TAB).reduce((n, a) => n + (a.records ?? [a.record]).length, 0);
        await env.apply(pl.writes);
        await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
        return addedRows;
      };

      const usedMark = outcome === 'notApplied' ? m1 : q.mark;
      const firstAdded = await sendAnswer(usedMark);
      const after1 = await checkAgreement(env, openListId, `${label} after answer`);
      assert.deepEqual(after1.asked, [], `${label}: one answer must end the question`);

      if (outcome === 'notApplied') {
        assert.equal(after1.store.applications[0].state, 'queued', `${label}: notApplied must release row to queued`);
        assert.deepEqual(after1.store.applications[0].blockers, [], label);
      } else {
        assert.ok(firstAdded >= 1, `${label}: first answer writes history row`);
        const rowsBeforeRepeat = after1.store.applicationHistory.length;
        const repeatAdded = await sendAnswer(usedMark);
        assert.equal(repeatAdded, 0, `${label}: repeat of same answer must add NO rows`);
        assert.equal((await env.store()).applicationHistory.length, rowsBeforeRepeat, label);
      }
    }
  }
});

// ============================================================================
// Test 3 (fix10): A repair answered "notApplied", cut before the denial:
// still asks (a notApplied row never ends a site warning); repeated answer
// completes it.
// ============================================================================

test('T3 (fix10): repair answered notApplied cut before denial still asks (notApplied row never counts as certain application); repeat completes it', async (t) => {
  const openListId = ids.make(9831);
  for (const writer of ['batch.history', 'find.plan']) {
    const label = `T3 writer=${writer}`;
    const env = makeEnv(t, {
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'RepairCut Co', employerKey: 'repaircut-co', title: 'Support Engineer',
          postingId: 'RC-1', url: 'https://rc.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [],
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        });
        // Missing row in ApplicationHistory -> job is not whole (needs repair) AND has an open site warning.
        const missingRow = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' });
        jF.historyRows = formatHistoryRows('', [missingRow]);
        const jOpen = jobRecord('A', {
          jobId: ids.job.A, employer: 'CleanOpen Co', employerKey: 'cleanopen-co', title: 'Support Engineer',
          postingId: 'CO-3', url: 'https://co3.example.test/1', listId: openListId, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF, jOpen];
        all.Applications = [applicationRecord('F', 'parked', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: ['history'], nextAction: 'Site warning',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' },
          ],
        })];
      },
    });

    const before = await checkAgreement(env, openListId, `${label} before`);
    const q = before.asked.find((x) => x.jobId === ids.job.F);
    assert.ok(q?.mark && q.repair === true, `${label}: must ask repair question with mark`);

    // Answer "notApplied", apply ONLY `before` (historyRows) + `appends` (notApplied row) — cut BEFORE the denial in Applications!
    const runAns = async (cutBeforeDenial) => {
      if (writer === 'batch.history') {
        const r = await env.startApply();
        const inp = await env.read();
        const res = batch.history({ ...inp, runId: r, resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: q.mark }] }, env.runEnv(inp.now));
        assert.equal(res.ok, true, `${label}: ${res.reason}`);
        if (cutBeforeDenial) await env.apply({ before: res.before, appends: res.appends });
        else await env.apply(res);
        await env.stopApply(r);
      } else {
        const lk = find('lock', await env.read(), env.findOpts);
        await env.apply(lk.writes);
        const pl = find('plan', {
          ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: q.mark }] }, passes: [],
        }, env.findOpts);
        assert.equal(pl.ok, true, `${label}: ${pl.reason}`);
        if (cutBeforeDenial) await env.apply({ before: pl.writes.before, appends: pl.writes.appends });
        else await env.apply(pl.writes);
        await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
      }
    };

    await runAns(true);
    const stMid = await env.store();
    assert.equal(stMid.historyIntegrity.get(ids.job.F).whole, true, `${label}: job is now whole with notApplied row`);
    assert.ok(stMid.applicationHistory.some((r) => r.outcome === 'notApplied'), `${label}: notApplied row landed`);

    // MUST STILL ASK because `notApplied` row never ends a site warning!
    const mid = await checkAgreement(env, openListId, `${label} cut before denial`);
    assert.ok(mid.asked.some((x) => x.jobId === ids.job.F), `${label}: must still ask while denial has not landed`);

    // Repeating the original answer completes the denial and lifts `history` blocker -> no question!
    await runAns(false);
    const after = await checkAgreement(env, openListId, `${label} after repeat`);
    assert.deepEqual(after.asked, [], `${label}: repeated answer must end the question`);
    assert.equal(after.store.applications[0].blockers.includes('history'), false, `${label}: history blocker must be lifted`);
  }
});

// ============================================================================
// Test 4 (fix10, REPLACED): Certain record from the mail (open and ended),
// before or after the warning, both writers: no question, all 5 places agree,
// "finish my history check" offered, job and twin posting never offered or
// handed out; side by side with version 1.
// ============================================================================

test('T4 (fix10): certain mail record (open and ended, before or after warning) ends question, agrees everywhere, holds job and twin posting, side by side with v1', async (t) => {
  const openListId = ids.make(9841);
  const twinJobId = ids.make(9842);
  const twinAppId = ids.make(9843);

  for (const mailOutcome of ['applied', 'rejected']) {
    for (const order of ['mailBeforeWarning', 'warningBeforeMail']) {
      const results = {};
      for (const version of [1, 2]) {
        const label = `T4 v${version} mail=${mailOutcome} order=${order}`;
        const env = makeEnv(t, {
          version,
          change(all) {
            all.Profile.push({
              key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
              value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1'], [twinJobId, 'r2']] }, count: 2, ready: true }),
            });
            const jF = jobRecord('F', {
              jobId: ids.job.F, employer: 'MailWarn Co', employerKey: 'mailwarn-co', title: 'Support Engineer',
              postingId: 'MW-1', url: 'https://mw.example.test/1', listId: ids.list, number: 1, selected: true,
              history: order === 'mailBeforeWarning' ? [{ source: 'mail', date: '2026-11-15', outcome: mailOutcome, confidence: 'confirmed' }] : [],
              ...(version === 2 ? { historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY } : {}),
            });
            const jTwin = jobRecord('G', {
              jobId: twinJobId, employer: 'MailWarn Co', employerKey: 'mailwarn-co', title: 'Support Engineer',
              postingId: 'MW-1', url: 'https://mw.example.test/1', listId: openListId, number: 1, selected: true,
              history: [],
              ...(version === 2 ? { historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY } : {}),
            });
            const jOpen = jobRecord('A', {
              jobId: ids.job.A, employer: 'OtherClean Co', employerKey: 'otherclean-co', title: 'Support Engineer',
              postingId: 'OC-4', url: 'https://oc4.example.test/1', listId: openListId, number: 2, selected: true,
              history: [],
              ...(version === 2 ? { historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY } : {}),
            });
            if (version === 2 && order === 'mailBeforeWarning') {
              const mailRow = makeSoundRow(jF, { position: 1, date: '2026-11-15', outcome: mailOutcome, confidence: 'confirmed', source: 'mail' });
              jF.historyRows = formatHistoryRows('', [mailRow]);
              all.ApplicationHistory = [mailRow];
            }
            all.Jobs = [jF, jTwin, jOpen];
            all.Applications = [
              applicationRecord('F', 'queued', {
                applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
                evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
              }),
              applicationRecord('G', 'queued', {
                applicationId: twinAppId, jobId: twinJobId, batchId: ids.batch, blockers: [], nextAction: '',
                evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jTwin.title, url: jTwin.url }],
              }),
            ];
          },
        });

        // Site warning via batch.park
        const r1 = await env.startApply();
        const p1 = await env.read();
        await env.apply(batch.park({ ...p1, runId: r1, applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site warning' }, env.runEnv(p1.now)));
        await env.stopApply(r1);

        if (order === 'warningBeforeMail') {
          // Record mail evidence via find('plan')
          const lk = find('lock', await env.read(), env.findOpts);
          await env.apply(lk.writes);
          const pl = find('plan', {
            ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
            history: { entries: [{ employer: 'MailWarn Co', postingId: 'MW-1', url: 'https://mw.example.test/1', evidence: 'mail', date: '2026-11-15', disposition: mailOutcome, confidence: 'confirmed' }] }, passes: [],
          }, env.findOpts);
          assert.equal(pl.ok, true, `${label}: ${pl.reason}`);
          await env.apply(pl.writes);
          await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
        }

        // Five-way agreement while only MAIL_GAP is open: NO question, "finish my history check" offered!
        const agreed = await checkAgreement(env, openListId, `${label} mailOnly`);
        assert.deepEqual(agreed.asked, [], `${label}: certain mail record must end site-warning question`);

        // When coverage is confirmed: neither F nor its twin posting is in approval.jobs or handed out by next!
        await env.setCovered();
        const covChk = find('check', await env.read(), env.findOpts);
        assert.equal(covChk.historyQuestion, null, label);
        assert.equal(covChk.approval.ok, true, label);
        assert.equal(covChk.approval.jobs.some((j) => j.url === 'https://mw.example.test/1'), false, `${label}: F and twin posting must never appear in approval.jobs`);
        assert.equal(covChk.approval.jobs.some((j) => j.url === 'https://oc4.example.test/1'), true, `${label}: clean job must still be approvable`);

        const r2 = await env.startApply();
        const handed = [];
        for (const mode of ['away', 'here']) {
          const nInp = await env.read();
          const nxt = batch.next({ ...nInp, runId: r2, mode }, env.runEnv(nInp.now));
          assert.equal(nxt.ok, true, nxt.reason);
          handed.push({ mode, jobId: nxt.job?.jobId ?? null });
        }
        await env.stopApply(r2);
        // On v2 neither F nor twin is handed out by next; on v1 F is parked with history so never handed out by next.
        assert.equal(handed.some((h) => h.jobId === ids.job.F), false, `${label}: F never handed out`);
        if (version === 2) {
          assert.equal(handed.some((h) => h.jobId === twinJobId), false, `${label}: v2 twin posting never handed out`);
        }

        results[version] = {
          askedCount: agreed.asked.length,
          approvalUrls: covChk.approval.jobs.map((j) => j.url),
          historyQuestionCovered: covChk.historyQuestion,
        };
      }
      assert.deepEqual(results[2], results[1], `v1 and v2 must agree on question and approval for mail=${mailOutcome} order=${order}`);
    }
  }
});

// ============================================================================
// Test 5 (fix10, REPLACED): Random test with the simplified rule, including
// mail records (certain open, certain ended, doubtful/ambiguous) among moves,
// verifying exact rule oracle, complete answers always ending questions, and
// 5-way agreement across check/approval/offer/status/report in under 30s.
// ============================================================================

test('T5 (fix10): 200 random sequences over park(history), mail evidence, all four answers through both writers, repeats, cuts, and new runs', async (t) => {
  const SEEDS = 200;
  const openListId = ids.make(9901);
  const outcomes = ['applied', 'rejected', 'withdrawn', 'notApplied'];
  const writers = ['batch.history', 'find.plan'];

  const seenStartKinds = new Set();
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const rng = makeRng(20000 + seed);
    const startKind = pick(rng, ['clean', 'legacy', 'damaged', 'ambiguous', 'mailApplied', 'mailEnded']);
    seenStartKinds.add(startKind);
    const startCovered = rng() < 0.35;
    const log = [`seed=${seed} start=${startKind} covered=${startCovered}`];
    const env = makeEnv(t, {
      covered: startCovered,
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'RandWarn Co', employerKey: 'randwarn-co', title: 'Support Engineer',
          postingId: `RW-${seed}`, url: `https://rw.example.test/${seed}`, listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const jOpen = jobRecord('A', {
          jobId: ids.job.A, employer: 'OpenClean Co', employerKey: 'openclean-co', title: 'Support Engineer',
          postingId: `OC-${seed}`, url: `https://oc.example.test/${seed}`, listId: openListId, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        if (startKind === 'damaged') {
          const ghost = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' });
          jF.historyRows = formatHistoryRows('', [ghost]);
          jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
        } else if (startKind === 'ambiguous') {
          const amb = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'ambiguous' });
          jF.historyRows = formatHistoryRows('', [amb]);
          jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
          all.ApplicationHistory = [amb];
        } else if (startKind === 'mailApplied' || startKind === 'mailEnded') {
          const row = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: startKind === 'mailApplied' ? 'applied' : 'rejected', confidence: 'confirmed', source: 'mail' });
          jF.historyRows = formatHistoryRows('', [row]);
          jF.applicationStatus = startKind === 'mailApplied' ? APPLICATION_STATUS.APPLIED : APPLICATION_STATUS.ENDED;
          all.ApplicationHistory = [row];
        }
        all.Jobs = [jF, jOpen];
        all.Applications = [applicationRecord('F', startKind === 'legacy' ? 'parked' : 'queued', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: startKind === 'legacy' ? ['history'] : [],
          nextAction: startKind === 'legacy' ? 'Legacy site warning' : '',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
        })];
      },
    });

    const assertOracleAndAgreement = async (tag, { checkOffer = false } = {}) => {
      const res = await checkAgreement(env, openListId, `${log.join(' -> ')} [${tag}]`, { checkOffer });
      const wantAsked = expectedAskedForJob(res.store, ids.job.F, env.tick(0));
      const gotAsked = res.asked.some((x) => x.jobId === ids.job.F);
      assert.equal(gotAsked, wantAsked, `Oracle mismatch (${tag}): gotAsked=${gotAsked} wantAsked=${wantAsked}\n${log.join(' -> ')}`);
      return res;
    };

    let lastAnswer = null;
    const steps = 6;
    for (let step = 0; step < steps; step += 1) {
      const { asked } = await assertOracleAndAgreement(`pre ${step}`);
      const qF = asked.find((x) => x.jobId === ids.job.F);
      const roll = rng();

      if (step === 0 && !qF && rng() < 0.7) {
        const rId = await env.startApply();
        const pInp = await env.read();
        const pk = batch.park({ ...pInp, runId: rId, applicationIds: [ids.app.F], blocker: 'history', nextAction: `Warning step ${step}` }, env.runEnv(pInp.now));
        assert.equal(pk.ok, true, pk.reason);
        const ops = env.flattenOps(pk);
        const cut = rng() < 0.25 && ops.length > 1 ? 1 + Math.floor(rng() * (ops.length - 1)) : ops.length;
        await env.applyOps(ops.slice(0, cut));
        await env.stopApply(rId);
        log.push(`park(${cut}/${ops.length})`);
      } else if (roll < 0.22) {
        // Add mail evidence (certain open, certain ended, or doubtful/ambiguous) via find.plan (complete or cut).
        const mailKind = pick(rng, [
          { disposition: 'applied', confidence: 'confirmed', date: `2026-11-${String(10 + step).padStart(2, '0')}` },
          { disposition: 'rejected', confidence: 'confirmed', date: `2026-11-${String(10 + step).padStart(2, '0')}` },
          { disposition: 'applied', confidence: 'ambiguous', date: `2026-11-${String(10 + step).padStart(2, '0')}` },
        ]);
        const lk = find('lock', await env.read(), env.findOpts);
        assert.equal(lk.ok, true, lk.reason);
        await env.apply(lk.writes);
        const stNow = await env.store();
        const mailArg = stNow.profile.historyCoverage?.gaps?.includes(MAIL_GAP) ? {} : { mail: { checked: true, complete: true } };
        const pl = find('plan', {
          ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: { ...mailArg, entries: [{ employer: 'RandWarn Co', postingId: `RW-${seed}`, url: `https://rw.example.test/${seed}`, evidence: 'mail', ...mailKind }] }, passes: [],
        }, env.findOpts);
        if (pl.ok) {
          const ops = env.flattenOps(pl.writes);
          const cut = rng() < 0.25 && ops.length > 1 ? 1 + Math.floor(rng() * (ops.length - 1)) : ops.length;
          await env.applyOps(ops.slice(0, cut));
          log.push(`mail(${mailKind.disposition},${mailKind.confidence},${cut}/${ops.length})`);
        } else {
          log.push('mail(refused)');
        }
        await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
      } else if (roll < 0.42 || (!qF && !lastAnswer)) {
        const rId = await env.startApply();
        const pInp = await env.read();
        const pk = batch.park({ ...pInp, runId: rId, applicationIds: [ids.app.F], blocker: 'history', nextAction: `Warning step ${step}` }, env.runEnv(pInp.now));
        if (pk.ok) {
          const ops = env.flattenOps(pk);
          const cut = rng() < 0.25 && ops.length > 1 ? 1 + Math.floor(rng() * (ops.length - 1)) : ops.length;
          await env.applyOps(ops.slice(0, cut));
          log.push(`park(${cut}/${ops.length})`);
        } else {
          log.push('park(refused)');
        }
        await env.stopApply(rId);
      } else if (lastAnswer && roll < 0.58) {
        const writer = pick(rng, writers);
        const complete = rng() < 0.65;
        const { outcome, mark, date } = lastAnswer;
        let answered = false;
        let opsLen = 0;
        let cut = 0;
        if (writer === 'batch.history') {
          const rId = await env.startApply();
          const hInp = await env.read();
          const res = batch.history({ ...hInp, runId: rId, resolutions: [{ jobId: ids.job.F, outcome, date, mark }] }, env.runEnv(hInp.now));
          if (res.ok) {
            const ops = env.flattenOps(res);
            opsLen = ops.length;
            cut = complete || opsLen <= 1 ? opsLen : 1 + Math.floor(rng() * (opsLen - 1));
            await env.applyOps(ops.slice(0, cut));
            answered = true;
          }
          await env.stopApply(rId);
        } else {
          const lk = find('lock', await env.read(), env.findOpts);
          assert.equal(lk.ok, true, lk.reason);
          await env.apply(lk.writes);
          const stNow = await env.store();
          const mailArg = stNow.profile.historyCoverage?.gaps?.includes(MAIL_GAP) ? {} : { mail: { checked: true, complete: true } };
          const pl = find('plan', {
            ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
            history: { ...mailArg, resolutions: [{ jobId: ids.job.F, outcome, date, mark }] }, passes: [],
          }, env.findOpts);
          if (pl.ok) {
            const ops = env.flattenOps(pl.writes);
            opsLen = ops.length;
            cut = complete || opsLen <= 1 ? opsLen : 1 + Math.floor(rng() * (opsLen - 1));
            await env.applyOps(ops.slice(0, cut));
            answered = true;
          }
          await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
        }
        log.push(`repeat(${outcome},${writer},${answered ? `${cut}/${opsLen}` : 'refused'})`);
        if (answered && cut === opsLen) {
          const after = await assertOracleAndAgreement('after complete repeat', { checkOffer: true });
          assert.equal(after.asked.some((x) => x.jobId === ids.job.F), false, `COMPLETE repeat left question open:\n${log.join(' -> ')}`);
        }
      } else if (qF) {
        const outcome = pick(rng, outcomes);
        const writer = pick(rng, writers);
        const complete = rng() < 0.65;
        const date = '2026-12-20';
        const mark = qF.mark;
        let opsLen = 0;
        let cut = 0;
        if (writer === 'batch.history') {
          const rId = await env.startApply();
          const hInp = await env.read();
          const res = batch.history({ ...hInp, runId: rId, resolutions: [{ jobId: ids.job.F, outcome, date, mark }] }, env.runEnv(hInp.now));
          assert.equal(res.ok, true, `${log.join(' -> ')}: batch.history(${outcome}) refused: ${res.reason}`);
          const ops = env.flattenOps(res);
          opsLen = ops.length;
          cut = complete || opsLen <= 1 ? opsLen : 1 + Math.floor(rng() * (opsLen - 1));
          await env.applyOps(ops.slice(0, cut));
          await env.stopApply(rId);
        } else {
          const lk = find('lock', await env.read(), env.findOpts);
          assert.equal(lk.ok, true, lk.reason);
          await env.apply(lk.writes);
          const stNow = await env.store();
          const mailArg = stNow.profile.historyCoverage?.gaps?.includes(MAIL_GAP) ? {} : { mail: { checked: true, complete: true } };
          const pl = find('plan', {
            ...(await env.read()), runId: lk.runId, width: 'everything', sources: ['careers'], candidates: [],
            history: { ...mailArg, resolutions: [{ jobId: ids.job.F, outcome, date, mark }] }, passes: [],
          }, env.findOpts);
          assert.equal(pl.ok, true, `${log.join(' -> ')}: find.plan(${outcome}) refused: ${pl.reason}`);
          const ops = env.flattenOps(pl.writes);
          opsLen = ops.length;
          cut = complete || opsLen <= 1 ? opsLen : 1 + Math.floor(rng() * (opsLen - 1));
          await env.applyOps(ops.slice(0, cut));
          await env.apply(find('unlock', { ...(await env.read()), runId: lk.runId, stop: 'done' }, env.findOpts).writes);
        }
        lastAnswer = { outcome, mark, date };
        log.push(`answer(${outcome},${writer},${cut}/${opsLen})`);
        if (cut === opsLen) {
          const after = await assertOracleAndAgreement('after complete answer', { checkOffer: true });
          assert.equal(after.asked.some((x) => x.jobId === ids.job.F), false, `COMPLETE answer left question open:\n${log.join(' -> ')}`);
        }
      }
    }

    await assertOracleAndAgreement('end', { checkOffer: true });
  }
  assert.equal(seenStartKinds.size, 6, `all 6 starting states must occur, saw: ${[...seenStartKinds].join(', ')}`);
});

// ============================================================================
// Planted-fault regression tests (fix10):
// (a) `next` stops a parked row for its history in Here mode;
// (b) `next` stops a parked row for its history when a siteBlock or mailLimit
//     has ended instead of releasing/handing it out.
// (Note: planted fault (c) "a notApplied row counts as a certain application"
//  is directly covered by T3 above.)
// ============================================================================

test('T6 (fix10): planted-fault guards for v2 next on parked rows in Here mode and when siteBlock or mailLimit has ended', async (t) => {
  // (a) Parked row (signIn) eligible to be handed out in Here mode, now ruled out by history -> next parks with historyRule and does NOT hand it out.
  {
    const env = makeEnv(t, {
      covered: true,
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'here', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'HereHist Co', employerKey: 'herehist-co', title: 'Support Engineer',
          postingId: 'HH-1', url: 'https://hh.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [],
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const appRow = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
        jF.historyRows = formatHistoryRows('', [appRow]);
        all.ApplicationHistory = [appRow];
        all.Jobs = [jF];
        all.Applications = [applicationRecord('F', 'parked', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: ['signIn'], nextAction: 'Sign in to continue',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
        })];
      },
    });
    const r = await env.startApply();
    const nInp = await env.read();
    const nxt = batch.next({ ...nInp, runId: r, mode: 'here', applicationId: ids.app.F }, env.runEnv(nInp.now));
    assert.equal(nxt.ok, true, nxt.reason);
    assert.equal(nxt.job, undefined, 'Here mode must NOT hand out a parked row ruled out by history');
    assert.equal(nxt.done, true);
    await env.apply(nxt);
    await env.stopApply(r);
    const appAfter = (await env.store()).applications[0];
    assert.equal(appAfter.state, 'parked');
    assert.ok(appAfter.blockers.includes('historyRule'), 'Here mode must add historyRule blocker');
  }

  // (b) Parked row whose siteBlock or mailLimit has ended, now ruled out by history -> next parks with historyRule and does NOT queue or hand it out.
  for (const expiredBlocker of ['siteBlock', 'mailLimit']) {
    const env = makeEnv(t, {
      covered: true,
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'ExpiredHist Co', employerKey: 'expiredhist-co', title: 'Support Engineer',
          postingId: `EH-${expiredBlocker}`, url: `https://eh.example.test/${expiredBlocker}`, listId: ids.list, number: 1, selected: true,
          history: [],
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const appRow = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
        jF.historyRows = formatHistoryRows('', [appRow]);
        all.ApplicationHistory = [appRow];
        all.Jobs = [jF];
        // Updated 2 days ago so both siteBlock (> 24h) and mailLimit (< today) have ended.
        all.Applications = [applicationRecord('F', 'parked', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: [expiredBlocker], nextAction: 'Rested blocker',
          updatedAt: '2026-12-20T10:00:00.000Z',
          evidence: [{ at: '2026-12-20T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url }],
        })];
      },
    });
    const r = await env.startApply();
    const nInp = await env.read();
    const nxt = batch.next({ ...nInp, runId: r, mode: 'away' }, env.runEnv(nInp.now));
    assert.equal(nxt.ok, true, `${expiredBlocker}: ${nxt.reason}`);
    assert.equal(nxt.job, undefined, `${expiredBlocker}: ended blocker must NOT hand out job ruled out by history`);
    assert.equal(nxt.done, true, expiredBlocker);
    await env.apply(nxt);
    await env.stopApply(r);
    const appAfter = (await env.store()).applications[0];
    assert.equal(appAfter.state, 'parked', expiredBlocker);
    assert.deepEqual(appAfter.blockers, ['historyRule'], expiredBlocker);
    assert.equal(appAfter.nextAction, RULED_OUT, expiredBlocker);
  }
});

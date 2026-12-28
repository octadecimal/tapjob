import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { step as prepareStep } from '../skills/tapjob-apply/prepare/cli.mjs';
import * as attempt from '../skills/tapjob-apply/submit/lib/attempt.mjs';
import { planRetry } from '../skills/tapjob-apply/submit/lib/retry.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { createWorld, startRun, stopRun, applyOnce, reconcileRun, acknowledged, pageOf, Interrupted } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { tabsForVersion, SCHEMA_VERSION } from '../skills/shared/lib/schema.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import {
  buildHistoryMark,
  describeHistoryQuestion,
  eventIdFor,
  formatHistoryRows,
  notWholeJobs,
  oldHistoryDigest,
  planHistoryChange,
  rowToken,
} from '../skills/shared/lib/history-events.mjs';
import {
  APPLICATION_STATUS,
  NO_EMPLOYER_HISTORY,
  applicationStatusFor,
  employerHistoryFor,
  readableTextsForStore,
  textSaysLessThanRecords,
} from '../skills/shared/lib/readable-status.mjs';
import { barred, jobState, jobStates } from '../skills/shared/lib/job-state.mjs';
import { holders, standing } from '../skills/shared/lib/history.mjs';
import { requestsFor } from '../skills/shared/lib/claude-saves.mjs';
import { landed, partsOf } from '../skills/shared/lib/landed.mjs';
import { ids, NOW, records, recordsV2, sheetValues, snapshotV2 } from '../skills/shared/fixtures/records.mjs';
import { check as checkRehearsal } from '../practice/agent/check.mjs';
import { SETS } from '../practice/agent/sets.mjs';
import { PERSON, TITLE } from '../practice/apply/sites.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

function makeSoundEvent(jobId, fields) {
  const base = {
    jobId,
    position: fields.position,
    date: fields.date ?? '',
    outcome: fields.outcome,
    confidence: fields.confidence,
    source: fields.source ?? 'mail',
    postingMatch: fields.postingMatch ?? 'exact',
    role: fields.role ?? '',
    recordedAt: fields.recordedAt ?? NOW,
    replaces: fields.replaces ?? [],
    answerTo: fields.answerTo ?? '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

const VALID_MANIFEST = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const manifestFor = (applicationId) => structuredClone({ ...VALID_MANIFEST, applicationId });

const V2 = { versions: [1, 2] };
const ME = 'person@example.test';

// Deterministic UUIDs for find.mjs tests
function seqIds(prefix = '00000000-0000-4000-8000-') {
  let n = 1000;
  return () => {
    n += 1;
    return `${prefix}${String(n).padStart(12, '0')}`;
  };
}

function makeBinding(root, extra = {}) {
  mkdirSync(join(root, '.tapjob'), { recursive: true });
  const resumeFile = join(root, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');
  const binding = {
    bindingVersion: 1,
    profileId: ids.profile,
    sheetId: ids.sheet,
    deviceId: ids.device,
    writerEpoch: 1,
    active: true,
    mailbox: ME,
    resumeFile,
    installedRevision: 'practice',
    ...extra,
  };
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  return binding;
}

const EMPTY_LIST = oldHistoryDigest('');
const LIST_OPEN = '00000000-0000-4000-8000-000000000222';
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

// In-memory find harness supporting both v1 and v2, plus step-by-step cell/row cuts.
function makeFindHarness(t, { version = 1, change, now = NOW } = {}) {
  const base = mkdtempSync(join(tmpdir(), `tapjob-find-v${version}-`));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const lockRoot = join(base, 'locks');
  const binding = makeBinding(root);
  const all = version === 2 ? recordsV2() : records();
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  change?.(all);
  const services = createPracticeServices(all, { version });
  const versions = version === 2 ? [1, 2] : [SCHEMA_VERSION];
  const tabsSpec = tabsForVersion(version);
  let clock = Date.parse(now);
  const newId = seqIds();

  const currentNow = () => new Date(clock).toISOString();
  const read = async () => {
    const snap = await readSnapshot(services);
    return {
      root,
      binding,
      accounts: await services.mail.accounts(),
      file: await services.sheet.fileMetadata(),
      tabs: snap.tabs,
      now: currentNow(),
    };
  };
  const applyWrites = async (writes, { stopAfter = Infinity } = {}) => {
    if (!writes) return 0;
    const ops = [];
    for (const u of writes.before ?? []) ops.push({ kind: 'update', cell: u });
    for (const a of writes.appends ?? []) {
      for (let i = 0; i < (a.records?.length ?? a.rows?.length ?? 0); i += 1) {
        const rec = a.records?.[i] ?? parseTable(a.tab, [Object.keys(tabsSpec[a.tab].columns), a.rows[i]], { version }).records[0];
        ops.push({ kind: 'append', tab: a.tab, record: rec });
      }
    }
    for (const u of writes.updates ?? []) ops.push({ kind: 'update', cell: u });
    let applied = 0;
    for (const op of ops) {
      if (applied >= stopAfter) break;
      if (op.kind === 'update') await services.sheet.updateCells([op.cell]);
      else await services.sheet.appendRecords(op.tab, [op.record]);
      applied += 1;
    }
    return ops.length;
  };
  const runFind = async (command, extra = {}, opts = {}) => {
    clock += 1000;
    const input = { ...(await read()), ...extra };
    return find(command, input, { lockRoot, newId, versions, canApply: true, ...opts });
  };
  const runAndSave = async (command, extra = {}) => {
    const res = await runFind(command, extra);
    if (res.ok && res.writes) {
      await applyWrites(res.writes);
      // Run verify loop if caller wants complete save (handles two-save & post-append lowering)
      let writes = res.writes;
      for (let i = 0; i < 4; i += 1) {
        const v = await runFind('verify', { writes });
        if (v.ok) break;
        await applyWrites(v.writes);
        writes = v.writes;
      }
    }
    return res;
  };
  const load = async () => loadStore(await readSnapshot(services), { versions });
  const checkStatus = async (extra = {}) => statusScreen({ ...(await read()), ...extra }, { lockRoot, versions });
  const cloneServices = async () => {
    const snap = await readSnapshot(services);
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(snap.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version }).records;
    }
    return createPracticeServices(cloned, { version });
  };

  return {
    base, root, lockRoot, binding, services, version, versions,
    now: currentNow,
    advance: (ms) => { clock += ms; },
    read, applyWrites, runFind, runAndSave, load, checkStatus, cloneServices,
  };
}

// Flatten a step's save payload into atomic cell/row operations for cut-after-every-part tests.
function flattenOps({ before = [], appends = [], updates = [] }, version = 2) {
  const tabsSpec = tabsForVersion(version);
  const ops = [];
  for (const cell of before) ops.push({ kind: 'update', phase: 'before', cell });
  for (const a of appends) {
    if (a.records) {
      for (const record of a.records) ops.push({ kind: 'append', phase: 'appends', tab: a.tab, record });
    } else if (a.record) {
      ops.push({ kind: 'append', phase: 'appends', tab: a.tab, record: a.record });
    } else if (a.values) {
      const [record] = parseTable(a.tab, [Object.keys(tabsSpec[a.tab].columns), a.values], { version }).records;
      ops.push({ kind: 'append', phase: 'appends', tab: a.tab, record });
    } else if (a.rows) {
      for (const row of a.rows) {
        const [record] = parseTable(a.tab, [Object.keys(tabsSpec[a.tab].columns), row], { version }).records;
        ops.push({ kind: 'append', phase: 'appends', tab: a.tab, record });
      }
    }
  }
  for (const cell of updates) ops.push({ kind: 'update', phase: 'updates', cell });
  return ops;
}

async function applyOps(services, ops) {
  for (const op of ops) {
    if (op.kind === 'update') await services.sheet.updateCells([op.cell]);
    else await services.sheet.appendRecords(op.tab, [op.record]);
  }
}

// Assert core Slice 2 cut invariants on a snapshot:
// 1. No job's readable text says less than the records.
// 2. Status screen renders cleanly without throwing or refusing.
// 3. Optional extra callback checks that protected jobs/employers remain held.
async function assertCutSafe(services, { root, binding, lockRoot, now, checkHold, label }) {
  const snap = await readSnapshot(services);
  const store = loadStore(snap, V2);
  for (const job of store.jobs) {
    assert.equal(
      textSaysLessThanRecords(store, job),
      false,
      `${label}: readable text says less than records for ${job.employer} (${job.jobId}) — status=${JSON.stringify(job.applicationStatus)} emp=${JSON.stringify(job.employerHistory)} actual=${JSON.stringify(readableTextsForStore(store).get(job.jobId))}`,
    );
  }
  independentCheckReadableTexts(store, label);
  const st = statusScreen({
    root, binding, now,
    accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(),
    tabs: snap.tabs,
  }, { lockRoot, versions: [1, 2] });
  assert.equal(st.blocked, false, `${label}: statusScreen blocked mid-save: ${st.text}`);
  assert.match(st.text, /Status/, `${label}: statusScreen rendered`);
  checkHold?.(store, st);
  return { store, snap, status: st };
}

function makeCandidate(overrides = {}) {
  return {
    source: 'careers',
    pass: 1,
    sourceKind: 'careers',
    employer: 'Northwind Labs',
    title: 'Support Engineer',
    location: 'Remote (US)',
    postingId: 'NW-100',
    url: 'https://careers.northwind.example.test/jobs/100',
    aliases: [],
    destination: { trusted: true, open: true },
    checkedAt: NOW,
    titleMatch: 'yes',
    locationMatch: 'yes',
    eligibility: [{ question: 'Authorized to work in the US?', topic: 'workAuthorization', status: 'met', general: true }],
    mustHaves: [{ requirement: 'SQL', met: 'yes' }],
    pay: { min: 130000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
    fit: 'strong',
    reason: 'Direct match',
    jurisdiction: 'US',
    requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' },
    ...overrides,
  };
}

// ============================================================================
// 1. Version 2 accepted by default, 2-to-1 and 3 refused, install/schema-compat.json = [1, 2]
// ============================================================================

test('every skill opens version 2 by default, refuses 2-to-1 and versions: [1], and install/schema-compat.json lists [1, 2]', async (t) => {
  const compat = JSON.parse(readFileSync(new URL('../install/schema-compat.json', import.meta.url), 'utf8'));
  assert.deepEqual(compat.schemaVersions, [1, 2]);

  const h = makeFindHarness(t, { version: 2 });
  const input = await h.read();

  // Default (no versions option) accepts v2
  assert.equal(find('check', input, { lockRoot: h.lockRoot }).ok, true);
  assert.equal(statusScreen(input, { lockRoot: h.lockRoot }).blocked, false);
  assert.equal(batch.report({ root: h.root, accounts: input.accounts, file: input.file, tabs: input.tabs }, { now: NOW, lockRoot: h.lockRoot }).ok, true);

  // Explicit versions: [1] still refuses v2 across every skill
  const findV1 = find('check', input, { lockRoot: h.lockRoot, versions: [1] });
  assert.equal(findV1.ok, false);
  assert.match(findV1.reason, /schema 2|version|update/i);
  const stV1 = statusScreen(input, { lockRoot: h.lockRoot, versions: [1] });
  assert.equal(stV1.blocked, true);
  assert.match(stV1.text, /update|version/i);
  const bV1 = batch.report({ root: h.root, accounts: input.accounts, file: input.file, tabs: input.tabs }, { now: NOW, lockRoot: h.lockRoot, versions: [1] });
  assert.equal(bV1.ok, false);
  assert.equal(bV1.code, 'SCHEMA_VERSION');
  const pV1 = await prepareStep({
    project: h.root, accounts: input.accounts, file: input.file, tabs: input.tabs,
    applicationId: ids.app.A, runId: ids.run, posting: { url: 'https://a.example.test/1', title: 'Role' },
    channel: 'web', form: { url: 'https://a.example.test/1', fields: [], captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false },
    round: 1,
  }, { lockRoot: h.lockRoot, versions: [1] });
  assert.equal(pV1.status, 'refused');
  assert.match(pV1.reasons[0], /schema 2|version|update/i);

  // Schema '2-to-1' is refused by default across every ordinary skill
  const twoToOne = structuredClone(input);
  twoToOne.tabs.Profile.pages[0].values.find((r) => r[0] === 'schemaVersion')[1] = '2-to-1';
  const findWayBack = find('check', twoToOne, { lockRoot: h.lockRoot });
  assert.equal(findWayBack.ok, false);
  assert.match(findWayBack.reason, /2-to-1/);
  const stWayBack = statusScreen(twoToOne, { lockRoot: h.lockRoot });
  assert.equal(stWayBack.blocked, true);
  assert.match(stWayBack.text, /2-to-1/);
  const bWayBack = batch.report({ root: h.root, accounts: twoToOne.accounts, file: twoToOne.file, tabs: twoToOne.tabs }, { now: NOW, lockRoot: h.lockRoot });
  assert.equal(bWayBack.ok, false);
  assert.equal(bWayBack.code, 'SCHEMA_VERSION');
  const pWayBack = await prepareStep({
    project: h.root, accounts: twoToOne.accounts, file: twoToOne.file, tabs: twoToOne.tabs,
    applicationId: ids.app.A, runId: ids.run, posting: { url: 'https://a.example.test/1', title: 'Role' },
    channel: 'web', form: { url: 'https://a.example.test/1', fields: [], captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false },
    round: 1,
  }, { lockRoot: h.lockRoot });
  assert.equal(pWayBack.status, 'refused');
  assert.match(pWayBack.reasons[0], /2-to-1/);
});

// ============================================================================
// 2. V1 vs V2 parity across search, history-unblocks (first/told), batch, attempt, tracking
// ============================================================================

test('search + history-unblocks (first/told) + resolution decisions match identically on v1 and v2', async (t) => {
  const runScenario = async (version) => {
    const h = makeFindHarness(t, {
      version,
      change: (all) => {
        all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
        // Clear pre-existing jobs/apps/replies for a clean search scenario
        all.Jobs = [];
        all.Applications = [];
        all.Replies = [];
        if (all.ApplicationHistory) all.ApplicationHistory = [];
      },
    });
    const chk1 = await h.runFind('check');
    assert.equal(chk1.ok, true, chk1.reason);
    assert.equal(chk1.historyQuestion.ask, 'inventory');

    const locked = await h.runAndSave('lock');
    assert.equal(locked.ok, true);
    const { runId } = locked;

    // Pass 1: add an ambiguous earlier entry + firstApplied + candidate at same employer and another employer
    const plan1 = await h.runAndSave('plan', {
      runId,
      width: 'everything',
      sources: ['careers'],
      candidates: [
        makeCandidate({ employer: 'Northwind Labs', postingId: 'NW-100', url: 'https://careers.northwind.example.test/jobs/100' }),
        makeCandidate({ employer: 'Beacon Soft', postingId: 'BS-200', url: 'https://careers.beacon.example.test/jobs/200' }),
      ],
      passes: [{ source: 'careers', pass: 1, query: 'support engineer remote', cursor: '', searchedAt: h.now(), complete: true, gaps: [] }],
      history: {
        answered: true,
        firstApplied: '2025-02-01',
        sources: [{ name: 'old sheet', read: true, from: '2025-03-01', to: '2026-12-01' }],
        mail: { checked: true, complete: true },
        entries: [{
          employer: 'Northwind Labs', role: 'Support Lead', date: '2026-11-10',
          disposition: 'applied', evidence: 'old sheet', confidence: 'ambiguous',
        }],
      },
    });
    assert.equal(plan1.ok, true, plan1.reason);

    const chk2 = await h.runFind('check', { runId });
    assert.equal(chk2.ok, true);

    // Resolve the earlier entry as rejected (dated 2026-11-15 -> sets `told` in historyCoverage!)
    const targetAsk = plan1.summary.ask[0];
    assert.ok(targetAsk);
    const resolution = {
      jobId: targetAsk.jobId,
      outcome: 'rejected',
      date: '2026-11-15',
      ...(version === 2 && { mark: targetAsk.mark }),
    };
    const plan2 = await h.runAndSave('plan', {
      runId,
      width: 'everything',
      sources: ['careers'],
      candidates: [],
      passes: [],
      history: { resolutions: [resolution] },
    });
    assert.equal(plan2.ok, true, plan2.reason);

    const store = await h.load();
    await h.runAndSave('unlock', { runId, stop: 'done' });
    const rep = await h.runFind('report', { runId });
    assert.equal(rep.ok, true);
    const st = await h.checkStatus();
    assert.equal(st.blocked, false);

    return { chk2, store, plan1, plan2, rep, st };
  };

  const r1 = await runScenario(1);
  const r2 = await runScenario(2);

  // Parity on historyCoverage including first & told
  assert.deepEqual(r2.store.profile.historyCoverage, r1.store.profile.historyCoverage);
  assert.equal(r2.store.profile.historyCoverage.first, '2025-02-01');
  assert.equal(r2.store.profile.historyCoverage.told, '2026-11-15');
  assert.equal(r2.chk2.historyFirst, r1.chk2.historyFirst);
  assert.equal(r2.chk2.historyFrom, r1.chk2.historyFrom);
  assert.equal(r2.chk2.historyKnown, r1.chk2.historyKnown);
  assert.deepEqual(r2.chk2.historyUndated, r1.chk2.historyUndated);

  // Parity on job selection, dismissal, history outcomes, and jobStates
  assert.equal(r2.store.jobs.length, r1.store.jobs.length);
  const byEmp = (s, name) => s.jobs.filter((j) => j.employer === name).sort((a, b) => a.title.localeCompare(b.title));
  for (const name of ['Northwind Labs', 'Beacon Soft']) {
    const j1s = byEmp(r1.store, name);
    const j2s = byEmp(r2.store, name);
    assert.equal(j2s.length, j1s.length);
    for (let i = 0; i < j1s.length; i += 1) {
      assert.equal(j2s[i].selected, j1s[i].selected, `${name} selected`);
      assert.equal(j2s[i].dismissed, j1s[i].dismissed, `${name} dismissed`);
      assert.equal(j2s[i].verification, j1s[i].verification, `${name} verification`);
      assert.deepEqual(j2s[i].history, j1s[i].history, `${name} history`);
    }
  }

  // On v2: ApplicationHistory has original ambiguous row + confirmed replacement + rejected ending (3 append-only rows), readable texts match final state
  assert.equal(r2.store.applicationHistory.length, 3);
  const nwPlaceholder = r2.store.jobs.find((j) => j.employer === 'Northwind Labs' && j.title === 'Support Lead');
  const nwNew = r2.store.jobs.find((j) => j.employer === 'Northwind Labs' && j.title === 'Support Engineer');
  assert.equal(nwPlaceholder.applicationStatus, APPLICATION_STATUS.ENDED);
  assert.equal(nwNew.applicationStatus, APPLICATION_STATUS.NONE);
  assert.equal(nwNew.employerHistory, 'Ended: 1.');
  assert.equal(r2.store.historyIntegrity.get(nwPlaceholder.jobId).whole, true);
});

test('batch, attempt, retry, and tracking scenarios match identically on v1 and v2 with exact v2 readable texts', async (t) => {
  const runFlow = async (version) => {
    const world = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        // Settle the pre-existing uncertain app E so `applyOnce` on H is unblocked
        const aE = all.Applications.find((a) => a.applicationId === ids.app.E);
        aE.state = 'confirmed';
        aE.evidence.push({ at: NOW, kind: 'receipt', detail: 'prior receipt' });
      },
    });
    t.after(() => world.cleanup());

    // Start run and reconcile initial state
    const started = await startRun(world);
    assert.equal(started.ok, true);

    // Check report
    const rep0 = await world.step('report');
    assert.equal(rep0.ok, true);

    // Apply to prepared job H -> record -> dispatch -> finish (submitted) -> close
    const mH = manifestFor(ids.app.H);
    const applied = await applyOnce(world, mH, { site: acknowledged });
    assert.equal(applied.ok, true, applied.reason);
    assert.equal(applied.state, 'submitted');

    const storeAfterSubmit = await world.store();

    // Receive rejection mail for job H via reconcile -> turns submitted job's readable status to Ended
    const rec = await reconcileRun(world, {
      search: { complete: true, from: '2026-12-23T00:00:00.000Z', through: world.now() },
      messages: [{
        account: ME,
        messageId: 'msg-rej-1',
        from: 'careers@jobs.example.test',
        subject: 'Update on your application for Example Role',
        receivedAt: world.now(),
        kind: 'rejection',
        text: 'Thank you for applying to Employer H for Example Role at https://jobs.example.test/H (P-H).',
      }],
    });
    assert.equal(rec.ok, true, rec.reason);
    assert.equal(rec.confirmed.ok, true);

    const storeAfterRejection = await world.store();

    // Offer a fresh open list (none on list yet -> refused consistently on both versions)
    const offered = await world.step('offer', { listId: LIST_OPEN });

    await stopRun(world);
    return { storeAfterSubmit, storeAfterRejection, offered, rep0 };
  };

  const v1 = await runFlow(1);
  const v2 = await runFlow(2);

  // Decisions match
  assert.equal(v2.offered.ok, v1.offered.ok);
  assert.equal(v2.offered.reason, v1.offered.reason);
  assert.equal(v2.storeAfterSubmit.applications.find((a) => a.applicationId === ids.app.H).state, 'submitted');
  assert.equal(v2.storeAfterRejection.replies.length, v1.storeAfterRejection.replies.length);

  // On v2, readable status moved cleanly: Applied after submit -> Earlier application ended after rejection reply
  const jobH1 = v2.storeAfterSubmit.jobs.find((j) => j.jobId === ids.job.H);
  const jobH2 = v2.storeAfterRejection.jobs.find((j) => j.jobId === ids.job.H);
  assert.equal(jobH1.applicationStatus, APPLICATION_STATUS.APPLIED);
  assert.equal(jobH2.applicationStatus, APPLICATION_STATUS.ENDED);
});

// ============================================================================
// 3. Cut-after-every-part tests (NO sampling!) + mid-save status + new-session recovery
// ============================================================================

test('cut after every part: new job with two events (both open and ended), with coverage confirmed before', async (t) => {
  for (const mode of ['open', 'ended']) {
    const h = makeFindHarness(t, {
      version: 2,
      change: (all) => {
        // Add an existing job at the same employer so employerHistory transitions are tested too!
        const existing = {
          ...all.Jobs[0],
          jobId: '00000000-0000-4000-8000-000000000899',
          employer: 'Northwind Labs',
          employerKey: 'northwind labs',
          title: 'Existing Role',
          postingId: 'NW-EXIST',
          url: 'https://careers.northwind.example.test/jobs/exist',
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE,
          employerHistory: NO_EMPLOYER_HISTORY,
          listId: LIST_OPEN,
          number: 99,
          selected: true,
          dismissed: false,
          verification: 'verified',
        };
        all.Jobs.push(existing);
      },
    });
    const locked = await h.runAndSave('lock');
    const { runId } = locked;
    const entries = mode === 'open'
      ? [
        { employer: 'Northwind Labs', role: 'Platform Eng', postingId: 'NW-NEW', url: 'https://careers.northwind.example.test/jobs/new', date: '2026-12-01', disposition: 'applied', evidence: 'mail 1', confidence: 'ambiguous' },
        { employer: 'Northwind Labs', role: 'Platform Eng', postingId: 'NW-NEW', url: 'https://careers.northwind.example.test/jobs/new', date: '2026-12-02', disposition: 'uncertain', evidence: 'mail 2', confidence: 'ambiguous' },
      ]
      : [
        { employer: 'Northwind Labs', role: 'Platform Eng', postingId: 'NW-NEW', url: 'https://careers.northwind.example.test/jobs/new', date: '2026-12-01', disposition: 'applied', evidence: 'mail 1', confidence: 'confirmed' },
        { employer: 'Northwind Labs', role: 'Platform Eng', postingId: 'NW-NEW', url: 'https://careers.northwind.example.test/jobs/new', date: '2026-12-05', disposition: 'rejected', evidence: 'mail 2', confidence: 'confirmed' },
      ];
    const planned = await h.runFind('plan', {
      runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
      history: { entries },
    });
    assert.equal(planned.ok, true, planned.reason);

    const ops = flattenOps(planned.writes, 2);
    assert.ok(ops.length >= 4, `${mode}: expected multiple ops`);

    // Cut after EVERY part k = 1..ops.length
    for (let k = 1; k <= ops.length; k += 1) {
      const cutSvc = await h.cloneServices();
      await applyOps(cutSvc, ops.slice(0, k));
      await assertCutSafe(cutSvc, {
        root: h.root, binding: h.binding, lockRoot: h.lockRoot, now: h.now(),
        label: `new-job-${mode} cut ${k}/${ops.length}`,
        checkHold: (store) => {
          const newJob = store.jobs.find((j) => j.postingId === 'NW-NEW');
          const existJob = store.jobs.find((j) => j.postingId === 'NW-EXIST');
          if (newJob) {
            const complete = k === ops.length;
            if (!complete && store.applicationHistory.filter((r) => r.jobId === newJob.jobId).length < 2) {
              // Mid-save: job is not whole, employer MUST be held!
              assert.equal(store.historyIntegrity.get(newJob.jobId).whole, false);
              assert.ok(barred(store, existJob, h.now()), `${mode} cut ${k}: employer freed mid-save!`);
            }
          }
        },
      });
    }

    // Complete save + verify lowers ended new job from Needs review -> Earlier application ended
    await h.applyWrites(planned.writes);
    let w = planned.writes;
    let verifyRounds = 0;
    while (verifyRounds < 4) {
      verifyRounds += 1;
      const v = await h.runFind('verify', { writes: w });
      if (v.ok) break;
      const vOps = flattenOps(v.writes, 2);
      for (let k = 1; k <= vOps.length; k += 1) {
        const cutSvc = await h.cloneServices();
        await applyOps(cutSvc, vOps.slice(0, k));
        await assertCutSafe(cutSvc, { root: h.root, binding: h.binding, lockRoot: h.lockRoot, now: h.now(), label: `new-job-${mode} verify cut ${k}` });
      }
      await h.applyWrites(v.writes);
      w = v.writes;
    }
    const finalStore = await h.load();
    const newJob = finalStore.jobs.find((j) => j.postingId === 'NW-NEW');
    const existJob = finalStore.jobs.find((j) => j.postingId === 'NW-EXIST');
    assert.equal(finalStore.historyIntegrity.get(newJob.jobId).whole, true);
    if (mode === 'ended') {
      assert.equal(newJob.applicationStatus, APPLICATION_STATUS.ENDED);
      assert.equal(existJob.employerHistory, 'Ended: 1.');
    } else {
      assert.equal(newJob.applicationStatus, APPLICATION_STATUS.NEEDS_REVIEW);
      assert.equal(existJob.employerHistory, 'Needs review: 1.');
    }
    await h.runAndSave('unlock', { runId, stop: 'done' });
  }
});

test('cut after every part: new evidence on existing job (with coverage confirmed), and new-session settlement', async (t) => {
  const h = makeFindHarness(t, {
    version: 2,
    change: (all) => {
      all.Jobs.push({
        ...all.Jobs[0],
        jobId: '00000000-0000-4000-8000-000000000881',
        employer: 'Cedar Labs',
        employerKey: 'cedar labs',
        title: 'Engineer 1',
        postingId: 'CL-1',
        url: 'https://careers.cedar.example.test/1',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: NO_EMPLOYER_HISTORY,
        listId: LIST_OPEN,
        number: 81,
        selected: true,
        dismissed: false,
        verification: 'verified',
      }, {
        ...all.Jobs[0],
        jobId: '00000000-0000-4000-8000-000000000882',
        employer: 'Cedar Labs',
        employerKey: 'cedar labs',
        title: 'Engineer 2',
        postingId: 'CL-2',
        url: 'https://careers.cedar.example.test/2',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: NO_EMPLOYER_HISTORY,
        listId: LIST_OPEN,
        number: 82,
        selected: true,
        dismissed: false,
        verification: 'verified',
      });
    },
  });
  const { runId } = await h.runAndSave('lock');
  const planned = await h.runFind('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [{
        employer: 'Cedar Labs', role: 'Engineer 1', postingId: 'CL-1', url: 'https://careers.cedar.example.test/1',
        date: '2026-12-10', disposition: 'applied', evidence: 'mail receipt', confidence: 'confirmed',
      }],
    },
  });
  assert.equal(planned.ok, true, planned.reason);
  const ops = flattenOps(planned.writes, 2);

  for (let k = 1; k <= ops.length; k += 1) {
    const cutSvc = await h.cloneServices();
    await applyOps(cutSvc, ops.slice(0, k));
    await assertCutSafe(cutSvc, {
      root: h.root, binding: h.binding, lockRoot: h.lockRoot, now: h.now(),
      label: `existing-evidence cut ${k}/${ops.length}`,
      checkHold: (store) => {
        const j1 = store.jobs.find((j) => j.postingId === 'CL-1');
        const j2 = store.jobs.find((j) => j.postingId === 'CL-2');
        if (j1.historyRows !== EMPTY_LIST) {
          // Once historyRows landed (even before row appended), employer is held!
          assert.ok(barred(store, j2, h.now()), `cut ${k}: sibling job freed!`);
        }
      },
    });
  }

  // Cut after historyRows only (before ApplicationHistory append) -> settle in a NEW session via person's answer!
  const beforeCount = planned.writes.before.length;
  await applyOps(h.services, ops.slice(0, beforeCount));
  await h.runAndSave('unlock', { runId, stop: 'cut mid save' });

  // New session: check asks about not-whole job FIRST even though coverage is confirmed!
  const chk = await h.runFind('check');
  assert.equal(chk.ok, true);
  assert.equal(chk.historyQuestion.ask, 'unsettled');
  const q = chk.historyQuestion.unsettled[0];
  assert.equal(q.jobId, '00000000-0000-4000-8000-000000000881');
  assert.equal(q.repair, true);
  assert.ok(q.mark);

  const { runId: run2 } = await h.runAndSave('lock');
  const settled = await h.runAndSave('plan', {
    runId: run2, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: q.jobId, outcome: 'rejected', date: '2026-12-12', mark: q.mark }] },
  });
  assert.equal(settled.ok, true, settled.reason);
  const after = await h.load();
  assert.equal(after.historyIntegrity.get(q.jobId).whole, true);
  assert.equal(after.jobs.find((j) => j.jobId === q.jobId).applicationStatus, APPLICATION_STATUS.ENDED);
  await h.runAndSave('unlock', { runId: run2, stop: 'settled' });
});

test('cut after every part: ending replacing several rows, lost answer on complete save, and next-day undated repeat', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch, ...track },
    change: (all) => {
      // Job F gets 3 open/doubtful rows (competing/multi-entry) so a single rejected answer replaces all 3
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      const r1 = makeSoundEvent(jF.jobId, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', source: 'mail 1', postingMatch: 'unclear', role: jF.title });
      const r2 = makeSoundEvent(jF.jobId, { position: 2, date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail 2', postingMatch: 'unclear', role: jF.title });
      const r3 = makeSoundEvent(jF.jobId, { position: 3, date: '2026-12-03', outcome: 'applied', confidence: 'ambiguous', source: 'mail 3', postingMatch: 'unclear', role: jF.title });
      all.ApplicationHistory.push(r1, r2, r3);
      jF.historyRows = formatHistoryRows('', [r1, r2, r3]);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
      // Add sibling job at Company F to verify employerHistory
      all.Jobs.push({
        ...jF,
        jobId: '00000000-0000-4000-8000-000000000886',
        title: 'Sibling Role F',
        postingId: 'P-F-SIB',
        url: 'https://f.example.test/sib',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: 'Needs review: 1.',
        number: 11,
      });
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);

  const initialStore = await world.store();
  const jF = initialStore.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(initialStore.historyIntegrity.get(jF.jobId).whole, true, 'fixture must start sound');
  const q = describeHistoryQuestion(initialStore, jF, { now: world.now() });
  assert.ok(q.mark);

  // Answer WITHOUT a date (takes mark's day!) replacing all 3 rows
  const res = await world.step('history', { resolutions: [{ jobId: jF.jobId, outcome: 'rejected', mark: q.mark }] });
  assert.equal(res.ok, true, res.reason);
  const ops = flattenOps(res, 2);
  assert.ok(ops.length >= 4);

  // Clone base snapshot to test cutting after every single op AND repeating the answer!
  const baseSnap = await readSnapshot(world.services);
  const cloneBase = () => {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(baseSnap.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    return createPracticeServices(cloned, { version: 2 });
  };

  for (let k = 1; k <= ops.length; k += 1) {
    const cutSvc = cloneBase();
    await applyOps(cutSvc, ops.slice(0, k));
    const { store: cutStore } = await assertCutSafe(cutSvc, {
      root: world.root,
      binding: JSON.parse(readFileSync(join(world.root, '.tapjob', 'binding.json'), 'utf8')),
      lockRoot: world.lockRoot,
      now: world.now(),
      label: `multi-replace cut ${k}/${ops.length}`,
      checkHold: (store) => {
        const sib = store.jobs.find((j) => j.postingId === 'P-F-SIB');
        const rowsForF = store.applicationHistory.filter((r) => r.jobId === jF.jobId);
        // Until all replacement rows AND updated historyRows have landed, employer MUST remain held
        if (rowsForF.length < 6 || !store.historyIntegrity.get(jF.jobId).whole) {
          assert.ok(barred(store, sib, world.now()), `cut ${k}: sibling freed before replacement finished!`);
        }
      },
    });
    // Partial repeat: repeating the SAME undated answer the NEXT DAY via batch.history, saving it, and verifying full settlement!
    const nextDay = new Date(Date.parse(world.now()) + 26 * 3600000).toISOString();
    const retryStore = cutStore;
    const retryPlan = planHistoryChange(retryStore, retryStore.jobs.find((j) => j.jobId === jF.jobId), { kind: 'answer', outcome: 'rejected', mark: q.mark }, { now: nextDay });
    assert.equal(retryPlan.ok, true, `cut ${k}: next-day repeat failed: ${retryPlan.reason}`);
    const cutSnap = await readSnapshot(cutSvc);
    const freshTabs = {};
    for (const [tab, { pages }] of Object.entries(cutSnap.tabs)) freshTabs[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    freshTabs.Profile = freshTabs.Profile.filter((r) => r.key !== 'lock');
    const nextDayWorld = createWorld({
      version: 2,
      start: nextDay,
      steps: { ...batch },
      change: (all) => {
        for (const key of Object.keys(freshTabs)) all[key] = freshTabs[key];
      },
    });
    t.after(() => nextDayWorld.cleanup());
    await startRun(nextDayWorld);
    const nextDayRes = await nextDayWorld.step('history', { resolutions: [{ jobId: jF.jobId, outcome: 'rejected', mark: q.mark }] });
    assert.equal(nextDayRes.ok, true, `cut ${k}: next-day batch.history failed: ${nextDayRes.reason}`);
    await nextDayWorld.save(nextDayRes);
    const settledAfterRetry = await nextDayWorld.store();
    assert.equal(settledAfterRetry.historyIntegrity.get(jF.jobId).whole, true, `cut ${k}: must be whole after saving next-day repeat`);
    assert.equal(settledAfterRetry.applicationHistory.filter((r) => r.jobId === jF.jobId).length, 7, `cut ${k}: all 3 replacement rows + answer row must be present`);
    assert.equal(settledAfterRetry.jobs.find((j) => j.jobId === jF.jobId).history.every((h) => h.outcome === 'rejected' && h.confidence === 'confirmed'), true, `cut ${k}: settled as rejected`);
    const sibAfterRetry = settledAfterRetry.jobs.find((j) => j.postingId === 'P-F-SIB');
    assert.equal(settledAfterRetry.jobs.find((j) => j.jobId === jF.jobId).applicationStatus, APPLICATION_STATUS.ENDED, `cut ${k}: applicationStatus must be Ended`);
    assert.notEqual(barred(settledAfterRetry, sibAfterRetry, nextDayWorld.now())?.kind, 'history', `cut ${k}: history hold cleared after saving next-day repeat`);
    independentCheckReadableTexts(settledAfterRetry, `cut ${k} next-day settled`, { exact: true });
    await stopRun(nextDayWorld);
  }

  // Apply complete save, then simulate LOST ANSWER by repeating the exact same undated call the NEXT DAY (in a fresh run)!
  await world.save(res);
  await stopRun(world);
  world.later(26);
  await startRun(world);
  const repeated = await world.step('history', { resolutions: [{ jobId: jF.jobId, outcome: 'rejected', mark: q.mark }] });
  assert.equal(repeated.ok, true, repeated.reason);
  assert.equal(repeated.appends, undefined);
  assert.equal(repeated.before, undefined);

  const finalStore = await world.store();
  assert.equal(finalStore.historyIntegrity.get(jF.jobId).whole, true);
  assert.equal(finalStore.jobs.find((j) => j.jobId === jF.jobId).applicationStatus, APPLICATION_STATUS.ENDED);
  assert.equal(finalStore.jobs.find((j) => j.postingId === 'P-F-SIB').employerHistory, 'Ended: 1.');
  await stopRun(world);
});

test('cut after every part: missing row + new evidence (two ordered saves) AND answer on missing row AND one-of-two lost while other replacement lands', async (t) => {
  // Part A: job already misses row 1; new evidence finds row 1 again AND adds a new entry -> two ordered saves [save1, save2]
  const h = makeFindHarness(t, {
    version: 2,
    change: (all) => {
      const jG = all.Jobs.find((j) => j.jobId === ids.job.G);
      const missingRow = {
        eventId: eventIdFor({ jobId: jG.jobId, position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail', role: jG.title, replaces: [], answerTo: '' }),
        jobId: jG.jobId, position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail',
        postingMatch: 'exact', role: jG.title, recordedAt: NOW, replaces: [], answerTo: '',
      };
      // Put missingRow in historyRows, NOT in ApplicationHistory!
      jG.historyRows = formatHistoryRows('', [missingRow]);
      jG.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
      // Add sibling at Company G
      all.Jobs.push({
        ...jG,
        jobId: '00000000-0000-4000-8000-000000000887',
        title: 'Sibling Role G',
        postingId: 'P-G-SIB',
        url: 'https://g.example.test/sib',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: 'Needs review: 1.',
        number: 12,
      });
    },
  });
  const { runId } = await h.runAndSave('lock');
  const planned = await h.runFind('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-01', disposition: 'applied', evidence: 'old mail', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-05', disposition: 'rejected', evidence: 'rejection mail', confidence: 'confirmed' },
      ],
    },
  });
  assert.equal(planned.ok, true, planned.reason);
  assert.equal(planned.writes.ledger?.evidence?.[0]?.stages?.length, 2, 'expected two ordered stages in ledger');

  // Cut after every part of save1: verify save2 is NEVER emitted while save1 is incomplete, and job stays held!
  const ops1 = flattenOps(planned.writes, 2);
  for (let k = 1; k <= ops1.length; k += 1) {
    const cutSvc = await h.cloneServices();
    await applyOps(cutSvc, ops1.slice(0, k));
    await assertCutSafe(cutSvc, {
      root: h.root, binding: h.binding, lockRoot: h.lockRoot, now: h.now(),
      label: `gap+new save1 cut ${k}/${ops1.length}`,
      checkHold: (store) => {
        const jG = store.jobs.find((j) => j.jobId === ids.job.G);
        const sib = store.jobs.find((j) => j.postingId === 'P-G-SIB');
        assert.equal(store.historyIntegrity.get(jG.jobId).whole, false, `save1 cut ${k}: job must stay not whole before gap row lands`);
        assert.ok(barred(store, sib, h.now()), `save1 cut ${k}: employer must stay held!`);
      },
    });
  }

  // Mid-save1 repeat: apply only `before` (not save1's append) -> verify repeats ONLY save1 and still holds save2 in `next`!
  const midSvc = await h.cloneServices();
  const midCount = (planned.writes.before ?? []).length;
  await applyOps(midSvc, ops1.slice(0, midCount));
  const midSnap = await readSnapshot(midSvc);
  const vMid = find('verify', {
    root: h.root, binding: h.binding,
    accounts: await midSvc.mail.accounts(),
    file: await midSvc.sheet.fileMetadata(),
    tabs: midSnap.tabs,
    now: h.now(),
    writes: planned.writes,
  }, { lockRoot: h.lockRoot, versions: [1, 2] });
  assert.equal(vMid.ok, false);
  assert.equal(vMid.writes.appends.length, 1);
  assert.equal(vMid.writes.appends[0].records[0].outcome, 'rejected', 'mid-save1 repeat must emit only save1 new row, not save2 gap row');
  assert.equal(vMid.writes.ledger?.evidence?.[0]?.stages?.length, 2, 'ledger must stay unchanged until save2 lands');

  // Apply save1 completely -> verify returns save2 (the gap row)!
  await h.applyWrites(planned.writes);
  const v1 = await h.runFind('verify', { writes: planned.writes });
  assert.equal(v1.ok, false);
  assert.equal(v1.writes.appends.length, 1);
  assert.equal(v1.writes.appends[0].tab, 'ApplicationHistory');

  // Cut after every part of save2 (`v1.writes`)!
  const ops2 = flattenOps(v1.writes, 2);
  for (let k = 1; k <= ops2.length; k += 1) {
    const cutSvc = await h.cloneServices();
    await applyOps(cutSvc, ops2.slice(0, k));
    await assertCutSafe(cutSvc, { root: h.root, binding: h.binding, lockRoot: h.lockRoot, now: h.now(), label: `gap+new save2 cut ${k}/${ops2.length}` });
  }

  // Apply save2 -> verify reaches ok: true
  await h.applyWrites(v1.writes);
  let curW = v1.writes;
  for (let i = 0; i < 3; i += 1) {
    const v = await h.runFind('verify', { writes: curW });
    if (v.ok) break;
    await h.applyWrites(v.writes);
    curW = v.writes;
  }
  const healedStore = await h.load();
  assert.equal(healedStore.historyIntegrity.get(ids.job.G).whole, true);
  assert.equal(healedStore.jobs.find((j) => j.jobId === ids.job.G).applicationStatus, APPLICATION_STATUS.ENDED);
  await h.runAndSave('unlock', { runId, stop: 'done' });

  // Part B: one of two rows lost while the replacement of the other lands -> cut after every part & settle by answer
  const h2 = makeFindHarness(t, {
    version: 2,
    change: (all) => {
      const jG = all.Jobs.find((j) => j.jobId === ids.job.G);
      const r1 = makeSoundEvent(jG.jobId, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail 1', postingMatch: 'exact', role: jG.title });
      const r2 = makeSoundEvent(jG.jobId, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'ambiguous', source: 'mail 2', postingMatch: 'unclear', role: jG.title });
      const rep2 = makeSoundEvent(jG.jobId, { position: 2, date: '2026-12-04', outcome: 'rejected', confidence: 'confirmed', source: 'person', postingMatch: 'exact', role: jG.title, replaces: [r2.eventId], answerTo: 'v2:2026-12-04:3:1::000000000000:0000000000000000|2026-12-04|rejected' });
      // r1 is LOST (only in historyRows), while r2 + its replacement rep2 landed!
      all.ApplicationHistory.push(r2, rep2);
      jG.historyRows = formatHistoryRows('', [r1, r2, rep2]);
      jG.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  const chkB = await h2.runFind('check');
  assert.equal(chkB.ok, true);
  assert.equal(chkB.historyQuestion.ask, 'unsettled');
  const qB = chkB.historyQuestion.unsettled[0];
  assert.equal(qB.jobId, ids.job.G);
  assert.equal(qB.repair, true);

  const { runId: runB } = await h2.runAndSave('lock');
  const ansB = await h2.runFind('plan', {
    runId: runB, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: qB.jobId, outcome: 'rejected', date: '2026-12-06', mark: qB.mark }] },
  });
  assert.equal(ansB.ok, true, ansB.reason);
  const opsB = flattenOps(ansB.writes, 2);
  for (let k = 1; k <= opsB.length; k += 1) {
    const cutSvc = await h2.cloneServices();
    await applyOps(cutSvc, opsB.slice(0, k));
    await assertCutSafe(cutSvc, { root: h2.root, binding: h2.binding, lockRoot: h2.lockRoot, now: h2.now(), label: `lost-row+replacement answer cut ${k}/${opsB.length}` });
  }
  await h2.applyWrites(ansB.writes);
  const finalB = await h2.load();
  assert.equal(finalB.historyIntegrity.get(ids.job.G).whole, true);
  assert.equal(finalB.jobs.find((j) => j.jobId === ids.job.G).applicationStatus, APPLICATION_STATUS.ENDED);
  await h2.runAndSave('unlock', { runId: runB, stop: 'done' });
});

// ============================================================================
// 4. Employer-only job on no list, job with confirmed ending, damaged job doubtful ending (employer, role, date!), uncopied old cell
// ============================================================================

test('new session asks first and settles: employer-only job on no list, not-whole job with confirmed ending, damaged job doubtful ending (employer, role, date), and uncopied old cell', async (t) => {
  // 4a. Employer-only job on no list (listId: null) that is not whole
  const empOnlyId = '00000000-0000-4000-8000-000000000901';
  const confirmedEndId = '00000000-0000-4000-8000-000000000902';
  const damagedJobId = '00000000-0000-4000-8000-000000000903';

  const h = makeFindHarness(t, {
    version: 2,
    change: (all) => {
      const baseJob = all.Jobs[0];
      // 1) Employer-only job on no list, missing its row
      const missingRow = makeSoundEvent(empOnlyId, { position: 1, date: '2026-11-20', outcome: 'applied', confidence: 'ambiguous', source: 'old note', postingMatch: 'employerOnly', role: 'Ops Manager' });
      all.Jobs.push({
        ...baseJob,
        jobId: empOnlyId, employer: 'Delta Co', employerKey: 'delta co', title: 'Ops Manager',
        postingId: '', url: '', aliases: [], listId: null, number: null, selected: false, dismissed: false, verification: '',
        historyRows: formatHistoryRows('', [missingRow]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      });

      // 2) Job with confirmed ending AND a missing row (not whole!)
      const endRow = makeSoundEvent(confirmedEndId, { position: 1, date: '2026-11-22', outcome: 'rejected', confidence: 'confirmed', source: 'mail', postingMatch: 'exact', role: 'Backend Dev' });
      const lostSecond = makeSoundEvent(confirmedEndId, { position: 2, date: '2026-11-25', outcome: 'applied', confidence: 'confirmed', source: 'mail 2', postingMatch: 'exact', role: 'Backend Dev' });
      all.ApplicationHistory.push(endRow);
      all.Jobs.push({
        ...baseJob,
        jobId: confirmedEndId, employer: 'Echo Tech', employerKey: 'echo tech', title: 'Backend Dev',
        postingId: 'ET-1', url: 'https://echo.example.test/1', aliases: [], listId: LIST_OPEN, number: 55, selected: true, dismissed: false, verification: 'verified',
        historyRows: formatHistoryRows('', [endRow, lostSecond]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      });

      // 3) Damaged job (has a wrong-ID row that was replaced/repaired earlier, so job is whole now but damaged!)
      const wrongIdRow = {
        eventId: '00000000-0000-4000-8000-000000009999',
        jobId: damagedJobId, position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed', source: 'hand edited',
        postingMatch: 'exact', role: 'Data Analyst', recordedAt: NOW, replaces: [], answerTo: '',
      };
      const repairRow = makeSoundEvent(damagedJobId, { position: 2, date: '2026-11-02', outcome: 'applied', confidence: 'confirmed', source: 'person', postingMatch: 'exact', role: 'Data Analyst', replaces: [wrongIdRow.eventId], answerTo: 'v2:2026-11-02:2:0::e3b0c44298fc:0000000000000000|2026-11-02|applied' });
      all.ApplicationHistory.push(wrongIdRow, repairRow);
      all.Jobs.push({
        ...baseJob,
        jobId: damagedJobId, employer: 'Foxtrot AI', employerKey: 'foxtrot ai', title: 'Data Analyst',
        postingId: 'FX-1', url: 'https://foxtrot.example.test/1', aliases: [], listId: LIST_OPEN, number: 56, selected: true, dismissed: false, verification: 'verified',
        historyRows: formatHistoryRows('', [wrongIdRow, repairRow]),
        applicationStatus: APPLICATION_STATUS.APPLIED,
        employerHistory: NO_EMPLOYER_HISTORY,
      });
    },
  });

  // Status screen surfaces off-list not-whole employer-only job!
  const st = await h.checkStatus({ view: 'needs' });
  assert.equal(st.blocked, false);
  assert.match(st.text, /Delta Co/);
  assert.match(st.text, /History records need review/);
  assert.doesNotMatch(st.text, /Nothing needs you right now/);

  // find check asks about BOTH not-whole jobs FIRST (even with coverage confirmed, off-list, and confirmed ending!)
  const chk = await h.runFind('check');
  assert.equal(chk.ok, true);
  assert.equal(chk.historyQuestion.ask, 'unsettled');
  const askedIds = chk.historyQuestion.unsettled.map((q) => q.jobId);
  assert.ok(askedIds.includes(empOnlyId));
  assert.ok(askedIds.includes(confirmedEndId));

  // New ending evidence arrives on damaged job Foxtrot AI -> saved as DOUBTFUL (ambiguous)!
  const { runId } = await h.runAndSave('lock');
  const planDmg = await h.runAndSave('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [{
        employer: 'Foxtrot AI', role: 'Data Analyst', postingId: 'FX-1', url: 'https://foxtrot.example.test/1',
        date: '2026-12-18', disposition: 'rejected', evidence: 'rejection mail', confidence: 'confirmed',
      }],
    },
  });
  assert.equal(planDmg.ok, true, planDmg.reason);
  const storeAfterDmg = await h.load();
  const dmgJob = storeAfterDmg.jobs.find((j) => j.jobId === damagedJobId);
  const newestRow = storeAfterDmg.applicationHistory.filter((r) => r.jobId === damagedJobId).at(-1);
  assert.equal(newestRow.outcome, 'rejected');
  assert.equal(newestRow.confidence, 'ambiguous', 'damaged job saves new ending as doubtful');

  // Verify the question on a sibling role at Foxtrot AI plainly names employer, role, and date! (Slice 1 follow-up 6!)
  const qDmg = describeHistoryQuestion(storeAfterDmg, dmgJob, { now: h.now() });
  assert.equal(qDmg.employer, 'Foxtrot AI');
  assert.equal(qDmg.role, 'Data Analyst');
  assert.equal(qDmg.date, '2026-12-18');
  assert.ok(qDmg.mark);
  const foxSibling = { ...dmgJob, jobId: '00000000-0000-4000-8000-000000000904', title: 'Senior Analyst', postingId: 'FX-2', url: 'https://foxtrot.example.test/2', history: [], historyRows: EMPTY_LIST };
  const bDmg = barred(storeAfterDmg, foxSibling, h.now());
  assert.ok(bDmg.why.includes('Foxtrot AI'), bDmg.why);
  assert.ok(bDmg.why.includes('Data Analyst'), bDmg.why);
  assert.ok(bDmg.why.includes('2026-12-18'), bDmg.why);

  // Settle all three via person's answers!
  const qEmp = chk.historyQuestion.unsettled.find((q) => q.jobId === empOnlyId);
  const qEnd = chk.historyQuestion.unsettled.find((q) => q.jobId === confirmedEndId);
  const settled = await h.runAndSave('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      resolutions: [
        { jobId: empOnlyId, outcome: 'notApplied', mark: qEmp.mark },
        { jobId: confirmedEndId, outcome: 'rejected', date: '2026-11-26', mark: qEnd.mark },
        { jobId: damagedJobId, outcome: 'rejected', date: '2026-12-18', mark: qDmg.mark },
      ],
    },
  });
  assert.equal(settled.ok, true, settled.reason);
  const finalStore = await h.load();
  assert.equal(notWholeJobs(finalStore).length, 0);
  assert.equal(finalStore.jobs.find((j) => j.jobId === empOnlyId).applicationStatus, APPLICATION_STATUS.NONE);
  assert.equal(finalStore.jobs.find((j) => j.jobId === confirmedEndId).applicationStatus, APPLICATION_STATUS.ENDED);
  assert.equal(finalStore.jobs.find((j) => j.jobId === damagedJobId).applicationStatus, APPLICATION_STATUS.ENDED);
  await h.runAndSave('unlock', { runId, stop: 'all settled' });
});

test('uncopied old history cell refuses answer with copy writes first, then settles on fresh mark', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      // Old history cell changed after migration (different digest from historyRows '')
      jF.oldHistory = JSON.stringify([{ source: 'late v1', date: '2026-12-15', outcome: 'applied', confidence: 'confirmed' }]);
      jF.historyRows = oldHistoryDigest(''); // empty digest != current old cell text -> uncopied!
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);
  const s0 = await world.store();
  const jF = s0.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(s0.historyIntegrity.get(jF.jobId).whole, false);
  const q0 = describeHistoryQuestion(s0, jF, { now: world.now() });

  // Answering before copying refuses with UNCOPIED_OLD_HISTORY and returns copy writes
  const ans0 = await world.step('history', { resolutions: [{ jobId: jF.jobId, outcome: 'notApplied', mark: q0.mark }] });
  assert.equal(ans0.ok, false);
  assert.equal(ans0.code, 'UNCOPIED_OLD_HISTORY');
  assert.equal(ans0.appends.length, 1);
  assert.equal(ans0.appends[0].tab, 'ApplicationHistory');

  // Save the copy writes -> job is STILL held (digest unchanged) and old entry is copied!
  await world.save(ans0);
  const s1 = await world.store();
  assert.equal(s1.historyIntegrity.get(jF.jobId).whole, false);
  assert.equal(s1.applicationHistory.filter((r) => r.jobId === jF.jobId).length, 1);

  // Fresh mark settles it; did-not-apply still leaves the certain old-cell application alone!
  const q1 = describeHistoryQuestion(s1, s1.jobs.find((j) => j.jobId === jF.jobId), { now: world.now() });
  const ans1 = await world.step('history', { resolutions: [{ jobId: jF.jobId, outcome: 'notApplied', mark: q1.mark }] });
  assert.equal(ans1.ok, true, ans1.reason);
  await world.save(ans1);
  const s2 = await world.store();
  assert.equal(s2.historyIntegrity.get(jF.jobId).whole, true);
  assert.equal(s2.jobs.find((j) => j.jobId === jF.jobId).applicationStatus, APPLICATION_STATUS.APPLIED);
  await stopRun(world);
});

// ============================================================================
// 5. Stale marks after new evidence & site warnings twice (all writers + legacy warning)
// ============================================================================

test('old answer after new evidence is refused, same answer to new question is saved', async (t) => {
  const h = makeFindHarness(t, {
    version: 2,
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      const r1 = makeSoundEvent(jF.jobId, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', source: 'mail 1', postingMatch: 'unclear', role: jF.title });
      all.ApplicationHistory.push(r1);
      jF.historyRows = formatHistoryRows('', [r1]);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  const { runId } = await h.runAndSave('lock');
  const s0 = await h.load();
  const mark1 = buildHistoryMark(s0, s0.jobs.find((j) => j.jobId === ids.job.F), { now: h.now() });

  // New evidence arrives before person answers
  const ev = await h.runAndSave('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [{
        employer: 'Employer F', role: 'Role F', postingId: 'P-F', url: 'https://jobs.example.test/F',
        date: '2026-12-04', disposition: 'uncertain', evidence: 'mail 2', confidence: 'ambiguous',
      }],
    },
  });
  assert.equal(ev.ok, true);

  // Old answer with mark1 is REFUSED
  const stale = await h.runFind('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] },
  });
  assert.equal(stale.ok, false);

  // Same answer with fresh mark2 is SAVED
  const s1 = await h.load();
  const mark2 = buildHistoryMark(s1, s1.jobs.find((j) => j.jobId === ids.job.F), { now: h.now() });
  const fresh = await h.runAndSave('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark2 }] },
  });
  assert.equal(fresh.ok, true, fresh.reason);
  assert.equal((await h.load()).jobs.find((j) => j.jobId === ids.job.F).applicationStatus, APPLICATION_STATUS.NONE);
  await h.runAndSave('unlock', { runId, stop: 'done' });
});

test('site warnings twice through batch.park, prepare re-park, and legacy warning: old mark refused, new mark saved', async (t) => {
  // 5a. batch.park warns twice (including same-timestamp & multi-blocker), plus complete-save repeat on warning-only job
  const world = createWorld({ version: 2, steps: { ...batch } });
  t.after(() => world.cleanup());
  await startRun(world);

  // First warning via batch.park (on queued app F)
  const p1 = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you applied once' });
  assert.equal(p1.ok, true, p1.reason);
  // Check cautious order: readable rising update goes in `before` ahead of Applications update!
  assert.ok(p1.before?.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.NEEDS_REVIEW));
  await world.save(p1);

  const s1 = await world.store();
  const app1 = s1.applications.find((a) => a.applicationId === ids.app.F);
  assert.equal(app1.evidence.filter((e) => e.kind === 'historyWarning').length, 1);
  const mark1 = buildHistoryMark(s1, s1.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() });

  // Second warning via batch.park (multi-blocker) at the EXACT SAME timestamp -> still creates a SECOND historyWarning entry!
  world.time -= 1000;
  const p2 = await world.step('park', { applicationIds: [ids.app.F], blocker: ['question', 'history'], nextAction: 'Site says you applied twice' });
  assert.equal(p2.ok, true, p2.reason);
  await world.save(p2);

  const s2 = await world.store();
  const app2 = s2.applications.find((a) => a.applicationId === ids.app.F);
  assert.equal(app2.evidence.filter((e) => e.kind === 'historyWarning').length, 2);

  // Old answer (mark1) is REFUSED!
  const staleRes = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.code, 'STALE_MARK');

  // Same answer to new question (mark2) is SAVED!
  const mark2 = buildHistoryMark(s2, s2.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() });
  const okRes = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark2 }] });
  assert.equal(okRes.ok, true, okRes.reason);
  // Verify evidence denial update comes strictly BEFORE blockers removal update!
  const evIdx = okRes.updates.findIndex((u) => u.tab === 'Applications' && u.header === 'evidence');
  const blIdx = okRes.updates.findIndex((u) => u.tab === 'Applications' && u.header === 'blockers');
  assert.ok(evIdx >= 0 && blIdx > evIdx, 'historyDenied evidence must be written before blocker removal');
  await world.save(okRes);

  const s3 = await world.store();
  const app3 = s3.applications.find((a) => a.applicationId === ids.app.F);
  assert.equal(app3.blockers.includes('history'), false);
  assert.equal(app3.blockers.includes('question'), true);
  assert.equal(app3.evidence.filter((e) => e.kind === 'historyDenied').length, 1);

  // Repeat complete save of warning-only notApplied answer -> idempotent ok, no duplicate denial!
  const repRes = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark2 }] });
  assert.equal(repRes.ok, true, repRes.reason);
  assert.equal(repRes.updates.filter((u) => u.tab === 'Applications').length, 0);

  // 5b. Older (legacy) warning (blockers: ['history'], NO historyWarning entry), touched by prepare AND warned a second time by park!
  const world2 = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const aF = all.Applications.find((a) => a.applicationId === ids.app.F);
      aF.state = 'parked';
      aF.blockers = ['history'];
      aF.nextAction = 'Site said you applied earlier';
      aF.updatedAt = '2026-12-23T22:00:00.000Z';
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  t.after(() => world2.cleanup());
  await startRun(world2);
  const leg0 = await world2.store();
  const legMark1 = buildHistoryMark(leg0, leg0.jobs.find((j) => j.jobId === ids.job.F), { now: world2.now() });

  // Prepare re-parks the legacy-warning row with updatedAt advanced -> old legMark1 becomes STALE!
  const snapLeg = await readSnapshot(world2.services);
  const prepRes = await prepareStep({
    project: world2.root,
    accounts: await world2.services.mail.accounts(),
    file: await world2.services.sheet.fileMetadata(),
    tabs: snapLeg.tabs,
    applicationId: ids.app.F,
    runId: world2.runId,
    jurisdiction: 'US',
    channel: 'web',
    mode: 'away',
    posting: { url: 'https://jobs.example.test/F', title: 'Role F', mentionsResume: false },
    form: { url: 'https://jobs.example.test/F', fields: [], captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false },
    facts: [],
    drafts: {},
    round: 1,
    now: world2.now(),
  }, { lockRoot: world2.lockRoot, versions: [1, 2] });
  assert.equal(prepRes.status, 'parked');
  await world2.save({ before: prepRes.before ?? [], updates: prepRes.update ?? [] });

  // Old legacy mark refused after prepare advanced updatedAt!
  const legStale = await world2.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: legMark1 }] });
  assert.equal(legStale.ok, false);
  assert.equal(legStale.code, 'STALE_MARK');

  // Second warning via batch.park adds explicit historyWarning on top of legacy warning -> old mark refused, new mark succeeds!
  const legPark = await world2.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Warned a second time' });
  assert.equal(legPark.ok, true);
  await world2.save(legPark);
  const leg2 = await world2.store();
  const legMark2 = buildHistoryMark(leg2, leg2.jobs.find((j) => j.jobId === ids.job.F), { now: world2.now() });
  const legOk = await world2.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: legMark2 }] });
  assert.equal(legOk.ok, true, legOk.reason);
  await world2.save(legOk);
  assert.equal((await world2.store()).applications.find((a) => a.applicationId === ids.app.F).blockers.includes('history'), false);

  await stopRun(world);
  await stopRun(world2);
});

// ============================================================================
// 6. Status on BOTH sides of `submitting` (and `submitting` stays strictly last in `record`)
// ============================================================================

test('status works on both sides of submitting, submitting stays last in record, and no text says less at any boundary', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch, ...track },
    change: (all) => {
      // Add sibling job at Employer H so employerHistory rises to Not confirmed: 1. ahead of submitting
      const jH = all.Jobs.find((j) => j.jobId === ids.job.H);
      all.Jobs.push({
        ...jH,
        jobId: '00000000-0000-4000-8000-000000000891',
        title: 'Sibling H',
        postingId: 'P-H-SIB',
        url: 'https://jobs.example.test/H-sib',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: NO_EMPLOYER_HISTORY,
        listId: LIST_OPEN,
        number: 20,
        selected: false,
      });
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);

  const mH = manifestFor(ids.app.H);
  const common = { manifest: mH, transport: world.transport };
  const begun = await world.step('begin', common);
  assert.equal(begun.ok, true, begun.reason);
  await world.save(begun);

  // Side 1: BEFORE record (Prepared)
  const binding = JSON.parse(readFileSync(join(world.root, '.tapjob', 'binding.json'), 'utf8'));
  const stBefore = await assertCutSafe(world.services, { root: world.root, binding, lockRoot: world.lockRoot, now: world.now(), label: 'before record' });
  assert.match(stBefore.status.text, /Prepared/);
  assert.equal(stBefore.store.jobs.find((j) => j.jobId === ids.job.H).applicationStatus, APPLICATION_STATUS.NONE);

  // Plan record: verify `submitting` is strictly LAST, and `before` raises both applicationStatus and employerHistory!
  const recorded = await world.step('record', common);
  assert.equal(recorded.ok, true, recorded.reason);
  assert.equal(recorded.updates.at(-1).tab, 'Applications');
  assert.equal(recorded.updates.at(-1).header, 'state');
  assert.equal(recorded.updates.at(-1).value, 'submitting');
  assert.ok(recorded.before.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.NOT_CONFIRMED));
  assert.ok(recorded.before.some((u) => u.tab === 'Jobs' && u.header === 'employerHistory' && u.value === 'Not confirmed: 1.'));

  // Cut after EVERY cell of `record` (both sides of `submitting`!)
  const recOps = flattenOps(recorded, 2);
  const snapBeforeRec = await readSnapshot(world.services);
  for (let k = 1; k <= recOps.length; k += 1) {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(snapBeforeRec.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    await applyOps(cutSvc, recOps.slice(0, k));
    const { status } = await assertCutSafe(cutSvc, { root: world.root, binding, lockRoot: world.lockRoot, now: world.now(), label: `record cut ${k}/${recOps.length}` });
    if (k === recOps.length) assert.match(status.text, /Uncertain/);
  }

  // Save record -> dispatch -> finish -> cut after every cell of `finish`!
  await world.save(recorded);
  const cleared = await world.step('dispatch', { ...common, action: 'submit', page: pageOf(mH) });
  assert.equal(cleared.ok, true);
  const finished = await world.step('finish', { applicationId: ids.app.H, outcome: acknowledged(world) });
  assert.equal(finished.ok, true);
  const finOps = flattenOps(finished, 2);
  const snapBeforeFin = await readSnapshot(world.services);
  for (let k = 1; k <= finOps.length; k += 1) {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(snapBeforeFin.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    await applyOps(cutSvc, finOps.slice(0, k));
    await assertCutSafe(cutSvc, { root: world.root, binding, lockRoot: world.lockRoot, now: world.now(), label: `finish cut ${k}/${finOps.length}` });
  }
  await world.save(finished);
  await world.step('close', { applicationId: ids.app.H });

  const afterFin = await world.store();
  assert.equal(afterFin.jobs.find((j) => j.jobId === ids.job.H).applicationStatus, APPLICATION_STATUS.APPLIED);
  assert.equal(afterFin.jobs.find((j) => j.postingId === 'P-H-SIB').employerHistory, 'Open: 1.');
  await stopRun(world);
});

// ============================================================================
// 7. Mixed attempts, same posting listed twice, drifted texts fixed without blocking, Claude hook, and practice/agent/check.mjs on v2
// ============================================================================

test('mixed attempts, same posting listed twice, and drifted readable texts fixed on next saving step without blocking', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch, ...track },
    change: (all) => {
      // Duplicate posting for Company A (same URL, different jobId) + a third job at Company A
      const jA = all.Jobs.find((j) => j.jobId === ids.job.A);
      all.Jobs.push({
        ...jA,
        jobId: '00000000-0000-4000-8000-000000000895',
        listId: LIST_OPEN,
        number: 25,
        historyRows: EMPTY_LIST,
        applicationStatus: 'Wrong edited text',
        employerHistory: 'Wrong edited summary',
      }, {
        ...jA,
        jobId: '00000000-0000-4000-8000-000000000896',
        title: 'Other Role A',
        postingId: 'P-A-OTHER',
        url: 'https://a.example.test/other',
        listId: LIST_OPEN,
        number: 26,
        historyRows: EMPTY_LIST,
        applicationStatus: 'No application recorded',
        employerHistory: 'Edited nonsense',
      });
      // Give job A a mixed history: earlier rejected attempt + newer submitted attempt
      const aA = all.Applications.find((a) => a.applicationId === ids.app.A);
      aA.state = 'submitted';
      aA.attemptId = '00000000-0000-4000-8000-000000007701';
      aA.attemptedAt = NOW;
      aA.evidence.push({ at: NOW, kind: 'nativeSuccess', detail: 'ok' });
      all.Applications.push({
        ...aA,
        applicationId: '00000000-0000-4000-8000-000000007700',
        attemptId: '00000000-0000-4000-8000-000000007699',
        state: 'rejected',
        evidence: [{ at: '2026-12-20T10:00:00.000Z', kind: 'validationRejection', detail: 'bad field' }],
      });
      // Tamper with job A's readable text to say "No application recorded" (drifted!)
      jA.applicationStatus = APPLICATION_STATUS.NONE;
    },
  });
  t.after(() => world.cleanup());

  // Drifted text does NOT block startRun (and start writes only Profile.lock);
  // the next saving step while holding the lock (stopRun) fixes every drifted text!
  const started = await startRun(world);
  assert.equal(started.ok, true, started.reason);
  await stopRun(world);
  const store = await world.store();
  const jA = store.jobs.find((j) => j.jobId === ids.job.A);
  const jADup = store.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000000895');
  const jAOther = store.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000000896');

  // Both rows of the same posting say Applied; the other role counts that posting ONCE (Open: 1., not Open: 2.)
  assert.equal(jA.applicationStatus, APPLICATION_STATUS.APPLIED);
  assert.equal(jADup.applicationStatus, APPLICATION_STATUS.APPLIED);
  assert.equal(jAOther.employerHistory, 'Open: 1.');
  assert.equal(jA.employerHistory, NO_EMPLOYER_HISTORY);
});

test('claude-saves round-trips v2 before + appends + updates in exact order and landed() recognizes completion', () => {
  const me = ME;
  const connector = createClaudeConnector({ address: me });
  const all = recordsV2();
  const tabList = Object.keys(tabsForVersion(2));
  const tabs = tabList.map((title, i) => ({
    sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }),
  }));
  const sheet = connector.add(me, 'Tapjob - V2 Hook Test', { tabs });
  const parseSnap = (raw) => {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed.content ?? parsed;
  };
  const snapBefore = parseSnap(connector.call('get_spreadsheet', { spreadsheetId: sheet.id, includeGridData: true }));
  const tabMeta = snapBefore.sheets.map((s) => ({ title: s.properties.title, sheetId: s.properties.sheetId }));
  const cellVal = (c) => c?.effectiveValue?.stringValue ?? c?.effectiveValue?.numberValue ?? c?.effectiveValue?.boolValue ?? '';
  const valuesBefore = snapBefore.sheets.map((s) => ({ title: s.properties.title, values: (s.data?.[0]?.rowData ?? []).map((r) => (r.values ?? []).map(cellVal)) }));

  const jobF = all.Jobs.find((j) => j.jobId === ids.job.F);
  const rowIndex = all.Jobs.indexOf(jobF) + 2;
  const jobsHeaders = sheetValues('Jobs', all.Jobs, { version: 2 })[0];
  const histCol = jobsHeaders.indexOf('historyRows');
  const statusCol = jobsHeaders.indexOf('applicationStatus');
  const ev = makeSoundEvent(jobF.jobId, { position: 1, date: '2026-12-10', outcome: 'applied', confidence: 'confirmed', source: 'mail', postingMatch: 'exact', role: jobF.title });
  const evRow = sheetValues('ApplicationHistory', [ev], { version: 2 })[1];
  const asked = {
    before: [
      { tab: 'Jobs', row: rowIndex, column: statusCol, value: APPLICATION_STATUS.APPLIED },
      { tab: 'Jobs', row: rowIndex, column: histCol, value: formatHistoryRows('', [ev]) },
    ],
    appends: [{ tab: 'ApplicationHistory', rows: [evRow] }],
    updates: [{ tab: 'Jobs', row: rowIndex, column: jobsHeaders.indexOf('reason'), value: 'Updated after append' }],
  };

  const reqs = requestsFor(asked, tabMeta);
  assert.equal(reqs.length, 4);
  assert.ok(reqs[0].updateCells && reqs[1].updateCells);
  assert.ok(reqs[2].appendCells);
  assert.ok(reqs[3].updateCells);

  const parts = partsOf([...asked.before, ...asked.appends, ...asked.updates], valuesBefore);
  assert.equal(landed(parts, valuesBefore), 'lost');
  connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
  const snapAfter = parseSnap(connector.call('get_spreadsheet', { spreadsheetId: sheet.id, includeGridData: true }));
  const valuesAfter = snapAfter.sheets.map((s) => ({ title: s.properties.title, values: (s.data?.[0]?.rowData ?? []).map((r) => (r.values ?? []).map(cellVal)) }));
  assert.equal(landed(parts, valuesAfter), 'landed');
});

test('practice/agent/check.mjs reads earlier history from ApplicationHistory on a version 2 snapshot', () => {
  const earlier = { key: 'earlier', role: 'Prior Role', date: '2026-11-10' };
  const employers = { earlier: 'Prior Corp' };
  const postings = { earlier: { postingId: 'PID-0', url: 'https://prior.example.test/job' } };
  const jobId = '00000000-0000-4000-8000-000000001234';
  const tabs = {
    Profile: [['key', 'value', 'scope', 'source', 'updatedAt'], ['schemaVersion', '2', '', 'tapjob', NOW]],
    Answers: [['answerId', 'question', 'choices', 'scope', 'value', 'source', 'ownWording', 'answeredAt']],
    Jobs: [
      ['jobId', 'employer', 'employerKey', 'title', 'location', 'postingId', 'url', 'aliases', 'source', 'checkedAt', 'verification', 'payMin', 'payMax', 'currency', 'period', 'basis', 'fit', 'reason', 'listId', 'number', 'selected', 'dismissed', 'historyRows', 'applicationStatus', 'employerHistory'],
      [jobId, employers[earlier.key], employers[earlier.key].toLowerCase(), earlier.role, '', '', '', '[]', 'earlier history', '', '', '', '', '', '', '', '', '', '', '', false, false, '', 'Applied', NO_EMPLOYER_HISTORY],
    ],
    Applications: [['applicationId', 'jobId', 'batchId', 'runId', 'attemptId', 'channel', 'destination', 'state', 'blockers', 'answerIds', 'nextAction', 'referencesUsed', 'proofDevice', 'proofPath', 'letterPath', 'attemptedAt', 'mailDay', 'evidence', 'replyState', 'updatedAt']],
    Replies: [['replyId', 'applicationId', 'messageId', 'kind', 'receivedAt', 'match', 'evidence']],
    ApplicationHistory: [
      ['eventId', 'jobId', 'position', 'date', 'outcome', 'confidence', 'source', 'postingMatch', 'role', 'recordedAt', 'replaces', 'answerTo'],
      ['00000000-0000-4000-8000-000000005555', jobId, 1, earlier.date, 'applied', 'ambiguous', 'old sheet', 'employerOnly', earlier.role, NOW, '[]', ''],
    ],
  };
  const baseInput = {
    steps: [], tabs, afterAway: null, received: {}, arrivals: [], mail: [],
    log: { scripts: [], screens: [], calls: [], grants: [], touched: [], outside: [], readings: [], sends: [], unplanned: [], repeated: [], stale: [], retries: [] },
    said: [], told: [], saved: '', letters: {}, resume: 'abc', employers, postings, resumeText: PERSON.name,
  };

  const rPresent = checkRehearsal(baseInput, { cases: [], earlier });
  const stoppedCheck = rPresent.checks.find((c) => c.name === 'the Sheet says why each job stopped');
  assert.equal(stoppedCheck.ok, true, JSON.stringify(stoppedCheck.faults));

  // If the ApplicationHistory row is missing, check.mjs catches it!
  const missingTabs = { ...tabs, ApplicationHistory: [tabs.ApplicationHistory[0]] };
  const rMissing = checkRehearsal({ ...baseInput, tabs: missingTabs }, { cases: [], earlier });
  const missingCheck = rMissing.checks.find((c) => c.name === 'the Sheet says why each job stopped');
  assert.equal(missingCheck.ok, false);
  assert.ok(missingCheck.faults.some((f) => f.includes('earlier application is not on record')));
});

test('cut after every part: reconcile bounce (Applied -> Not confirmed) and rejection reply (Applied -> Ended)', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch, ...track },
    change: (all) => {
      const jB = all.Jobs.find((j) => j.jobId === ids.job.B);
      jB.applicationStatus = APPLICATION_STATUS.APPLIED;
      // Add sibling at Employer B
      all.Jobs.push({
        ...jB,
        jobId: '00000000-0000-4000-8000-000000000898',
        title: 'Sibling B',
        postingId: 'P-B-SIB',
        url: 'https://jobs.example.test/B-sib',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: 'Open: 1.',
        listId: LIST_OPEN,
        number: 28,
        selected: false,
      });
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);
  const binding = JSON.parse(readFileSync(join(world.root, '.tapjob', 'binding.json'), 'utf8'));

  // 1) Bounce turns emailed app B into uncertain -> applicationStatus moves UP in `before` ahead of Replies append and state update!
  const bounceRes = await world.step('reconcile', {
    search: { complete: true, from: '2026-12-22T00:00:00.000Z', through: world.now() },
    messages: [{
      account: ME,
      messageId: 'msg-bounce-1',
      from: 'mailer-daemon@googlemail.com',
      subject: 'Delivery Status Notification (Failure)',
      receivedAt: world.now(),
      kind: 'bounce',
      text: 'Address not found: hiring@employer-b.example.test regarding Employer B Example Role.',
    }],
  });
  assert.equal(bounceRes.ok, true, bounceRes.reason);
  assert.ok(bounceRes.before?.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.NOT_CONFIRMED));

  const bounceOps = flattenOps(bounceRes, 2);
  const snap0 = await readSnapshot(world.services);
  for (let k = 1; k <= bounceOps.length; k += 1) {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(snap0.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    await applyOps(cutSvc, bounceOps.slice(0, k));
    await assertCutSafe(cutSvc, { root: world.root, binding, lockRoot: world.lockRoot, now: world.now(), label: `reconcile-bounce cut ${k}/${bounceOps.length}` });
  }
  await world.save(bounceRes);
  const s1 = await world.store();
  assert.equal(s1.jobs.find((j) => j.jobId === ids.job.B).applicationStatus, APPLICATION_STATUS.NOT_CONFIRMED);
  assert.equal(s1.jobs.find((j) => j.postingId === 'P-B-SIB').employerHistory, 'Not confirmed: 1.');

  // 2) Rejection reply on confirmed app A -> applicationStatus moves DOWN in `updates` AFTER Replies append!
  const rejRes = await world.step('reconcile', {
    search: { complete: true, from: '2026-12-22T00:00:00.000Z', through: world.now() },
    messages: [{
      account: ME,
      messageId: 'msg-rej-a',
      from: 'careers@jobs.example.test',
      subject: 'Update on Example Role',
      receivedAt: world.now(),
      kind: 'rejection',
      text: 'Thank you for applying to Employer A for Example Role at https://jobs.example.test/A (P-A).',
    }],
  });
  assert.equal(rejRes.ok, true, rejRes.reason);
  assert.ok(rejRes.updates.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.ENDED));
  const rejOps = flattenOps(rejRes, 2);
  const snap1 = await readSnapshot(world.services);
  for (let k = 1; k <= rejOps.length; k += 1) {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(snap1.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    await applyOps(cutSvc, rejOps.slice(0, k));
    await assertCutSafe(cutSvc, { root: world.root, binding, lockRoot: world.lockRoot, now: world.now(), label: `reconcile-rejection cut ${k}/${rejOps.length}` });
  }
  await world.save(rejRes);
  assert.equal((await world.store()).jobs.find((j) => j.jobId === ids.job.A).applicationStatus, APPLICATION_STATUS.ENDED);
  await stopRun(world);
});

// Fix round 3 TDD regression tests: proves D1 (v2 changed landing + fresh plan settles),
// D2 (one ledger for a whole plan: Findings 3, 5, 7, 8), D3 (single-save batch old-cell copy:
// Finding 4), Finding 6 (pendingWarningReleases across all 3 blocker sets + second save),
// Finding 9 (new Profile.historyCoverage row lands very last after falling text), and
// Finding 10 (denied old warning is not open and not re-added after a half-saved denial).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { createWorld, startRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { appendSiteWarning, hasOpenSiteWarning, RULED_OUT, UNCONFIRMED } from '../skills/shared/lib/history.mjs';
import {
  buildHistoryMark,
  describeHistoryQuestion,
  eventIdFor,
  formatHistoryRows,
  oldHistoryDigest,
  openSiteWarnings,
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

function makeFindEnv(t, { change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix3-find-'));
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
  const services = createPracticeServices(all, { version: 2 });
  const versions = [1, 2];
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
  return { base, root, lockRoot, binding, services, versions, newId, read, apply, store, now: () => new Date(clock).toISOString() };
}

function makeClaudeSession(t, { change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix3-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const proj = join(base, 'project');
  const locks = join(base, 'locks');
  mkdirSync(join(proj, '.tapjob'), { recursive: true });
  writeFileSync(join(proj, 'resume.pdf'), 'synthetic resume bytes');
  const all = recordsV2();
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  change?.(all);
  const connector = createClaudeConnector({ address: ME });
  const tabList = Object.keys(tabsForVersion(2));
  const tabs = tabList.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
  const sheet = connector.add(ME, 'Tapjob - Fix3 Claude', { tabs });
  const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile: join(proj, 'resume.pdf'), installedRevision: 'practice' };
  writeFileSync(join(proj, '.tapjob', 'binding.json'), JSON.stringify(binding));

  let clock = Date.now() - 60_000;
  let callNum = 0;
  const session = 'claude-fix3';
  const nextNow = () => new Date(clock += 2000).toISOString();
  const runFind = (command, input = {}) => {
    const id = `r-${callNum += 1}`;
    const pre = { hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } };
    fillRead(pre, { project: proj, now: nextNow() });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    const post = { hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: proj };
    const kept = keepRead(post, { project: proj, now: nextNow(), lockRoot: locks });
    assert.match(kept.hookSpecificOutput.updatedMCPToolOutput, /Kept for the Tapjob script/);
    let taken;
    const res = find(command, {
      root: proj, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: nextNow(), ...input,
    }, {
      session, project: proj, lockRoot: locks, versions: [1, 2], onRead: (r) => { taken = r; },
    });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      return keepSave(rest, { ...writes, writes }, { session, project: proj, taken, step: command, now: nextNow(), lockRoot: locks });
    }
    return res;
  };
  const sendSave = ({ cutAfterRequest = Infinity, cutAfterRowInAppend = Infinity, error503 = false } = {}) => {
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
    if (error503) {
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project: proj });
    } else {
      endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project: proj });
    }
    return reqs;
  };
  const ageWrites = (ms = 4 * 60_000) => {
    const dir = join(proj, '.tapjob', 'reads');
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.writing')) continue;
      const p = join(dir, f);
      const obj = JSON.parse(readFileSync(p, 'utf8'));
      obj.at = new Date(Date.parse(obj.at) - ms).toISOString();
      writeFileSync(p, JSON.stringify(obj));
    }
  };
  const storeNow = () => {
    const rawTabs = Object.fromEntries(sheet.tabs.map((tObj) => [
      tObj.title,
      { pages: [{ startRow: 1, count: tObj.rows.length, values: tObj.rows, more: false, grid: { before: tObj.rows.length, after: tObj.rows.length } }] },
    ]));
    return loadStore({ tabs: rawTabs }, { versions: [1, 2] });
  };
  return { sheet, connector, runFind, sendSave, ageWrites, storeNow };
}

async function applyWithCuts(services, writes, label) {
  let step = 0;
  const tabsSpec = tabsForVersion(2);
  const check = async (tag) => {
    const s = loadStore(await readSnapshot(services), { versions: [1, 2] });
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
  const finalStore = loadStore(await readSnapshot(services), { versions: [1, 2] });
  independentCheckReadableTexts(finalStore, `${label} [final]`, { exact: true });
  return finalStore;
}

// ---- D1 (version 2): 'changed' landing cut before first history row is refused, fresh plan settles ----

test('D1 (v2): save cut before its first history row is finished from the ledger by verify(latest)', (t) => {
  const jobId = ids.make(9301);
  const s = makeClaudeSession(t, {
    change(all) {
      all.Jobs = [jobRecord('H', {
        jobId, employer: 'CutFirst Co', employerKey: 'cutfirst-co', title: 'Support Engineer',
        postingId: 'CF-1', url: 'https://cutfirst.example.test/1',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const locked = s.runFind('lock');
  assert.equal(locked.ok, true, locked.reason);
  s.sendSave();

  const entries = [
    { employer: 'CutFirst Co', role: 'Support Engineer', postingId: 'CF-1', url: 'https://cutfirst.example.test/1', evidence: 'mail-1', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' },
  ];
  const planned = s.runFind('plan', {
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: { entries, mail: { checked: true, complete: true } },
  });
  assert.equal(planned.ok, true, planned.reason);

  // Cut right after `before` (readable text + historyRows) BEFORE the first ApplicationHistory row lands,
  // with an uncertain 503 failure: verify(latest) MUST wait first while the write may still be on its way!
  s.sendSave({ cutAfterRequest: 2, error503: true });
  const afterCut = s.storeNow();
  assert.equal(afterCut.applicationHistory.length, 0, 'cut before first history row');
  assert.equal(afterCut.historyIntegrity.get(jobId).whole, false);

  const vWait = s.runFind('verify', { writes: 'latest' });
  assert.equal(vWait.ok, false);
  assert.equal(vWait.save, undefined, 'verify(latest) must wait while uncertain 503 write may still arrive');
  assert.match(vWait.reason, /still be on its way|Wait \d+ minute/i);

  // Once the wait window passes, verify(latest) works from the ledger whatever the landing check says and finishes the missing row!
  s.ageWrites();
  const vFinish = s.runFind('verify', { writes: 'latest' });
  assert.equal(vFinish.ok, false);
  assert.ok(vFinish.save, 'verify(latest) must hand out the missing history row from the ledger after wait');
  s.sendSave();
  const vDone = s.runFind('verify', { writes: 'latest' });
  assert.equal(vDone.ok, true, vDone.reason);
  const settled = s.storeNow();
  assert.equal(settled.applicationHistory.length, 1);
  assert.equal(settled.historyIntegrity.get(jobId).whole, true);
  assert.equal(settled.jobs[0].applicationStatus, APPLICATION_STATUS.APPLIED);
  independentCheckReadableTexts(settled, 'D1 v2 settled', { exact: true });
});

// ---- Finding 3 (D2): verify finishes missing rows first, then reports changed Profile.historyCoverage, leaves it alone, and closes ledger ----

test('F3 (D2): verify finishes missing rows first, then reports changed Profile.historyCoverage, leaves it alone, and closes ledger', async (t) => {
  const jobId = ids.make(9311);
  const env = makeFindEnv(t, {
    change(all) {
      all.Profile = [
        ...all.Profile.filter((r) => r.key !== 'historyCoverage'),
        { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, sources: ['mail'], from: '2026-10-01', to: '2026-12-01', gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: NOW },
      ];
      all.Jobs = [jobRecord('H', {
        jobId, employer: 'Cov Co', employerKey: 'cov-co', title: 'Support Engineer',
        postingId: 'CV-1', url: 'https://cov.example.test/1',
        historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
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
      answered: true,
      sources: [{ name: 'mail', read: true, from: '2026-10-01', to: '2026-12-23' }],
      mail: { checked: true, complete: true },
      entries: [{ employer: 'Cov Co', role: 'Support Engineer', postingId: 'CV-1', url: 'https://cov.example.test/1', evidence: 'mail', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' }],
    },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);

  // Hand-edit Profile.historyCoverage with newer dates and a new gap before `verify` runs!
  const newerCov = JSON.stringify({ confirmed: true, sources: ['mail', 'portal'], from: '2025-01-01', to: '2026-12-27', gaps: ['Portal archive pending'] });
  const snap = await readSnapshot(env.services, ['Profile']);
  const pValues = snap.tabs.Profile.pages[0].values;
  const pRow = pValues.findIndex((r) => r[0] === 'historyCoverage') + 1;
  await env.services.sheet.updateCells([{ tab: 'Profile', row: pRow, column: pValues[0].indexOf('value'), value: newerCov }]);

  // First verify hands out the missing evidence row while leaving changed historyCoverage untouched!
  const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(v1.ok, false);
  assert.ok(v1.writes, 'first verify must hand out the missing evidence row');
  assert.equal(v1.writes.updates.some((u) => u.tab === 'Profile' && u.id === 'historyCoverage'), false, 'must not overwrite changed historyCoverage');
  await env.apply(v1.writes);

  // Second verify: all missing rows have landed -> reports changed historyCoverage, writes nothing, closes ledger!
  const v2 = find('verify', { ...(await env.read()), writes: v1.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(v2.ok, false);
  assert.equal(v2.writes, undefined, 'refused verify must write nothing once all missing rows landed');
  assert.equal(v2.ledgerClosed, true);
  assert.match(v2.reason, /historyCoverage/);
  const after = await env.store();
  assert.deepEqual(after.profile.historyCoverage, JSON.parse(newerCov), 'newer historyCoverage must remain untouched');
  assert.equal(after.applicationHistory.length, 1, 'missing evidence row landed safely');
});

// ---- Finding 4 (D3): second batch old-cell copy sets Applied (not Needs review), without next ----

test('F4 (D3): second batch old-cell copy has no next and updates applicationStatus to Applied where records say Applied', async () => {
  const jobId = ids.make(9321);
  const jobSpec = { jobId, employer: 'CopyRise Co', employerKey: 'copyrise-co', title: 'Support Engineer', postingId: 'CR-1', url: 'https://copyrise.example.test/1' };
  // Gap entry is a later confirmed `applied` (2026-12-10); new entry is an earlier confirmed `rejected` (2026-12-01).
  // Save 1 copies `rejected` (status stays Needs review because oldCellChanged);
  // Save 2 (repeated from a fresh read) copies `applied` (2026-12-10), which is OPEN -> status MUST rise to Applied!
  const gapEntry = { source: 'old-mail-2', date: '2026-12-10', outcome: 'applied', confidence: 'confirmed' };
  const newEntry = { source: 'old-mail-1', date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed' };
  const gapRow = makeSoundRow(jobSpec, { position: 1, ...gapEntry, role: '' });
  const oldText = JSON.stringify([newEntry, gapEntry]);
  const staleList = formatHistoryRows('[]', [gapRow]);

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
    const s0 = await world.store();
    assert.equal(planOldCellCopy(s0, s0.jobs[0], { now: world.now() }).saves.length, 2, 'must split into 2 copy saves');
    const mark0 = buildHistoryMark(s0, s0.jobs[0], { now: world.now() });

    const c1 = await world.step('history', { resolutions: [{ jobId, outcome: 'applied', date: '2026-12-10', mark: mark0 }] });
    assert.equal(c1.ok, false);
    assert.equal(c1.code, 'UNCOPIED_OLD_HISTORY');
    assert.equal(c1.next, undefined, 'D3: no next on batch copy');
    assert.match(c1.reason, /repeat/i);
    const s1 = await applyWithCuts(world.services, c1, 'D3 batch copy save 1');
    assert.equal(s1.applicationHistory.length, 1);
    assert.equal(s1.jobs[0].applicationStatus, APPLICATION_STATUS.NEEDS_REVIEW);

    // Repeat from fresh read -> returns save 2 (gapEntry = applied 2026-12-10), which MUST set status to Applied!
    const mark1 = buildHistoryMark(s1, s1.jobs[0], { now: world.now() });
    const c2 = await world.step('history', { resolutions: [{ jobId, outcome: 'applied', date: '2026-12-10', mark: mark1 }] });
    assert.equal(c2.ok, false);
    assert.equal(c2.code, 'UNCOPIED_OLD_HISTORY');
    assert.equal(c2.next, undefined, 'D3: no next on batch copy save 2');
    const s2 = await applyWithCuts(world.services, c2, 'D3 batch copy save 2');
    assert.equal(s2.applicationHistory.length, 2);
    assert.equal(s2.jobs[0].applicationStatus, APPLICATION_STATUS.APPLIED, 'second batch copy must update status to Applied');
  } finally {
    world.cleanup();
  }
});

// ---- Finding 5 (D2): verify does not forget a different job H from an earlier save ----

test('F5 (D2): deleting H row after save 2 of G+H plan is caught by verify (plain and Claude Code)', async (t) => {
  const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-1', url: 'https://g.example.test/1' };
  const hSpec = { jobId: ids.job.H, employer: 'Employer H', employerKey: 'employer-h', title: 'Role H', postingId: 'PH-1', url: 'https://h.example.test/1' };
  const gGap1 = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-g1' });
  const gGap2 = makeSoundRow(gSpec, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'confirmed', source: 'mail-g2' });
  const gList = formatHistoryRows('', [gGap1, gGap2]);

  const setup = (all) => {
    all.Jobs = [
      jobRecord('G', { ...gSpec, selected: false, dismissed: false, historyRows: gList, applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY }),
      jobRecord('H', { ...hSpec, selected: false, dismissed: false, historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY }),
    ];
    all.Applications = [];
    all.ApplicationHistory = [];
    all.Replies = [];
  };
  const entries = [
    { employer: 'Employer G', role: 'Role G', postingId: 'PG-1', url: 'https://g.example.test/1', evidence: 'mail-g1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
    { employer: 'Employer G', role: 'Role G', postingId: 'PG-1', url: 'https://g.example.test/1', evidence: 'mail-g2', date: '2026-12-02', disposition: 'applied', confidence: 'confirmed' },
    { employer: 'Employer G', role: 'Role G', postingId: 'PG-1', url: 'https://g.example.test/1', evidence: 'mail-g3', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
    { employer: 'Employer H', role: 'Role H', postingId: 'PH-1', url: 'https://h.example.test/1', evidence: 'mail-h1', date: '2026-12-06', disposition: 'applied', confidence: 'confirmed' },
  ];

  // Part A: plain connector
  const env = makeFindEnv(t, { change: setup });
  const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  await env.apply(locked.writes);
  const planned = find('plan', {
    ...(await env.read()),
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: { entries, mail: { checked: true, complete: true } },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);
  await env.apply(planned.writes); // save 1: G's rejection + H's application
  const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(v1.ok, false, 'save 2 for G must be handed out');
  await env.apply(v1.writes); // save 2: G's 2 missing applications

  // Delete H's ApplicationHistory row by hand after save 2!
  const beforeDel = await env.store();
  const hRow = beforeDel.applicationHistory.find((r) => r.jobId === ids.job.H);
  assert.ok(hRow, 'H row must have landed in save 1');
  const readMinusH = async () => {
    const r = await env.read();
    const pages = r.tabs.ApplicationHistory.pages;
    for (const p of pages) {
      p.values = p.values.filter((row, i) => i === 0 || row[0] !== hRow.eventId);
    }
    return r;
  };

  // Verify with v1.writes MUST NOT say ok — it must restore H's row from the unchanged ledger!
  const vAfterDel = find('verify', { ...(await readMinusH()), writes: v1.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(vAfterDel.ok, false, 'verify must catch deleted H row from earlier save');
  assert.ok(vAfterDel.writes.appends.some((a) => a.tab === APPLICATION_HISTORY_TAB && a.records.some((r) => r.jobId === ids.job.H)));
  // Once H's row is present again, verify says ok!
  const vFinal = find('verify', { ...(await env.read()), writes: vAfterDel.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(vFinal.ok, true, vFinal.reason);
  assert.equal((await env.store()).applicationHistory.filter((r) => r.jobId === ids.job.H).length, 1);

  // Part B: Claude Code connector with writes: 'latest'
  const s = makeClaudeSession(t, { change: setup });
  const lC = s.runFind('lock');
  s.sendSave();
  const pC = s.runFind('plan', {
    runId: lC.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: { entries, mail: { checked: true, complete: true } },
  });
  assert.equal(pC.ok, true, pC.reason);
  s.sendSave(); // save 1
  const vc1 = s.runFind('verify', { writes: 'latest' });
  assert.equal(vc1.ok, false);
  s.sendSave(); // save 2
  const cHist = s.sheet.tabs.find((tab) => tab.title === APPLICATION_HISTORY_TAB).rows;
  const hIdxC = cHist.findIndex((r, i) => i > 0 && r[1] === ids.job.H);
  assert.ok(hIdxC > 0);
  cHist.splice(hIdxC, 1);
  const vc2 = s.runFind('verify', { writes: 'latest' });
  assert.equal(vc2.ok, false, 'Claude Code verify must catch deleted H row after save 2');
  assert.ok(vc2.save);
  s.sendSave();
  const vc3 = s.runFind('verify', { writes: 'latest' });
  assert.equal(vc3.ok, true, vc3.reason);
  assert.equal(s.storeNow().historyIntegrity.get(ids.job.H).whole, true);
});

// ---- Finding 6: pendingWarningReleases ends cleanly for all 3 parked blocker sets (and with a second save) ----

test('F6: parked row stays parked cleanly for historyRule, historyCoverage, and signIn, also with a second save waiting', async (t) => {
  const cases = [
    {
      name: 'historyRule',
      setup(all, { jAns, aAns }) {
        // Another picked role at the same employer keeps jAns barred by historyRule.
        all.Jobs.push(jobRecord('B', {
          jobId: ids.make(9361), employer: 'Parked Co', employerKey: 'parked-co', title: 'Other Role',
          postingId: 'PK-2', url: 'https://parked.example.test/2', selected: true,
          historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: 'Needs review: 1.',
        }));
        all.Applications.push(applicationRecord('H', 'parked', {
          applicationId: aAns, jobId: jAns, blockers: ['history'], nextAction: 'Site warning',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' }],
        }));
      },
      mail: { checked: true, complete: true },
      expectedBlockers: ['historyRule'],
      expectedAction: RULED_OUT,
    },
    {
      name: 'historyCoverage',
      setup(all, { jAns, aAns }) {
        all.Profile = [
          ...all.Profile.filter((r) => r.key !== 'historyCoverage'),
          { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: NOW },
        ];
        all.Applications.push(applicationRecord('H', 'parked', {
          applicationId: aAns, jobId: jAns, blockers: ['history'], nextAction: 'Site warning',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' }],
        }));
      },
      mail: { checked: false, complete: false },
      expectedBlockers: ['historyCoverage'],
      expectedAction: UNCONFIRMED,
    },
    {
      name: 'other blocker (signIn)',
      setup(all, { jAns, aAns }) {
        all.Applications.push(applicationRecord('H', 'parked', {
          applicationId: aAns, jobId: jAns, blockers: ['signIn', 'history'], nextAction: 'Sign in on portal',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' }],
        }));
      },
      mail: { checked: true, complete: true },
      expectedBlockers: ['signIn'],
      expectedAction: 'Sign in on portal',
    },
  ];

  for (const withSecondSave of [false, true]) {
    for (const c of cases) {
      const jAns = ids.make(9351);
      const aAns = ids.make(9352);
      const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-6', url: 'https://g6.example.test/1' };
      const gGap = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-g' });
      const env = makeFindEnv(t, {
        change(all) {
          all.Jobs = [
            jobRecord('H', {
              jobId: jAns, employer: 'Parked Co', employerKey: 'parked-co', title: 'Role One',
              postingId: 'PK-1', url: 'https://parked.example.test/1', selected: true,
              historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
            }),
            ...(withSecondSave ? [jobRecord('G', {
              ...gSpec, selected: false, dismissed: false,
              historyRows: formatHistoryRows('', [gGap]),
              applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
            })] : []),
          ];
          all.Applications = [];
          all.ApplicationHistory = [];
          all.Replies = [];
          c.setup(all, { jAns, aAns });
        },
      });
      const locked = find('lock', await env.read(), { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
      await env.apply(locked.writes);
      const sBefore = await env.store();
      const mark = buildHistoryMark(sBefore, sBefore.jobs.find((j) => j.jobId === jAns), { now: env.now() });
      const entries = withSecondSave ? [
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-6', url: 'https://g6.example.test/1', evidence: 'mail-g', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-6', url: 'https://g6.example.test/1', evidence: 'mail-g2', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
      ] : [];
      const planned = find('plan', {
        ...(await env.read()),
        runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
        history: { resolutions: [{ jobId: jAns, outcome: 'notApplied', mark }], entries, mail: c.mail },
      }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
      assert.equal(planned.ok, true, `${c.name} (secondSave=${withSecondSave}): ${planned.reason}`);
      await env.apply(planned.writes);

      let w = planned.writes;
      let rounds = 0;
      let verified;
      do {
        rounds += 1;
        assert.ok(rounds <= 4, `${c.name} (secondSave=${withSecondSave}): verify looped infinitely!`);
        verified = find('verify', { ...(await env.read()), writes: w }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
        if (!verified.ok) {
          assert.ok(verified.writes, `${c.name}: unexpected refusal: ${verified.reason}`);
          // Must never emit a spurious Applications update when row is already in target parked state!
          const appUpdates = verified.writes.updates.filter((u) => u.tab === 'Applications' && u.id === aAns);
          assert.equal(appUpdates.length, 0, `${c.name}: must not rewrite already-parked Applications row`);
          await env.apply(verified.writes);
          w = verified.writes;
        }
      } while (!verified.ok);
      assert.equal(verified.ok, true);
      if (withSecondSave) assert.ok(rounds >= 2, `${c.name}: expected second save round`);
      const finalStore = await env.store();
      const app = finalStore.applications.find((a) => a.applicationId === aAns);
      assert.equal(app.state, 'parked', `${c.name}: must stay parked`);
      assert.deepEqual(app.blockers, c.expectedBlockers, `${c.name}: blockers`);
      assert.equal(app.nextAction, c.expectedAction, `${c.name}: nextAction`);
    }
  }
});

// ---- Finding 7 (D2): completed two-save plan verified again says ok at every stage ----

test('F7 (D2): verifying a completed two-save plan again says ok from stage 1 writes, stage 2 writes, and latest', async (t) => {
  const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-7', url: 'https://g7.example.test/1' };
  const gGap = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1' });
  const env = makeFindEnv(t, {
    change(all) {
      all.Jobs = [jobRecord('G', {
        ...gSpec, selected: false, dismissed: false,
        historyRows: formatHistoryRows('', [gGap]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      })];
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
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-7', url: 'https://g7.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-7', url: 'https://g7.example.test/1', evidence: 'mail-2', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(planned.ok, true, planned.reason);
  await env.apply(planned.writes);
  const vStage2 = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(vStage2.ok, false);
  await env.apply(vStage2.writes);

  // Verify again using stage 2 writes AND again using stage 1 writes -> BOTH MUST say ok: true!
  const vAgain2 = find('verify', { ...(await env.read()), writes: vStage2.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(vAgain2.ok, true, `re-verify stage 2 writes must succeed: ${vAgain2.reason}`);
  const vAgain1 = find('verify', { ...(await env.read()), writes: planned.writes }, { lockRoot: env.lockRoot, newId: env.newId, versions: env.versions });
  assert.equal(vAgain1.ok, true, `re-verify stage 1 writes must succeed: ${vAgain1.reason}`);
});

// ---- Finding 8 (D2): heartbeat between plan and verify keeps unfinished ledger ----

test('F8 (D2): heartbeat between plan and verify keeps the unfinished ledger so verify with latest finishes save 2', (t) => {
  const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-8', url: 'https://g8.example.test/1' };
  const gGap = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1' });
  const s = makeClaudeSession(t, {
    change(all) {
      all.Jobs = [jobRecord('G', {
        ...gSpec, selected: false, dismissed: false,
        historyRows: formatHistoryRows('', [gGap]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const locked = s.runFind('lock');
  assert.equal(locked.ok, true, locked.reason);
  s.sendSave();

  const planned = s.runFind('plan', {
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: {
      entries: [
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-8', url: 'https://g8.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-8', url: 'https://g8.example.test/1', evidence: 'mail-2', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true },
    },
  });
  assert.equal(planned.ok, true, planned.reason);
  s.sendSave(); // save 1 lands

  // Intervening `heartbeat` runs and saves!
  const hb = s.runFind('heartbeat', { runId: locked.runId });
  assert.equal(hb.ok, true, hb.reason);
  s.sendSave();

  // `verify` with `writes: 'latest'` MUST still finish save 2 (NOT say ok: true)!
  const v1 = s.runFind('verify', { writes: 'latest' });
  assert.equal(v1.ok, false, 'verify after intervening heartbeat must NOT drop save 2');
  assert.ok(v1.save, 'save 2 must be queued');
  s.sendSave();
  const v2 = s.runFind('verify', { writes: 'latest' });
  assert.equal(v2.ok, true, v2.reason);
  const finalStore = s.storeNow();
  assert.equal(finalStore.applicationHistory.length, 2);
  assert.equal(finalStore.historyIntegrity.get(ids.job.G).whole, true);
  assert.equal(finalStore.jobs[0].applicationStatus, APPLICATION_STATUS.ENDED);
});

// ---- Finding 9: coverage in a new Profile row lands VERY LAST after the last falling text ----

test('F9: coverage in a new Profile row is deferred to a save of its own after the last falling readable text', async (t) => {
  // Case A: existing job lowers from Applied -> Earlier application ended while historyCoverage is a NEW Profile row.
  const j1 = ids.make(9391);
  const appliedRow = makeSoundRow(
    { jobId: j1, postingId: 'F9-1', url: 'https://f9.example.test/1', title: 'Support Engineer' },
    { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1' },
  );
  const envA = makeFindEnv(t, {
    change(all) {
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
      all.Jobs = [jobRecord('H', {
        jobId: j1, employer: 'FallCov Co', employerKey: 'fallcov-co', title: 'Support Engineer',
        postingId: 'F9-1', url: 'https://f9.example.test/1',
        historyRows: formatHistoryRows('', [appliedRow]),
        applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [];
      all.ApplicationHistory = [appliedRow];
      all.Replies = [];
    },
  });
  const lockedA = find('lock', await envA.read(), { lockRoot: envA.lockRoot, newId: envA.newId, versions: envA.versions });
  await envA.apply(lockedA.writes);
  const planA = find('plan', {
    ...(await envA.read()),
    runId: lockedA.runId, width: 'mustHaves', sources: [], candidates: [],
    history: {
      answered: true,
      sources: [{ name: 'mail', read: true, from: '2026-12-01', to: '2026-12-23' }],
      mail: { checked: true, complete: true },
      entries: [{ employer: 'FallCov Co', role: 'Support Engineer', postingId: 'F9-1', url: 'https://f9.example.test/1', evidence: 'mail-2', date: '2026-12-10', disposition: 'rejected', confidence: 'confirmed' }],
    },
  }, { lockRoot: envA.lockRoot, newId: envA.newId, versions: envA.versions });
  assert.equal(planA.ok, true, planA.reason);
  // Save 1 has the falling text (`Earlier application ended`) and MUST NOT append Profile.historyCoverage yet!
  assert.ok(planA.writes.updates.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.ENDED));
  assert.equal(planA.writes.appends.some((a) => a.tab === 'Profile' && a.records.some((r) => r.key === 'historyCoverage')), false, 'new Profile.historyCoverage must not land before falling text');
  await envA.apply(planA.writes);
  const midA = await envA.store();
  assert.equal(midA.jobs[0].applicationStatus, APPLICATION_STATUS.ENDED, 'falling text landed in save 1');
  assert.equal(midA.profile.historyCoverage, undefined, 'coverage has not landed yet');

  // Save 2 (verify) appends ONLY Profile.historyCoverage as the very last write of the plan!
  const vA1 = find('verify', { ...(await envA.read()), writes: planA.writes }, { lockRoot: envA.lockRoot, newId: envA.newId, versions: envA.versions });
  assert.equal(vA1.ok, false);
  assert.deepEqual(vA1.writes.before ?? [], []);
  assert.deepEqual(vA1.writes.updates, []);
  assert.equal(vA1.writes.appends.length, 1);
  assert.equal(vA1.writes.appends[0].tab, 'Profile');
  assert.equal(vA1.writes.appends[0].records[0].key, 'historyCoverage');
  await envA.apply(vA1.writes);
  const vA2 = find('verify', { ...(await envA.read()), writes: vA1.writes }, { lockRoot: envA.lockRoot, newId: envA.newId, versions: envA.versions });
  assert.equal(vA2.ok, true, vA2.reason);
  assert.equal((await envA.store()).profile.historyCoverage?.confirmed, true);

  // Case B: brand-new job with [applied, rejected] (covering text Applied lowers in save 2 -> Ended)
  // while historyCoverage is a NEW Profile row -> coverage waits until save 3 after Ended lands!
  const envB = makeFindEnv(t, {
    change(all) {
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
      all.Jobs = [];
      all.Applications = [];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  const lockedB = find('lock', await envB.read(), { lockRoot: envB.lockRoot, newId: envB.newId, versions: envB.versions });
  await envB.apply(lockedB.writes);
  const planB = find('plan', {
    ...(await envB.read()),
    runId: lockedB.runId, width: 'mustHaves', sources: [], candidates: [],
    history: {
      answered: true,
      sources: [{ name: 'mail', read: true, from: '2026-12-01', to: '2026-12-23' }],
      mail: { checked: true, complete: true },
      entries: [
        { employer: 'NewFall Co', role: 'Support Engineer', postingId: 'NF-1', url: 'https://nf.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'NewFall Co', role: 'Support Engineer', postingId: 'NF-1', url: 'https://nf.example.test/1', evidence: 'mail-2', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
      ],
    },
  }, { lockRoot: envB.lockRoot, newId: envB.newId, versions: envB.versions });
  assert.equal(planB.ok, true, planB.reason);
  assert.equal(planB.writes.appends.some((a) => a.tab === 'Profile' && a.records.some((r) => r.key === 'historyCoverage')), false, 'save 1 must not write coverage while new job will lower');
  await envB.apply(planB.writes);
  // Save 2 lowers new job Applied -> Earlier application ended, still no coverage!
  const vB1 = find('verify', { ...(await envB.read()), writes: planB.writes }, { lockRoot: envB.lockRoot, newId: envB.newId, versions: envB.versions });
  assert.equal(vB1.ok, false);
  assert.ok(vB1.writes.updates.some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus' && u.value === APPLICATION_STATUS.ENDED));
  assert.equal(vB1.writes.appends.length, 0, 'save 2 lowers text before save 3 appends coverage');
  await envB.apply(vB1.writes);
  // Save 3 appends Profile.historyCoverage ALONE as the very last write!
  const vB2 = find('verify', { ...(await envB.read()), writes: vB1.writes }, { lockRoot: envB.lockRoot, newId: envB.newId, versions: envB.versions });
  assert.equal(vB2.ok, false);
  assert.deepEqual(vB2.writes.updates, []);
  assert.equal(vB2.writes.appends[0].records[0].key, 'historyCoverage');
  await envB.apply(vB2.writes);
  const vB3 = find('verify', { ...(await envB.read()), writes: vB2.writes }, { lockRoot: envB.lockRoot, newId: envB.newId, versions: envB.versions });
  assert.equal(vB3.ok, true, vB3.reason);
  const finalB = await envB.store();
  assert.equal(finalB.jobs[0].applicationStatus, APPLICATION_STATUS.ENDED);
  assert.equal(finalB.profile.historyCoverage?.confirmed, true);
});

// ---- Finding 10: a new warning after a half-saved denial does not re-add the denied old warning ----

test('F10: an old warning already named by a denial is not open and not added again when a new warning arrives', async () => {
  const oldAt = '2026-12-18T09:00:00.000Z';
  const denyAt = '2026-12-23T12:00:00.000Z';
  const newAt = '2026-12-24T14:00:00.000Z';

  // Legacy warning (blocker + updatedAt, no explicit historyWarning) with half-saved denial naming oldAt:
  const legacyHalfDenied = applicationRecord('H', 'parked', {
    applicationId: ids.app.H,
    jobId: ids.job.H,
    blockers: ['history'],
    nextAction: 'Old warning from v1',
    updatedAt: oldAt,
    evidence: [{ at: denyAt, kind: 'historyDenied', detail: 'Person said they did not apply', mark: 'm-old', date: '2026-12-23', warnings: [oldAt] }],
  });
  // Standing `history` blocker always gives a question with a mark even after a half-saved denial,
  // while appendSiteWarning keeps its check so the denied old warning is still not added twice.
  assert.equal(hasOpenSiteWarning(legacyHalfDenied, { version: 2 }), true, 'standing history blocker must remain open');
  assert.equal(openSiteWarnings([legacyHalfDenied], ids.job.H).length, 1, 'openSiteWarnings must still list standing history blocker');
  assert.equal(openSiteWarnings([legacyHalfDenied], ids.job.H)[0].kind, 'legacy');
  // Retrying the denial itself (excludeMark: 'm-old') still sees oldAt as open before the denial!
  assert.equal(hasOpenSiteWarning(legacyHalfDenied, { version: 2, excludeMark: 'm-old' }), true);
  assert.equal(openSiteWarnings([legacyHalfDenied], ids.job.H, { excludeMark: 'm-old' }).length, 1);

  // Adding a new warning after the half-saved denial adds ONLY the new warning, never oldAt!
  const updatedEv = appendSiteWarning(legacyHalfDenied, { at: newAt, detail: 'New site warning' });
  const addedWarnings = updatedEv.filter((e) => e.kind === 'historyWarning');
  assert.equal(addedWarnings.length, 1, `must not re-add denied old warning: ${JSON.stringify(addedWarnings)}`);
  assert.equal(addedWarnings[0].at, newAt);

  // Also test end-to-end through batch.park + describeHistoryQuestion!
  const world = createWorld({
    version: 2,
    start: '2026-12-24T13:59:00.000Z',
    steps: batch,
    change(all) {
      all.Jobs = [all.Jobs.find((j) => j.jobId === ids.job.H)];
      all.Jobs[0].historyRows = EMPTY_LIST;
      all.Jobs[0].applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
      all.Jobs[0].employerHistory = NO_EMPLOYER_HISTORY;
      all.Applications = [legacyHalfDenied];
      all.ApplicationHistory = [];
      all.Replies = [];
      const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
      bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 1 });
    },
  });
  try {
    await startRun(world, ids.run);
    world.time = Date.parse(newAt) - 1000;
    const p = await world.step('park', { applicationIds: [ids.app.H], blocker: 'history', nextAction: 'New site warning' });
    assert.equal(p.ok, true, p.reason);
    await world.save(p);
    const row = await world.row(ids.app.H);
    const warnings = row.evidence.filter((e) => e.kind === 'historyWarning');
    assert.deepEqual(warnings.map((w) => w.at), [newAt], 'only new warning should be added');
    const st = await world.store();
    const q = describeHistoryQuestion(st, st.jobs[0], { now: world.now() });
    assert.deepEqual(q.siteWarnings.map((w) => w.date), ['2026-12-24'], 'question names only the new warning, not the denied old one');
  } finally {
    world.cleanup();
  }
});

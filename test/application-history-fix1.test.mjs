// Fix round 1 regression tests: reproduces all 15 review findings and verifies
// Rules R1–R4 plus an independent readable-text checker written from the plan's two tables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { planRetry } from '../skills/tapjob-apply/submit/lib/retry.mjs';
import { createWorld, startRun, stopRun, applyOnce, reconcileRun, acknowledged, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { tabsForVersion, SCHEMA_VERSION } from '../skills/shared/lib/schema.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import {
  buildHistoryMark,
  createHistoryIndex,
  describeHistoryQuestion,
  eventIdFor,
  formatHistoryRows,
  oldHistoryDigest,
  planHistoryChange,
} from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY, planReadableUpdates } from '../skills/shared/lib/readable-status.mjs';
import { barred, jobState } from '../skills/shared/lib/job-state.mjs';
import { samePosting, openHistory, HISTORY_OUTCOMES } from '../skills/shared/lib/history.mjs';
import { SENT, UNRESOLVED } from '../skills/shared/lib/states.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ, takeRead } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { ids, NOW, records, recordsV2, sheetValues, snapshotV2 } from '../skills/shared/fixtures/records.mjs';
import { openDesk, newDesk } from '../practice/forms/desk.mjs';
import { createScripted } from '../practice/agent/scripted.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const V2 = { versions: [1, 2] };
const ME = 'person@example.test';
const EMPTY_LIST = oldHistoryDigest('');
const LIST_OPEN = '00000000-0000-4000-8000-000000000222';
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};
const VALID_MANIFEST = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const manifestFor = (applicationId) => structuredClone({ ...VALID_MANIFEST, applicationId });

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
  const base = mkdtempSync(join(tmpdir(), `tapjob-fix1-find-`));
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
  change?.(all);
  const services = createPracticeServices(all, { version });
  const versions = version === 2 ? [1, 2] : [SCHEMA_VERSION];
  let clock = Date.parse(NOW);
  let seq = 2000;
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

// ============================================================================
// Finding 1: did-not-apply on v2 releases parked job to queued AND repairs half-done save
// ============================================================================

test('F1: did-not-apply on v2 sets state=queued and nextAction="", next hands it out, and repeated answer repairs half-done save', async (t) => {
  const runCase = async (version) => {
    const world = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const aE = all.Applications.find((a) => a.applicationId === ids.app.E);
        aE.state = 'confirmed';
        aE.evidence.push({ at: NOW, kind: 'receipt', detail: 'ok' });
      },
    });
    t.after(() => world.cleanup());
    await startRun(world);
    const parked = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you applied' });
    assert.equal(parked.ok, true, parked.reason);
    await world.save(parked);
    const s1 = await world.store();
    const mark = version === 2 ? buildHistoryMark(s1, s1.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() }) : undefined;

    const ans = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', ...(mark && { mark }) }] });
    assert.equal(ans.ok, true, ans.reason);
    await world.save(ans);

    const rowAfter = await world.row(ids.app.F);
    const nxt = await world.step('next', { mode: 'away', applicationId: ids.app.F });
    assert.equal(nxt.ok, true, nxt.reason);
    await stopRun(world);
    return { rowAfter, nxt, mark };
  };

  const v1 = await runCase(1);
  const v2 = await runCase(2);
  assert.equal(v1.rowAfter.state, 'queued');
  assert.equal(v1.rowAfter.nextAction, '');
  assert.equal(v2.rowAfter.state, 'queued', 'v2 must transition parked -> queued');
  assert.equal(v2.rowAfter.nextAction, '', 'v2 must clear nextAction');
  assert.equal(v2.nxt.job?.applicationId, ids.app.F, 'next must hand out job F on v2');
  assert.equal(v2.nxt.job?.applicationId, v1.nxt.job?.applicationId);

  // Half-done save repair: historyDenied + blockers: [] landed, but state stayed 'parked' & nextAction non-empty!
  const worldHalf = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const aE = all.Applications.find((a) => a.applicationId === ids.app.E);
      aE.state = 'confirmed';
      aE.evidence.push({ at: NOW, kind: 'receipt', detail: 'ok' });
    },
  });
  t.after(() => worldHalf.cleanup());
  await startRun(worldHalf);
  const p = await worldHalf.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you applied' });
  await worldHalf.save(p);
  const sBefore = await worldHalf.store();
  const mark = buildHistoryMark(sBefore, sBefore.jobs.find((j) => j.jobId === ids.job.F), { now: worldHalf.now() });
  const fullAns = await worldHalf.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark }] });
  assert.equal(fullAns.ok, true);
  // Apply ONLY evidence + blockers (omit state and nextAction updates -> half-done save!)
  const partialUpdates = fullAns.updates.filter((u) => !(u.tab === 'Applications' && ['state', 'nextAction'].includes(u.header)));
  await worldHalf.save({ before: fullAns.before, appends: fullAns.appends, updates: partialUpdates });
  assert.equal((await worldHalf.row(ids.app.F)).state, 'parked');
  assert.deepEqual((await worldHalf.row(ids.app.F)).blockers, []);

  // Repeat the same answer -> repairs state='queued' and nextAction=''!
  const repaired = await worldHalf.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark }] });
  assert.equal(repaired.ok, true, repaired.reason);
  await worldHalf.save(repaired);
  const rowRep = await worldHalf.row(ids.app.F);
  assert.equal(rowRep.state, 'queued', 'repeated answer must repair half-done parked state');
  assert.equal(rowRep.nextAction, '');
  await stopRun(worldHalf);
});

// ============================================================================
// Finding 2: Claude Code verify('latest') preserves and executes second save (save 2)
// ============================================================================

test('F2: Claude Code verify with writes:"latest" returns save 2, saves it, and only answers ok when nothing is left', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-fix1-f2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const connector = createClaudeConnector({ address: ME });
  const all = recordsV2();
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  const jG = all.Jobs.find((j) => j.jobId === ids.job.G);
  const missingRow = makeSoundRow(jG, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail' });
  jG.historyRows = formatHistoryRows('', [missingRow]);
  jG.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;

  const tabList = Object.keys(tabsForVersion(2));
  const tabs = tabList.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
  const sheet = connector.add(ME, 'Tapjob - F2 Claude', { tabs });
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, deviceId: ids.device, mailbox: ME, sheetId: sheet.id, writerEpoch: 1, active: true,
  }));

  const session = 'sess-f2';
  let callNum = 0;
  let clock = Date.now() - 60_000;
  const tick = () => new Date(clock += 500).toISOString();
  const readSheet = () => {
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const resp = connector.call('get_spreadsheet', req);
    const out = keepRead({
      session_id: session, transcript_path: join(root, 't.jsonl'), cwd: project,
      hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: req, tool_response: resp,
      tool_use_id: `read_${callNum += 1}`,
    }, { project, now: tick(), lockRoot }).hookSpecificOutput.updatedMCPToolOutput;
    return /Its name is "([\w-]+)"/.exec(out)[1];
  };
  const sendSave = (reqObj = SAVE_REQUEST, { lost = false, landedAnyway = false } = {}) => {
    const id = `write_${callNum += 1}`;
    const event = {
      session_id: session, tool_name: SHEETS_WRITE, tool_use_id: id,
      tool_input: { spreadsheetId: sheet.id, requests: [reqObj] },
    };
    const pre = fillWrite({ ...event, hook_event_name: 'PreToolUse' }, { project, now: tick(), lockRoot });
    assert.ok(pre?.hookSpecificOutput?.updatedInput, `fillWrite failed: ${JSON.stringify(pre)}`);
    if (lost) {
      if (landedAnyway) connector.call('update_spreadsheet', pre.hookSpecificOutput.updatedInput);
      endWrite({ ...event, hook_event_name: 'PostToolUseFailure', error: landedAnyway ? '503 UNAVAILABLE' : '429 RESOURCE_EXHAUSTED' }, { project });
      return;
    }
    const resp = connector.call('update_spreadsheet', pre.hookSpecificOutput.updatedInput);
    endWrite({ ...event, hook_event_name: 'PostToolUse', tool_response: resp }, { project });
  };
  const runClaudeFind = (cmd, extra = {}, sess = session) => {
    let taken;
    const readId = `read_${callNum += 1}`;
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    fillRead({ session_id: sess, hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_input: { spreadsheetId: sheet.id }, tool_use_id: readId }, { project, now: tick(), lockRoot });
    const resp = connector.call('get_spreadsheet', req);
    const out = keepRead({
      session_id: sess, transcript_path: join(root, 't.jsonl'), cwd: project,
      hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: req, tool_response: resp,
      tool_use_id: readId,
    }, { project, now: tick(), lockRoot }).hookSpecificOutput.updatedMCPToolOutput;
    const readName = /Its name is "([\w-]+)"/.exec(out)[1];
    const raw = find(cmd, { root: project, read: readName, file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' }, now: tick(), ...extra }, {
      session: sess, lockRoot, versions: [1, 2], onRead: (r) => { taken = r; },
    });
    if (taken && raw.writes) {
      const { writes, ...answer } = raw;
      return keepSave(answer, { ...writes, writes }, { session: sess, project, taken, step: cmd, now: tick(), lockRoot });
    }
    return raw;
  };

  const locked = runClaudeFind('lock');
  assert.equal(locked.ok, true, locked.reason);
  sendSave();
  const { runId } = locked;

  const planned = runClaudeFind('plan', {
    runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-01', disposition: 'applied', evidence: 'old mail', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-05', disposition: 'rejected', evidence: 'rej mail', confidence: 'confirmed' },
      ],
    },
  });
  assert.equal(planned.ok, true, planned.reason);
  assert.ok(planned.save);
  sendSave(); // save 1 lands

  // verify with writes: 'latest' MUST NOT answer ok yet — it must hand back save 2!
  const v1 = runClaudeFind('verify', { writes: 'latest' });
  assert.equal(v1.ok, false, 'verify(latest) must not answer ok while save 2 is pending!');
  assert.ok(v1.save, `verify(latest) must return save 2 to save! got: ${JSON.stringify(v1)}`);

  // Simulate a LOST answer on save 2 (503 -> may still arrive): verify(latest) MUST wait
  // ("a write of the Sheet may still be on its way") and NOT hand back save 2 yet!
  const send503NotLanded = () => {
    const id = `write_${callNum += 1}`;
    const event = {
      session_id: session, tool_name: SHEETS_WRITE, tool_use_id: id,
      tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] },
    };
    const pre = fillWrite({ ...event, hook_event_name: 'PreToolUse' }, { project, now: tick(), lockRoot });
    assert.ok(pre?.hookSpecificOutput?.updatedInput);
    endWrite({ ...event, hook_event_name: 'PostToolUseFailure', error: '503 UNAVAILABLE' }, { project });
  };
  send503NotLanded();
  const vWait = runClaudeFind('verify', { writes: 'latest' });
  assert.equal(vWait.ok, false, 'in-flight 503 save 2 must not answer ok');
  assert.equal(vWait.save, undefined, 'in-flight 503 save 2 must wait, not hand out save 2 at once');
  assert.match(vWait.reason, /still be on its way|Wait \d+ minute/i, `expected wait message, got: ${vWait.reason}`);

  // Once the 3-minute wait window has passed without the write landing, verify(latest) hands save 2 back from the ledger;
  // and if the next SAVE gets a lost 503 answer AFTER landing in the Sheet, verify(latest) sees it landed and answers ok!
  const readsDir = join(project, '.tapjob', 'reads');
  for (const f of readdirSync(readsDir)) {
    if (!f.endsWith('.writing')) continue;
    const p = join(readsDir, f);
    const obj = JSON.parse(readFileSync(p, 'utf8'));
    obj.at = new Date(Date.parse(obj.at) - 4 * 60_000).toISOString();
    writeFileSync(p, JSON.stringify(obj));
  }
  const vLost = runClaudeFind('verify', { writes: 'latest' });
  assert.equal(vLost.ok, false, 'lost save 2 must not answer ok');
  assert.ok(vLost.save, `after wait window, lost save 2 should hand save 2 back from the ledger: ${JSON.stringify(vLost)}`);
  sendSave(SAVE_REQUEST, { lost: true, landedAnyway: true }); // landed in Sheet, answer lost (503)!

  const v2 = runClaudeFind('verify', { writes: 'latest' });
  assert.equal(v2.ok, true, `after save 2 landed with lost answer, verify(latest) should be ok: ${v2.reason}`);
  // Both ApplicationHistory rows are now in the Sheet and job G is whole!
  const snapAfterRaw = connector.call('get_spreadsheet', { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS });
  const snapAfter = typeof snapAfterRaw === 'string' ? JSON.parse(snapAfterRaw) : snapAfterRaw;
  const histSheet = (snapAfter.content ?? snapAfter).sheets.find((s) => s.properties.title === 'ApplicationHistory');
  assert.equal(histSheet.data[0].rowData.length - 1, 2, 'both save 1 and save 2 rows must be in ApplicationHistory');

  // New session after save 1 lands without save 2: fresh session sees jG still not whole and settles it!
  const root2 = mkdtempSync(join(tmpdir(), 'tapjob-fix1-f2-new-'));
  t.after(() => rmSync(root2, { recursive: true, force: true }));
  const project2 = join(root2, 'project');
  const lockRoot2 = join(root2, 'locks');
  mkdirSync(join(project2, '.tapjob'), { recursive: true });
  const conn2 = createClaudeConnector({ address: ME });
  const all2 = recordsV2();
  all2.Profile = [...all2.Profile.filter((r) => r.key !== 'search' && r.key !== 'historyCoverage'), { ...SEARCH_SETTING }];
  const jG2 = all2.Jobs.find((j) => j.jobId === ids.job.G);
  const miss2 = makeSoundRow(jG2, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail' });
  jG2.historyRows = formatHistoryRows('', [miss2]);
  jG2.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
  const tabs2 = tabList.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all2[title] ?? [], { version: 2 }) }));
  const sheet2 = conn2.add(ME, 'Tapjob - F2 NewSess', { tabs: tabs2 });
  writeFileSync(join(project2, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, deviceId: ids.device, mailbox: ME, sheetId: sheet2.id, writerEpoch: 1, active: true,
  }));
  const run2 = (sess, cmd, extra = {}) => {
    let taken;
    const readId = `r2_${callNum += 1}`;
    const req = { spreadsheetId: sheet2.id, includeGridData: true, fields: READ_FIELDS };
    fillRead({ session_id: sess, hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_input: { spreadsheetId: sheet2.id }, tool_use_id: readId }, { project: project2, now: tick(), lockRoot: lockRoot2 });
    const resp = conn2.call('get_spreadsheet', req);
    const out = keepRead({
      session_id: sess, transcript_path: join(root2, 't.jsonl'), cwd: project2,
      hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: req, tool_response: resp,
      tool_use_id: readId,
    }, { project: project2, now: tick(), lockRoot: lockRoot2 }).hookSpecificOutput.updatedMCPToolOutput;
    const readName = /Its name is "([\w-]+)"/.exec(out)[1];
    const raw = find(cmd, { root: project2, read: readName, file: { id: sheet2.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' }, now: tick(), ...extra }, {
      session: sess, lockRoot: lockRoot2, versions: [1, 2], onRead: (r) => { taken = r; },
    });
    if (taken && raw.writes) {
      const { writes, ...answer } = raw;
      return keepSave(answer, { ...writes, writes }, { session: sess, project: project2, taken, step: cmd, now: tick(), lockRoot: lockRoot2 });
    }
    return raw;
  };
  const send2 = (sess, reqObj = SAVE_REQUEST) => {
    const id = `w2_${callNum += 1}`;
    const ev = { session_id: sess, tool_name: SHEETS_WRITE, tool_use_id: id, tool_input: { spreadsheetId: sheet2.id, requests: [reqObj] } };
    const pre = fillWrite({ ...ev, hook_event_name: 'PreToolUse' }, { project: project2, now: tick(), lockRoot: lockRoot2 });
    assert.ok(pre?.hookSpecificOutput?.updatedInput, JSON.stringify(pre));
    const resp = conn2.call('update_spreadsheet', pre.hookSpecificOutput.updatedInput);
    endWrite({ ...ev, hook_event_name: 'PostToolUse', tool_response: resp }, { project: project2 });
  };
  const l1 = run2('sess-A', 'lock');
  send2('sess-A');
  const pl1 = run2('sess-A', 'plan', {
    runId: l1.runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      answered: true, mail: { checked: true, complete: true, noMail: 'No receipts in mailbox' }, sources: [{ name: 'mail', read: true, from: '2026-12-01', to: '2026-12-23' }],
      entries: [
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-01', disposition: 'applied', evidence: 'old mail', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-05', disposition: 'rejected', evidence: 'rej mail', confidence: 'confirmed' },
      ],
    },
  });
  assert.equal(pl1.ok, true);
  send2('sess-A'); // ONLY save 1 lands! Session A unlocks and ends before save 2!
  const u1 = run2('sess-A', 'unlock', { runId: l1.runId, stop: 'stopped before save 2' });
  assert.equal(u1.ok, true);
  send2('sess-A');

  // New session B checks: sees jG still not whole and historyCoverage still unconfirmed, then runs plan and fills save 2!
  const chkB = run2('sess-B', 'check');
  assert.equal(chkB.ok, true, chkB.reason);
  assert.ok(chkB.historyQuestion?.unsettled?.some((q) => q.jobId === ids.job.G && q.repair), 'new session must still see jG un-repaired when save 2 never ran');
  const l2 = run2('sess-B', 'lock');
  send2('sess-B');
  const pl2 = run2('sess-B', 'plan', {
    runId: l2.runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      answered: true, mail: { checked: true, complete: true, noMail: 'No receipts in mailbox' }, sources: [{ name: 'mail', read: true, from: '2026-12-01', to: '2026-12-23' }],
      entries: [
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-01', disposition: 'applied', evidence: 'old mail', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-05', disposition: 'rejected', evidence: 'rej mail', confidence: 'confirmed' },
      ],
    },
  });
  assert.equal(pl2.ok, true, pl2.reason);
  send2('sess-B');
  let vB = run2('sess-B', 'verify', { writes: 'latest' });
  while (!vB.ok) {
    assert.ok(vB.save, `unexpected verify failure in sess-B: ${vB.reason}`);
    send2('sess-B');
    vB = run2('sess-B', 'verify', { writes: 'latest' });
  }
  assert.equal(vB.ok, true);
  const snapBRaw = conn2.call('get_spreadsheet', { spreadsheetId: sheet2.id, includeGridData: true, fields: READ_FIELDS });
  const snapB = typeof snapBRaw === 'string' ? JSON.parse(snapBRaw) : snapBRaw;
  const histB = (snapB.content ?? snapB).sheets.find((s) => s.properties.title === 'ApplicationHistory');
  assert.equal(histB.data[0].rowData.length - 1, 2, 'new session B restored the missing save 2 row');
});

// ============================================================================
// Finding 3: Retry of mixed search ALWAYS puts Jobs before ApplicationHistory
// ============================================================================

test('F3: retry of mixed search (new job with event + existing job evidence) always puts Jobs before ApplicationHistory', async (t) => {
  const h = makeFindEnv(t);
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  await h.apply(locked.writes);
  const { runId } = locked;

  // Plan adds BOTH a new job with an event AND evidence on existing job F
  const planned = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [
        { employer: 'Employer F', role: 'Example Role', postingId: 'P-F', url: 'https://jobs.example.test/F', date: '2026-12-01', disposition: 'applied', evidence: 'mail f', confidence: 'confirmed' },
        { employer: 'Brand New Co', role: 'Staff Eng', postingId: 'BN-1', url: 'https://bn.example.test/1', date: '2026-12-02', disposition: 'applied', evidence: 'mail new', confidence: 'confirmed' },
      ],
    },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(planned.ok, true, planned.reason);

  // Cut after `before` only (neither Jobs nor ApplicationHistory appended yet!) -> call verify!
  for (const u of planned.writes.before ?? []) await h.services.sheet.updateCells([u]);
  const v = find('verify', { ...(await h.read()), writes: planned.writes }, { lockRoot: h.lockRoot, versions: h.versions });
  assert.equal(v.ok, false);
  const appendOrder = v.writes.appends.map((a) => a.tab);
  const jobsIdx = appendOrder.indexOf('Jobs');
  const histIdx = appendOrder.indexOf('ApplicationHistory');
  assert.ok(jobsIdx >= 0 && histIdx > jobsIdx, `Jobs must come before ApplicationHistory in retry appends, got: ${JSON.stringify(appendOrder)}`);
});

// ============================================================================
// Finding 4: Site warning in evidence WITHOUT 'history' blocker still holds job!
// ============================================================================

test('F4: site warning in evidence without history blocker (cut mid-park) holds job, shows in texts/questions/mark, and lifts on notApplied', async (t) => {
  const world = createWorld({ version: 2, steps: { ...batch } });
  t.after(() => world.cleanup());
  await startRun(world);

  const parked = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site warned you applied' });
  assert.equal(parked.ok, true);
  // Apply `before` + ONLY the `evidence` cell (cut right before `blockers` lands!)
  await world.save({
    before: parked.before,
    updates: parked.updates.filter((u) => u.tab === 'Applications' && u.header === 'evidence'),
  });

  const store = await world.store();
  const jobF = store.jobs.find((j) => j.jobId === ids.job.F);
  const appF = store.applications.find((a) => a.applicationId === ids.app.F);
  assert.equal(appF.blockers.includes('history'), false, 'blocker has not landed yet');
  assert.equal(appF.evidence.filter((e) => e.kind === 'historyWarning').length, 1);

  // Job MUST still be held!
  const b = barred(store, jobF, world.now());
  assert.ok(b, 'open historyWarning without blocker must still bar the job!');
  assert.equal(b.kind, 'history');
  assert.equal(b.ask[0].jobId, ids.job.F);
  independentCheckReadableTexts(store, 'F4 mid-park');

  // Answering notApplied with the mark lifts the open warning!
  const ans = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: b.ask[0].mark }] });
  assert.equal(ans.ok, true, ans.reason);
  await world.save(ans);
  const after = await world.store();
  assert.equal(barred(after, after.jobs.find((j) => j.jobId === ids.job.F), world.now()), null);
  await stopRun(world);
});

// ============================================================================
// Finding 5: find.mjs verify refuses STALE_MARK and NEVER erases a newer warning
// ============================================================================

test('F5: find verify refuses with STALE_MARK when a newer site warning arrived, and writes nothing', async (t) => {
  const h = makeFindEnv(t, {
    change: (all) => {
      const aF = all.Applications.find((a) => a.applicationId === ids.app.F);
      aF.state = 'parked';
      aF.blockers = ['history'];
      aF.evidence.push({ at: '2026-12-23T22:00:00.000Z', kind: 'historyWarning', detail: 'First site warning' });
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  await h.apply(locked.writes);
  const { runId } = locked;

  const s0 = loadStore(await readSnapshot(h.services), V2);
  const mark1 = buildHistoryMark(s0, s0.jobs.find((j) => j.jobId === ids.job.F), { now: h.now() });

  // Plan notApplied for F (produces warningDenials in writes), do NOT apply writes yet
  const planned = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(planned.ok, true, planned.reason);

  // Meanwhile, a NEWER site warning arrives on Application F!
  const snap = await readSnapshot(h.services);
  const appTable = parseTable('Applications', snap.tabs.Applications.pages[0].values, { version: 2 });
  const appF = appTable.records.find((a) => a.applicationId === ids.app.F);
  const newerEv = [...appF.evidence, { at: '2026-12-23T22:45:00.000Z', kind: 'historyWarning', detail: 'Second site warning' }];
  await h.services.sheet.updateCells([{ tab: 'Applications', row: appF._row, column: appTable.columns.evidence, header: 'evidence', value: JSON.stringify(newerEv) }]);

  // verify MUST refuse (STALE_MARK) and NEVER emit writes that overwrite the newer warning!
  const v = find('verify', { ...(await h.read()), writes: planned.writes }, { lockRoot: h.lockRoot, versions: h.versions });
  assert.equal(v.ok, false);
  assert.equal(v.writes, undefined, 'verify must return no writes on stale mark');
  assert.match(v.reason, /changed|ask the person/i);
});

// ============================================================================
// Finding 6: Simulated job preserves old history cell (e.g. '[]'), so mark & texts match real read!
// ============================================================================

test('F6: valid [] old history cell yields matching simulated texts and an accepted mark (not STALE_MARK)', async (t) => {
  const h = makeFindEnv(t, {
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      // Migrated job whose frozen old `history` cell is literally '[]' (valid empty JSON!)
      jF.oldHistory = '[]';
      jF.historyRows = oldHistoryDigest('[]');
      jF.applicationStatus = APPLICATION_STATUS.NONE;
    },
  });
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  await h.apply(locked.writes);
  const { runId } = locked;

  // Add an ambiguous entry to jF AND a new candidate at Employer F -> plan returns summary.ask with mark!
  const p1 = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'],
    candidates: [{
      source: 'careers', pass: 1, sourceKind: 'careers', employer: 'Employer F', title: 'Support Engineer',
      location: 'Remote (US)', postingId: 'P-F-NEW', url: 'https://jobs.example.test/F-new', aliases: [],
      destination: { trusted: true, open: true }, checkedAt: NOW, titleMatch: 'yes', locationMatch: 'yes',
      jurisdiction: 'US', eligibility: [], mustHaves: [], pay: {}, fit: 'strong', reason: 'Good fit',
      requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' },
    }],
    passes: [],
    history: {
      entries: [{ employer: 'Employer F', role: 'Example Role', postingId: 'P-F', url: 'https://jobs.example.test/F', date: '2026-12-10', disposition: 'applied', evidence: 'mail', confidence: 'ambiguous' }],
    },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(p1.ok, true, p1.reason);
  await h.apply(p1.writes);

  // Also verify simulated applicationStatus matches the next read (Needs review, NOT Ended)
  const afterP1 = await h.store();
  assert.equal(afterP1.jobs.find((j) => j.jobId === ids.job.F).applicationStatus, APPLICATION_STATUS.NEEDS_REVIEW);
  assert.equal(afterP1.historyIntegrity.get(ids.job.F).whole, true, 'valid [] oldHistory must remain whole');

  const askF = p1.summary.ask.find((a) => a.jobId === ids.job.F);
  assert.ok(askF, 'plan must ask about ambiguous entry on F');
  // The mark returned by plan MUST be accepted on the very next read!
  const p2 = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: { resolutions: [{ jobId: ids.job.F, outcome: 'rejected', date: '2026-12-12', mark: askF.mark }] },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(p2.ok, true, `mark from plan on [] oldHistory cell was refused: ${p2.reason}`);
  await h.apply(p2.writes);
  const afterP2 = await h.store();
  assert.equal(afterP2.historyIntegrity.get(ids.job.F).whole, true);
  assert.equal(afterP2.jobs.find((j) => j.jobId === ids.job.F).applicationStatus, APPLICATION_STATUS.ENDED);
});

// ============================================================================
// Finding 7: employerHistory covering text when one count falls and another rises
// ============================================================================

test('F7: employerHistory writes covering text in before when one count rises and another falls, then final text in after', () => {
  const sBefore = loadStore(snapshotV2((all) => {
    const jB = all.Jobs.find((j) => j.jobId === ids.job.B);
    jB.applicationStatus = APPLICATION_STATUS.APPLIED;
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
  }), V2);
  // Bounce moves app B from emailed (Open: 1.) -> uncertain (Not confirmed: 1.)
  const sAfter = {
    ...sBefore,
    applications: sBefore.applications.map((a) => (a.applicationId === ids.app.B ? { ...a, state: 'uncertain' } : a)),
  };
  const updates = [];
  const res = planReadableUpdates(sBefore, sAfter, (tab, id, changes) => {
    const arr = Object.entries(changes).map(([header, value]) => ({ tab, id, header, value }));
    updates.push(...arr);
    return arr;
  });

  const sibBefore = res.before.find((u) => u.id === '00000000-0000-4000-8000-000000000898' && u.header === 'employerHistory');
  const sibAfter = res.after.find((u) => u.id === '00000000-0000-4000-8000-000000000898' && u.header === 'employerHistory');
  assert.ok(sibBefore, 'before must write covering employerHistory text');
  assert.equal(sibBefore.value, 'Not confirmed: 1.');
  assert.equal(sibAfter, undefined, 'higher group Not confirmed: 1. already covers Open: 1. and equals final');

  // Verify independent checker passes with before applied (on BOTH before-records and after-records)!
  const midBefore = { ...sBefore, jobs: sBefore.jobs.map((j) => (j.jobId === '00000000-0000-4000-8000-000000000898' ? { ...j, employerHistory: sibBefore.value } : j.jobId === ids.job.B ? { ...j, applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED } : j)) };
  const midAfter = { ...sAfter, jobs: midBefore.jobs };
  // Fix pre-existing blank fixture statuses in snapshotV2 so independent checker tests B & Sibling B cleanly
  const normalizeOther = (st) => {
    const fixed = { ...st, jobs: st.jobs.map((j) => ({ ...j })) };
    for (const j of fixed.jobs) {
      if (j.jobId !== ids.job.B && j.jobId !== '00000000-0000-4000-8000-000000000898') {
        j.applicationStatus = APPLICATION_STATUS.NOT_CONFIRMED;
        j.employerHistory = 'Not confirmed: 5.';
      }
    }
    return fixed;
  };
  independentCheckReadableTexts(normalizeOther(midBefore), 'F7 before records');
  independentCheckReadableTexts(normalizeOther(midAfter), 'F7 after records');
});

// ============================================================================
// Finding 8: Number or boolean in readable columns opens cleanly and is fixed; other columns stay strict
// ============================================================================

test('F8: number or boolean in applicationStatus or employerHistory opens without error and is fixed on next saving step; other columns stay strict', async (t) => {
  const s = snapshotV2();
  const jRows = s.tabs.Jobs.pages[0].values;
  const statusCol = jRows[0].indexOf('applicationStatus');
  const empCol = jRows[0].indexOf('employerHistory');
  const histRowsCol = jRows[0].indexOf('historyRows');
  jRows[1][statusCol] = 42;
  jRows[1][empCol] = true;

  // Must load cleanly!
  const loaded = loadStore(s, V2);
  assert.equal(loaded.jobs[0].applicationStatus, '42');
  assert.equal(loaded.jobs[0].employerHistory, 'true');

  // Open a real v2 practice world with number/boolean in both readable columns, run a saving step,
  // and assert both columns are put right in the Sheet!
  const world = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      all.Jobs[0].applicationStatus = 42;
      all.Jobs[0].employerHistory = true;
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);
  const saved = await world.step('block', { site: 'slow.example.test' });
  assert.equal(saved.ok, true, saved.reason);
  await world.save(saved);
  await stopRun(world);
  const fixedStore = await world.store();
  assert.notEqual(fixedStore.jobs[0].applicationStatus, '42');
  assert.notEqual(fixedStore.jobs[0].employerHistory, 'true');
  independentCheckReadableTexts(fixedStore, 'F8 after saving step', { exact: true });

  // Other columns (e.g. historyRows) MUST remain strict and throw MALFORMED on number/boolean!
  const bad = structuredClone(s);
  bad.tabs.Jobs.pages[0].values[1][histRowsCol] = true;
  assert.throws(() => loadStore(bad, V2), (err) => err.code === 'MALFORMED');
});

// ============================================================================
// Finding 9: Version 1 keeps exact original lastDate expression
// ============================================================================

test('F9: version 1 barred() keeps exact original lastDate expression', () => {
  const all = records();
  const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
  // Original v1: `job.history.map((h) => h.date).sort().at(-1) ?? ''`
  // With an entry lacking `date` (`undefined`), JS sort puts `undefined` last -> `''` (whereas `lastRealDate` skips it and returns `'2026-12-01'`)!
  jF.history = [
    { source: 'a', date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous' },
    { source: 'b', outcome: 'uncertain', confidence: 'ambiguous' },
  ];
  const s1 = loadStore({ tabs: Object.fromEntries(Object.keys(tabsForVersion(1)).map((tab) => [tab, { pages: [{ startRow: 1, count: 100, values: sheetValues(tab, all[tab]), more: false, grid: { before: 100, after: 100 } }] }])) });
  const b1 = barred(s1, s1.jobs.find((j) => j.jobId === ids.job.F), NOW);
  assert.equal(b1.ask[0].date, '');
  assert.equal(b1.why, 'You may have applied to this before: Example Role. Say whether you did.');
});

// ============================================================================
// Finding 10: start, lock, and unlock write ONLY the lock (never Jobs!)
// ============================================================================

test('F10: run.start, find.lock, and find.unlock write only Profile.lock even when Jobs texts are drifted; stop still fixes texts', async (t) => {
  const world = createWorld({
    version: 2,
    change: (all) => {
      all.Jobs[0].applicationStatus = 'Drifted wrong text';
    },
  });
  t.after(() => world.cleanup());

  const started = await world.step('start');
  assert.equal(started.ok, true);
  assert.equal(started.before, undefined, 'start must not write Jobs before lock');
  assert.ok(started.updates.every((u) => u.tab === 'Profile' && u.id === 'lock'), 'start updates only Profile.lock');
  assert.ok(started.appends.every((a) => a.tab === 'Profile'), 'start appends only Profile.lock');
  world.runId = started.runId;
  await world.save(started);

  // stop runs while holding its own lock -> DOES fix drifted Jobs texts before releasing the lock!
  const stopped = await world.step('stop');
  assert.equal(stopped.ok, true);
  assert.ok(
    [...(stopped.before ?? []), ...stopped.updates].some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus'),
    'stop should reconcile drifted readable text while holding its lock',
  );
  await world.save(stopped);

  // find lock and unlock write ONLY Profile.lock
  const h = makeFindEnv(t, {
    change: (all) => {
      all.Jobs[0].applicationStatus = 'Drifted wrong text';
    },
  });
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(locked.ok, true);
  assert.equal(locked.writes.before, undefined, 'find lock must not write Jobs');
  assert.ok(locked.writes.updates.every((u) => u.tab === 'Profile'), 'find lock writes only Profile');
  await h.apply(locked.writes);

  const unlocked = find('unlock', { ...(await h.read()), runId: locked.runId, stop: 'done' }, { lockRoot: h.lockRoot, versions: h.versions });
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.writes.before, undefined, 'find unlock must not write Jobs');
  assert.ok(unlocked.writes.updates.every((u) => u.tab === 'Profile'), 'find unlock writes only Profile');
});

// ============================================================================
// Finding 11: save1 of two-save plan does NOT write historyCoverage or stale repair ask
// ============================================================================

test('F11: first of two saves does not confirm historyCoverage or ask a question made stale by save 2', async (t) => {
  const h = makeFindEnv(t, {
    change: (all) => {
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
      const jG = all.Jobs.find((j) => j.jobId === ids.job.G);
      const missingRow = makeSoundRow(jG, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail' });
      jG.historyRows = formatHistoryRows('', [missingRow]);
      jG.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  await h.apply(locked.writes);
  const { runId } = locked;

  const planned = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      answered: true,
      sources: [{ name: 'mail', read: true, from: '2026-01-01', to: '2026-12-23' }],
      mail: { checked: true, complete: true },
      entries: [
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-01', disposition: 'applied', evidence: 'old mail', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-05', disposition: 'rejected', evidence: 'rej mail', confidence: 'confirmed' },
      ],
    },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(planned.ok, true, planned.reason);
  assert.ok(planned.writes.ledger?.evidence?.[0]?.stages?.length === 2, 'must split into two stages in the ledger');

  // save1 must NOT write Profile.historyCoverage!
  const covInSave1 = [
    ...(planned.writes.appends.find((a) => a.tab === 'Profile')?.records ?? []).filter((r) => r.key === 'historyCoverage'),
    ...planned.writes.updates.filter((u) => u.tab === 'Profile' && u.id === 'historyCoverage'),
  ];
  assert.equal(covInSave1.length, 0, 'save1 must not write historyCoverage before save2 lands');

  // summary.ask must NOT contain a repair question for jG that save2 immediately heals!
  assert.equal(planned.summary.ask.some((a) => a.jobId === ids.job.G && a.repair), false, 'plan must not ask a repair question made stale by save2');

  // After save1 + remaining ledger saves, historyCoverage IS confirmed (very last) and jG is whole!
  await h.apply(planned.writes);
  let v = find('verify', { ...(await h.read()), writes: planned.writes }, { lockRoot: h.lockRoot, versions: h.versions });
  assert.equal(v.ok, false);
  while (!v.ok) {
    assert.ok(v.writes, v.reason);
    await h.apply(v.writes);
    v = find('verify', { ...(await h.read()), writes: v.writes }, { lockRoot: h.lockRoot, versions: h.versions });
  }
  const sFinal = loadStore(await readSnapshot(h.services), V2);
  assert.equal(sFinal.profile.historyCoverage?.confirmed, true);
  assert.equal(sFinal.historyIntegrity.get(ids.job.G).whole, true);
});

// ============================================================================
// Finding 12: createHistoryIndex matches loader on empty Jobs + no stale cache on in-place mutation
// ============================================================================

test('F12: createHistoryIndex rejects rows when Jobs is empty and never uses a stale cache after in-place row mutation', () => {
  const orphanRow = {
    eventId: '00000000-0000-4000-8000-000000009001',
    jobId: ids.job.A,
    position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail',
    postingMatch: 'exact', role: 'Role', recordedAt: NOW, replaces: [], answerTo: '',
  };
  const emptyJobsStore = { jobs: [], applicationHistory: [orphanRow], profile: { schemaVersion: 2 } };
  const idx = createHistoryIndex(emptyJobsStore);
  assert.equal(idx.valid, false, 'empty Jobs with ApplicationHistory rows must be invalid just like loadApplicationHistory');

  // In-place mutation of a row in store.applicationHistory must be noticed on next planHistoryChange call!
  const s = loadStore(snapshotV2((all) => {
    const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
    const r1 = makeSoundRow(jF, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail 1' });
    all.ApplicationHistory.push(r1);
    jF.historyRows = formatHistoryRows('', [r1]);
  }), V2);
  const jA = s.jobs.find((j) => j.jobId === ids.job.A);
  // First call on valid store succeeds
  const p1 = planHistoryChange(s, jA, { kind: 'evidence', entries: [{ date: '2026-12-02', outcome: 'applied', confidence: 'confirmed', source: 'mail a' }] }, { now: NOW });
  assert.equal(p1.ok, true);
  // Mutate existing row in place so it replaces itself (a cycle!) without changing array ref or length
  s.applicationHistory[0].replaces = [s.applicationHistory[0].eventId];
  const p2 = planHistoryChange(s, jA, { kind: 'evidence', entries: [{ date: '2026-12-03', outcome: 'applied', confidence: 'confirmed', source: 'mail a2' }] }, { now: NOW });
  assert.equal(p2.ok, false, 'in-place row mutation must not be masked by a stale cache');
});

// ============================================================================
// Finding 13: practice/forms/desk.mjs and practice/agent/scripted.mjs apply `before`
// ============================================================================

test('F13: practice/forms/desk.mjs and practice/agent/scripted.mjs execute before writes ahead of appends and updates', async (t) => {
  // 1. Run practice/forms/desk.mjs openDesk(...).step(...) with a synthetic script returning before + appends + updates!
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix2-f13-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  mkdirSync(join(project, '.agents', 'skills'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, sheetId: 'sheet-f13', deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME,
  }));
  writeFileSync(join(base, 'sheet.json'), JSON.stringify([{
    id: 'sheet-f13', title: 'Tapjob - F13', owner: ME, sharedWith: [], trashed: false,
    tabs: {
      Profile: [['key', 'value'], ['schemaVersion', '2']],
      Jobs: [['jobId', 'applicationStatus'], ['j1', 'No application recorded']],
    },
  }]));
  writeFileSync(join(project, '.agents', 'skills', 'fake-before-step.mjs'), `
    process.stdout.write(JSON.stringify({
      ok: true,
      before: [{ tab: 'Jobs', row: 2, column: 1, value: 'BEFORE_COVER' }],
      appends: [{ tab: 'Jobs', values: ['j2', 'APPEND_ROW'] }],
      updates: [{ tab: 'Jobs', row: 2, column: 1, value: 'AFTER_FINAL' }],
    }));
  `);
  const desk = openDesk(base);
  const deskOrder = [];
  const origSet = desk.drive.set.bind(desk.drive);
  const origAppend = desk.drive.append.bind(desk.drive);
  desk.drive.set = (cells) => {
    if (cells?.length) deskOrder.push(`set:${cells.map((c) => c.value).join(',')}`);
    return origSet(cells);
  };
  desk.drive.append = (tab, rows) => {
    if (rows?.length) deskOrder.push(`append:${tab}:${rows.map((r) => r[1]).join(',')}`);
    return origAppend(tab, rows);
  };
  const deskRes = await desk.step('fake-before-step.mjs');
  assert.equal(deskRes.ok, true);
  assert.deepEqual(deskOrder, ['set:BEFORE_COVER', 'append:Jobs:APPEND_ROW', 'set:AFTER_FINAL']);
  assert.equal(desk.drive.sheet().tabs.Jobs[1][1], 'AFTER_FINAL');
  assert.equal(desk.drive.sheet().tabs.Jobs[2][1], 'APPEND_ROW');

  // 2. Run practice/agent/scripted.mjs createScripted(...) with a mocked world returning before + appends + updates!
  const scriptedOrder = [];
  const fakeWorld = {
    project,
    google: null,
    async call(name, input) {
      if (name === 'drive_account') return { result: { address: ME } };
      if (name === 'drive_file') return { result: { id: 'sheet-f13', owner: ME, sharedWith: [], trashed: false } };
      if (name === 'sheet_tabs') return { result: { tabs: [{ title: 'Profile', rowCount: 2 }, { title: 'Answers', rowCount: 1 }, { title: 'Jobs', rowCount: 2 }, { title: 'Applications', rowCount: 1 }, { title: 'Replies', rowCount: 1 }] } };
      if (name === 'sheet_read') {
        return { result: { ranges: input.ranges.map((r) => ({ tab: r.tab, startRow: 1, rowCount: 1, values: [['key', 'value']] })) } };
      }
      if (name === 'sheet_update') {
        scriptedOrder.push(`update:${input.cells.map((c) => c.value).join(',')}`);
        return { result: { ok: true } };
      }
      if (name === 'sheet_append') {
        scriptedOrder.push(`append:${input.tab}:${input.rows.map((r) => r[1]).join(',')}`);
        return { result: { ok: true } };
      }
      if (name === 'mail_search') return { result: { messages: [] } };
      if (name === 'run_script') {
        if (input.input?.step === 'start') {
          return {
            result: {
              output: {
                ok: true, runId: 'run-f13', unfinished: [], mailFirst: [],
                before: [{ tab: 'Jobs', row: 2, column: 1, value: 'BEFORE_COVER' }],
                appends: [{ tab: 'Jobs', rows: [['j2', 'APPEND_ROW']] }],
                updates: [{ tab: 'Jobs', row: 2, column: 1, value: 'AFTER_FINAL' }],
              },
            },
          };
        }
        if (input.input?.step === 'searches') return { result: { output: { ok: true, search: { query: '', from: NOW, through: NOW }, queries: [] } } };
        return { result: { output: { ok: true, screen: 'ok' } } };
      }
      return { result: {} };
    },
  };
  const scripted = createScripted(fakeWorld);
  await scripted('check my receipts', 'receipts');
  assert.deepEqual(scriptedOrder.slice(0, 3), ['update:BEFORE_COVER', 'append:Jobs:APPEND_ROW', 'update:AFTER_FINAL']);
});

// ============================================================================
// Finding 14: Status shows BOTH the other waiting answer AND the damaged history
// ============================================================================

test('F14: statusScreen and jobState show BOTH an open form question and damaged history on the same job', async (t) => {
  const h = makeFindEnv(t, {
    change: (all) => {
      // Job C is already parked with blockers: ['question'] (waiting on startDate answer!)
      // Make Job C's history ALSO damaged (missing row)!
      const jC = all.Jobs.find((j) => j.jobId === ids.job.C);
      const lostRow = makeSoundRow(jC, { position: 1, date: '2026-11-10', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
      jC.historyRows = formatHistoryRows('', [lostRow]);
      jC.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });

  const store = loadStore(await readSnapshot(h.services), V2);
  const jC = store.jobs.find((j) => j.jobId === ids.job.C);
  const js = jobState(store, jC, { now: NOW, here: () => true });
  assert.ok(js.needs.some((n) => n.startsWith('Question:')), `jobState must keep the open question: ${JSON.stringify(js.needs)}`);
  assert.ok(js.needs.some((n) => /Earlier application/i.test(n)), `jobState must also show history review: ${JSON.stringify(js.needs)}`);

  const st = statusScreen({ ...(await h.read()), view: 'needs' }, { lockRoot: h.lockRoot, versions: [1, 2] });
  assert.equal(st.blocked, false);
  assert.match(st.text, /Question:/, 'status screen must show the open question');
  assert.match(st.text, /History records need review|Earlier application/, 'status screen must also show damaged history');
});

// ============================================================================
// Finding 15: Every v2 question names every open site warning it would lift, with date
// ============================================================================

test('F15: every v2 history question names each open site warning it would lift, with its date', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      const r1 = makeSoundRow(jF, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', source: 'mail 1' });
      all.ApplicationHistory.push(r1);
      jF.historyRows = formatHistoryRows('', [r1]);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);
  const p = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says you already applied' });
  await world.save(p);

  const store = await world.store();
  const jF = store.jobs.find((j) => j.jobId === ids.job.F);
  const q = describeHistoryQuestion(store, jF, { now: world.now() });
  assert.ok(Array.isArray(q.siteWarnings) && q.siteWarnings.length === 1, 'question must list open siteWarnings');
  assert.equal(q.siteWarnings[0].date, '2026-12-23');

  const b = barred(store, jF, world.now());
  assert.match(b.why, /site warning.*2026-12-23/i, `barred.why must name the open site warning and date: ${b.why}`);
  await stopRun(world);
});

// ============================================================================
// Missing cases: same-worded repeated warning, real planRetry on v1 & v2, planted faults
// ============================================================================

test('missing cases: same-worded warning repeated is never merged, and real planRetry works identically on v1 and v2', async (t) => {
  // Same-worded warning repeated at the exact same timestamp -> 2 distinct historyWarning entries!
  const world = createWorld({ version: 2, steps: { ...batch } });
  t.after(() => world.cleanup());
  await startRun(world);
  const p1 = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Already applied on site' });
  await world.save(p1);
  const p2 = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Already applied on site' });
  await world.save(p2);
  const appF = await world.row(ids.app.F);
  assert.equal(appF.evidence.filter((e) => e.kind === 'historyWarning').length, 2, 'same-worded warning must not be merged');
  await stopRun(world);

  // Real planRetry on BOTH v1 and v2
  const runRetry = async (version) => {
    const w = createWorld({
      version,
      steps: { ...batch, ...track },
      change: (all) => {
        const aE = all.Applications.find((a) => a.applicationId === ids.app.E);
        aE.state = 'confirmed';
        aE.evidence.push({ at: NOW, kind: 'receipt', detail: 'ok' });
      },
    });
    t.after(() => w.cleanup());
    await startRun(w);
    const mH = manifestFor(ids.app.H);
    const rej = await applyOnce(w, mH, {
      site: () => ({ kind: 'validationRejection', message: 'Fix phone', fields: ['Phone'] }),
    });
    assert.equal(rej.ok, true);
    assert.equal(rej.state, 'rejected');

    // Check mail in this run (late-mail guard) before planning retry
    const mailDone = await reconcileRun(w, { search: { complete: true, from: '2026-12-20T00:00:00Z', through: w.now() }, messages: [] });
    assert.equal(mailDone.ok, true, mailDone.reason);

    const retried = await w.step('planRetry', { applicationId: ids.app.H });
    assert.equal(retried.ok, true, retried.reason);
    await w.save(retried);
    const nxt = await w.step('next', { mode: 'here', applicationId: retried.applicationId });
    assert.equal(nxt.ok, true, nxt.reason);
    const st = await w.store();
    await stopRun(w);
    return { retryAppId: retried.applicationId, nextAppId: nxt.job?.applicationId, statusH: st.jobs.find((j) => j.jobId === ids.job.H).applicationStatus };
  };
  const r1 = await runRetry(1);
  const r2 = await runRetry(2);
  assert.equal(r2.retryAppId, r1.retryAppId);
  assert.equal(r2.nextAppId, r1.nextAppId);
  assert.equal(r2.statusH, APPLICATION_STATUS.NONE);
});

// ============================================================================
// Missing cases: every single-cell cut of parking, warning + rows, mixed search
// cuts with verify + fresh session, all count rise+fall pairs, start/stop beside
// another run, and planted-fault detectors.
// ============================================================================

test('missing case: every single-cell cut of batch.park (blocker:history) holds job, keeps readable texts safe, and settles in a fresh session', async (t) => {
  const world = createWorld({ version: 2, steps: { ...batch } });
  t.after(() => world.cleanup());
  await startRun(world);

  const parked = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Already applied on site' });
  assert.equal(parked.ok, true, parked.reason);
  const ops = [...(parked.before ?? []), ...(parked.updates ?? [])];
  assert.ok(ops.length >= 4);

  const baseSnap = await readSnapshot(world.services);
  const cloneSvc = () => {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(baseSnap.tabs)) {
      cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    }
    return createPracticeServices(cloned, { version: 2 });
  };
  const evIdx = ops.findIndex((u) => u.tab === 'Applications' && u.header === 'evidence');
  assert.ok(evIdx >= 0, 'park must write historyWarning into Applications.evidence');

  for (let k = 1; k <= ops.length; k += 1) {
    const cutSvc = cloneSvc();
    for (const cell of ops.slice(0, k)) await cutSvc.sheet.updateCells([cell]);
    const cutSnap = await readSnapshot(cutSvc);
    const cutStore = loadStore(cutSnap, V2);
    independentCheckReadableTexts(cutStore, `park cut ${k}/${ops.length}`);

    if (k > evIdx) {
      // Once evidence landed, even BEFORE blockers or state landed, the job MUST be held and asked about!
      const jF = cutStore.jobs.find((j) => j.jobId === ids.job.F);
      const b = barred(cutStore, jF, world.now());
      assert.equal(b?.kind, 'history', `cut ${k}: job F must be held once warning evidence landed`);
      assert.ok(b.ask[0].siteWarnings?.length === 1, `cut ${k}: question must name open site warning`);

      // Fresh session settles every cut cleanly (answers notApplied -> next hands out job F)!
      const freshTabs = {};
      for (const [tab, { pages }] of Object.entries(cutSnap.tabs)) {
        freshTabs[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
      }
      freshTabs.Profile = freshTabs.Profile.filter((r) => r.key !== 'lock');
      const fresh = createWorld({
        version: 2,
        steps: { ...batch },
        change: (all) => {
          for (const key of Object.keys(freshTabs)) all[key] = freshTabs[key];
        },
      });
      t.after(() => fresh.cleanup());
      await startRun(fresh);
      const sFresh = await fresh.store();
      const q = describeHistoryQuestion(sFresh, sFresh.jobs.find((j) => j.jobId === ids.job.F), { now: fresh.now() });
      const ans = await fresh.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: q.mark }] });
      assert.equal(ans.ok, true, `cut ${k}: fresh session settle failed: ${ans.reason}`);
      await fresh.save(ans);
      const nxt = await fresh.step('next', { mode: 'away', applicationId: ids.app.F });
      assert.equal(nxt.ok, true);
      assert.equal(nxt.job?.applicationId, ids.app.F, `cut ${k}: fresh session next must hand out F after notApplied`);
      await stopRun(fresh);
    }
  }
  await stopRun(world);
});

test('missing case: site warning together with ApplicationHistory rows settles both cleanly across every cut', async (t) => {
  const world = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      const ev = makeSoundRow(jF, { position: 1, date: '2026-12-10', outcome: 'applied', confidence: 'ambiguous', source: 'old mail' });
      all.ApplicationHistory.push(ev);
      jF.historyRows = formatHistoryRows('', [ev]);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);

  // Add a site warning on the same job F that ALREADY has an ApplicationHistory row
  const parked = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site says applied' });
  assert.equal(parked.ok, true);
  await world.save(parked);

  const sBefore = await world.store();
  assert.equal(sBefore.historyIntegrity.get(ids.job.F).whole, true);
  const q = describeHistoryQuestion(sBefore, sBefore.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() });
  assert.equal(q.siteWarnings?.length, 1);

  const ans = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: q.mark }] });
  assert.equal(ans.ok, true, ans.reason);
  const ops = [
    ...(ans.before ?? []).map((cell) => ({ kind: 'update', cell })),
    ...(ans.appends ?? []).map((a) => ({ kind: 'append', tab: a.tab, record: a.record })),
    ...(ans.updates ?? []).map((cell) => ({ kind: 'update', cell })),
  ];
  const baseSnap = await readSnapshot(world.services);
  for (let k = 1; k <= ops.length; k += 1) {
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(baseSnap.tabs)) cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    for (const op of ops.slice(0, k)) {
      if (op.kind === 'update') await cutSvc.sheet.updateCells([op.cell]);
      else await cutSvc.sheet.appendRecords(op.tab, [op.record]);
    }
    const cutSnap = await readSnapshot(cutSvc);
    const cutStore = loadStore(cutSnap, V2);
    independentCheckReadableTexts(cutStore, `warning+rows cut ${k}/${ops.length}`);

    // Settle EVERY cut in a fresh run repeating the same notApplied answer with the same mark!
    const freshTabs = {};
    for (const [tab, { pages }] of Object.entries(cutSnap.tabs)) freshTabs[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    freshTabs.Profile = freshTabs.Profile.filter((r) => r.key !== 'lock');
    const fresh = createWorld({
      version: 2,
      steps: { ...batch },
      change: (all) => {
        for (const key of Object.keys(freshTabs)) all[key] = freshTabs[key];
      },
    });
    t.after(() => fresh.cleanup());
    await startRun(fresh);
    const settleAns = await fresh.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: q.mark }] });
    assert.equal(settleAns.ok, true, `warning+rows cut ${k}: settle failed: ${settleAns.reason}`);
    await fresh.save(settleAns);
    const settled = await fresh.store();
    assert.equal(settled.historyIntegrity.get(ids.job.F).whole, true, `warning+rows cut ${k}: must be whole after settle`);
    const sRowF = settled.applications.find((a) => a.applicationId === ids.app.F);
    assert.equal(sRowF.state, 'queued', `warning+rows cut ${k}: row F must be queued`);
    assert.deepEqual(sRowF.blockers, [], `warning+rows cut ${k}: blockers must be cleared`);
    assert.equal(sRowF.evidence.filter((e) => e.kind === 'historyDenied').length, 1, `warning+rows cut ${k}: exactly one denial`);
    independentCheckReadableTexts(settled, `warning+rows settled cut ${k}/${ops.length}`, { exact: true });
    await stopRun(fresh);
  }

  await world.save(ans);
  const sAfter = await world.store();
  assert.equal(sAfter.historyIntegrity.get(ids.job.F).whole, true);
  assert.equal(sAfter.jobs.find((j) => j.jobId === ids.job.F).applicationStatus, APPLICATION_STATUS.NONE);
  const rowF = sAfter.applications.find((a) => a.applicationId === ids.app.F);
  assert.equal(rowF.state, 'queued');
  assert.deepEqual(rowF.blockers, []);
  assert.equal(rowF.evidence.filter((e) => e.kind === 'historyDenied').length, 1);
  await stopRun(world);
});

test('missing case: mixed new and existing jobs in one save with verify after EVERY part and fresh session settling', async (t) => {
  const h = makeFindEnv(t);
  const locked = find('lock', await h.read(), { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  await h.apply(locked.writes);
  const { runId } = locked;

  const planned = find('plan', {
    ...(await h.read()), runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
    history: {
      entries: [
        { employer: 'Brand New Inc', role: 'Support Lead', postingId: 'BN-1', url: 'https://bn.example.test/1', date: '2026-12-10', disposition: 'applied', evidence: 'mail 1', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-11', disposition: 'applied', evidence: 'mail 2', confidence: 'ambiguous' },
      ],
    },
  }, { lockRoot: h.lockRoot, newId: h.newId, versions: h.versions });
  assert.equal(planned.ok, true, planned.reason);

  const ops = [
    ...(planned.writes.before ?? []).map((cell) => ({ kind: 'update', cell })),
    ...(planned.writes.appends ?? []).flatMap((a) => a.records.map((record) => ({ kind: 'append', tab: a.tab, record }))),
    ...(planned.writes.updates ?? []).map((cell) => ({ kind: 'update', cell })),
  ];
  const baseSnap = await readSnapshot(h.services);
  const searchFile = join(h.root, '.tapjob', 'search.json');
  const baseSearchJson = readFileSync(searchFile, 'utf8');

  for (let k = 0; k <= ops.length; k += 1) {
    writeFileSync(searchFile, baseSearchJson);
    const cloned = {};
    for (const [tab, { pages }] of Object.entries(baseSnap.tabs)) cloned[tab] = parseTable(tab, pages[0].values, { version: 2 }).records;
    const cutSvc = createPracticeServices(cloned, { version: 2 });
    for (const op of ops.slice(0, k)) {
      if (op.kind === 'update') await cutSvc.sheet.updateCells([op.cell]);
      else await cutSvc.sheet.appendRecords(op.tab, [op.record]);
    }
    const cutStore = loadStore(await readSnapshot(cutSvc), V2);
    independentCheckReadableTexts(cutStore, `mixed cut ${k}/${ops.length}`);

    // Verify completes from EVERY cut and always puts Jobs before ApplicationHistory!
    let curW = planned.writes;
    for (let step = 0; step < 4; step += 1) {
      const snap = await readSnapshot(cutSvc);
      const v = find('verify', {
        root: h.root, binding: h.binding, accounts: await cutSvc.mail.accounts(),
        file: await cutSvc.sheet.fileMetadata(), tabs: snap.tabs, now: h.now(), writes: curW,
      }, { lockRoot: h.lockRoot, versions: h.versions });
      if (v.ok) break;
      assert.ok(v.writes, `cut ${k} step ${step}: verify failed: ${v.reason}`);
      const appTabs = (v.writes.appends ?? []).map((a) => a.tab);
      const jIdx = appTabs.indexOf('Jobs');
      const ahIdx = appTabs.indexOf('ApplicationHistory');
      if (jIdx >= 0 && ahIdx >= 0) assert.ok(jIdx < ahIdx, `cut ${k}: Jobs must precede ApplicationHistory`);
      for (const u of v.writes.before ?? []) await cutSvc.sheet.updateCells([u]);
      for (const a of v.writes.appends ?? []) await cutSvc.sheet.appendRecords(a.tab, a.records);
      for (const u of v.writes.updates ?? []) await cutSvc.sheet.updateCells([u]);
      curW = v.writes;
    }
    const settled = loadStore(await readSnapshot(cutSvc), V2);
    independentCheckReadableTexts(settled, `mixed settled from cut ${k}/${ops.length}`, { exact: true });
    assert.equal(settled.jobs.some((j) => j.employer === 'Brand New Inc'), true);
    assert.equal(settled.historyIntegrity.get(ids.job.G).whole, true);

    // ALSO start a genuinely fresh session (new runId, new lock) directly from cut k and settle!
    const cutOnlySnap = await readSnapshot(createPracticeServices(cloned, { version: 2 }));
    const cutFreshSvc = createPracticeServices(
      Object.fromEntries(Object.entries(cutOnlySnap.tabs).map(([tab, { pages }]) => [tab, parseTable(tab, pages[0].values, { version: 2 }).records])),
      { version: 2 },
    );
    for (const op of ops.slice(0, k)) {
      if (op.kind === 'update') await cutFreshSvc.sheet.updateCells([op.cell]);
      else await cutFreshSvc.sheet.appendRecords(op.tab, [op.record]);
    }
    const fBase = mkdtempSync(join(tmpdir(), `tapjob-fix2-fresh-${k}-`));
    t.after(() => rmSync(fBase, { recursive: true, force: true }));
    const fRoot = join(fBase, 'project');
    const fLock = join(fBase, 'locks');
    mkdirSync(join(fRoot, '.tapjob'), { recursive: true });
    writeFileSync(join(fRoot, '.tapjob', 'binding.json'), JSON.stringify(h.binding));
    // Clear the crashed run's Sheet lock as takeover/setup would, then start a brand new run!
    const preFreshSnap = await readSnapshot(cutFreshSvc);
    const profVals = preFreshSnap.tabs.Profile.pages[0].values;
    const lockIdx = profVals.findIndex((r, i) => i > 0 && r[0] === 'lock');
    if (lockIdx > 0) await cutFreshSvc.sheet.updateCells([{ tab: 'Profile', row: lockIdx + 1, column: profVals[0].indexOf('value'), value: '' }]);
    const freshRead = async () => ({
      root: fRoot, binding: h.binding, accounts: await cutFreshSvc.mail.accounts(),
      file: await cutFreshSvc.sheet.fileMetadata(), tabs: (await readSnapshot(cutFreshSvc)).tabs, now: h.now(),
    });
    let fSeq = 7000 + k * 10;
    const fNewId = () => `00000000-0000-4000-8000-${String(fSeq += 1).padStart(12, '0')}`;
    const fLockRes = find('lock', await freshRead(), { lockRoot: fLock, newId: fNewId, versions: h.versions });
    assert.equal(fLockRes.ok, true, `fresh session cut ${k} lock: ${fLockRes.reason}`);
    assert.notEqual(fLockRes.runId, runId, 'fresh session must start a genuinely new run');
    for (const u of fLockRes.writes.updates ?? []) await cutFreshSvc.sheet.updateCells([u]);
    for (const a of fLockRes.writes.appends ?? []) await cutFreshSvc.sheet.appendRecords(a.tab, a.records);
    const fPlan = find('plan', {
      ...(await freshRead()), runId: fLockRes.runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
      history: {
        entries: [
          { employer: 'Brand New Inc', role: 'Support Lead', postingId: 'BN-1', url: 'https://bn.example.test/1', date: '2026-12-10', disposition: 'applied', evidence: 'mail 1', confidence: 'confirmed' },
          { employer: 'Employer G', role: 'Example Role', postingId: 'P-G', url: 'https://jobs.example.test/G', date: '2026-12-11', disposition: 'applied', evidence: 'mail 2', confidence: 'ambiguous' },
        ],
      },
    }, { lockRoot: fLock, newId: fNewId, versions: h.versions });
    assert.equal(fPlan.ok, true, `fresh session cut ${k} plan: ${fPlan.reason}`);
    let fw = fPlan.writes;
    for (let step = 0; step < 4; step += 1) {
      for (const u of fw.before ?? []) await cutFreshSvc.sheet.updateCells([u]);
      for (const a of fw.appends ?? []) await cutFreshSvc.sheet.appendRecords(a.tab, a.records);
      for (const u of fw.updates ?? []) await cutFreshSvc.sheet.updateCells([u]);
      const fv = find('verify', { ...(await freshRead()), writes: fw }, { lockRoot: fLock, versions: h.versions });
      if (fv.ok) break;
      assert.ok(fv.writes, `fresh session cut ${k} verify: ${fv.reason}`);
      fw = fv.writes;
    }
    const fStore = loadStore(await readSnapshot(cutFreshSvc), V2);
    assert.equal(fStore.jobs.some((j) => j.employer === 'Brand New Inc'), true, `fresh session cut ${k}`);
    assert.equal(fStore.historyIntegrity.get(ids.job.G).whole, true, `fresh session cut ${k}: G whole`);
    const bnJob = fStore.jobs.find((j) => j.employer === 'Brand New Inc');
    assert.equal(fStore.historyIntegrity.get(bnJob.jobId).whole, true, `fresh session cut ${k}: Brand New Inc whole`);
    independentCheckReadableTexts(fStore, `mixed fresh session settled cut ${k}/${ops.length}`, { exact: true });
  }
});

test('missing case: employerHistory counts that rise and fall together across all group combinations', () => {
  const cases = [
    {
      name: 'Open -> Needs review',
      setupBefore: (all, target, sib) => {
        const ev = makeSoundRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' });
        all.ApplicationHistory.push(ev);
        target.historyRows = formatHistoryRows('', [ev]);
        target.applicationStatus = APPLICATION_STATUS.APPLIED;
        sib.employerHistory = 'Open: 1.';
      },
      setupAfter: (all, target, sib) => {
        const ev = makeSoundRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' });
        const miss = makeSoundRow(target, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' });
        all.ApplicationHistory.push(ev);
        target.historyRows = formatHistoryRows('', [ev, miss]);
        target.applicationStatus = APPLICATION_STATUS.APPLIED;
        sib.employerHistory = 'Open: 1.';
      },
      expectedBefore: 'Needs review: 1.',
      expectedAfter: undefined,
    },
    {
      name: 'Needs review -> Open',
      setupBefore: (all, target, sib) => {
        const ev = makeSoundRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous' });
        all.ApplicationHistory.push(ev);
        target.historyRows = formatHistoryRows('', [ev]);
        target.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
        sib.employerHistory = 'Needs review: 1.';
      },
      setupAfter: (all, target, sib) => {
        const ev = makeSoundRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous' });
        const rep = makeSoundRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', replaces: [ev.eventId] });
        all.ApplicationHistory.push(ev, rep);
        target.historyRows = formatHistoryRows('', [ev, rep]);
        target.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
        sib.employerHistory = 'Needs review: 1.';
      },
      expectedBefore: undefined,
      expectedAfter: 'Open: 1.',
    },
    {
      name: 'Not confirmed -> Open',
      setupBefore: (all, target, sib) => {
        all.Applications.push({ ...all.Applications.find((a) => a.applicationId === ids.app.E), applicationId: '00000000-0000-4000-8000-000000008811', attemptId: '00000000-0000-4000-8000-000000008819', jobId: target.jobId, state: 'submitting' });
        target.applicationStatus = APPLICATION_STATUS.NOT_CONFIRMED;
        sib.employerHistory = 'Not confirmed: 1.';
      },
      setupAfter: (all, target, sib) => {
        all.Applications.push({ ...all.Applications.find((a) => a.applicationId === ids.app.E), applicationId: '00000000-0000-4000-8000-000000008811', attemptId: '00000000-0000-4000-8000-000000008819', jobId: target.jobId, state: 'submitted' });
        target.applicationStatus = APPLICATION_STATUS.NOT_CONFIRMED;
        sib.employerHistory = 'Not confirmed: 1.';
      },
      expectedBefore: undefined,
      expectedAfter: 'Open: 1.',
    },
    {
      name: 'Open -> Not confirmed',
      setupBefore: (all, target, sib) => {
        all.Applications.push({ ...all.Applications.find((a) => a.applicationId === ids.app.A), applicationId: '00000000-0000-4000-8000-000000008812', attemptId: '00000000-0000-4000-8000-000000008820', jobId: target.jobId, state: 'submitted' });
        target.applicationStatus = APPLICATION_STATUS.APPLIED;
        sib.employerHistory = 'Open: 1.';
      },
      setupAfter: (all, target, sib) => {
        all.Applications.push({ ...all.Applications.find((a) => a.applicationId === ids.app.A), applicationId: '00000000-0000-4000-8000-000000008812', attemptId: '00000000-0000-4000-8000-000000008820', jobId: target.jobId, state: 'uncertain' });
        target.applicationStatus = APPLICATION_STATUS.APPLIED;
        sib.employerHistory = 'Open: 1.';
      },
      expectedBefore: 'Not confirmed: 1.',
      expectedAfter: undefined,
    },
  ];
  const rec = (tab, id, changes) => Object.entries(changes).map(([header, value]) => ({ tab, id, header, value }));
  for (const c of cases) {
    const build = (fn) => loadStore(snapshotV2((all) => {
      const target = all.Jobs.find((j) => j.jobId === ids.job.G);
      const sib = { ...target, jobId: '00000000-0000-4000-8000-000000008899', title: 'Sib G', postingId: 'P-G-SIB', url: 'https://g.example.test/sib', applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY };
      all.Jobs.push(sib);
      fn(all, target, sib);
    }), V2);
    const sBefore = build(c.setupBefore);
    const sAfter = build(c.setupAfter);
    const planned = planReadableUpdates(sBefore, sAfter, rec);
    const sibId = '00000000-0000-4000-8000-000000008899';
    const bUp = planned.before.find((u) => u.id === sibId && u.header === 'employerHistory');
    const aUp = planned.after.find((u) => u.id === sibId && u.header === 'employerHistory');
    assert.equal(bUp?.value, c.expectedBefore, `${c.name}: wrong before covering text`);
    assert.equal(aUp?.value, c.expectedAfter, `${c.name}: wrong after final text`);
    // Verify with independent checker BOTH before and after records!
    const midBefore = structuredClone(sBefore);
    if (bUp) midBefore.jobs.find((j) => j.jobId === sibId).employerHistory = bUp.value;
    independentCheckReadableTexts(midBefore, `${c.name} before records`);
    const midAfter = structuredClone(sAfter);
    if (bUp) midAfter.jobs.find((j) => j.jobId === sibId).employerHistory = bUp.value;
    const statusUp = planned.before.find((u) => u.id === ids.job.G && u.header === 'applicationStatus');
    if (statusUp) midAfter.jobs.find((j) => j.jobId === ids.job.G).applicationStatus = statusUp.value;
    independentCheckReadableTexts(midAfter, `${c.name} after records`);
    const finalDone = structuredClone(midAfter);
    if (aUp) finalDone.jobs.find((j) => j.jobId === sibId).employerHistory = aUp.value;
    const statusAfter = planned.after.find((u) => u.id === ids.job.G && u.header === 'applicationStatus');
    if (statusAfter) finalDone.jobs.find((j) => j.jobId === ids.job.G).applicationStatus = statusAfter.value;
    independentCheckReadableTexts(finalDone, `${c.name} exact final`, { exact: true });
  }
});

test('missing case: start and stop beside another run never touch Jobs outside own lock', async (t) => {
  const worldA = createWorld({ version: 2, steps: { ...batch } });
  t.after(() => worldA.cleanup());
  await startRun(worldA);
  // Run A parks job F with a site warning (writes Jobs readable text under its own lock)
  const parked = await worldA.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Site warning from Run A' });
  await worldA.save(parked);

  // Another run B tries to start against the Sheet while Run A holds the lock -> refused, writes nothing
  const refused = await worldA.step('start', { runId: '00000000-0000-4000-8000-000000009901' });
  assert.equal(refused.ok, false);
  assert.equal(refused.before, undefined);
  assert.equal(refused.updates, undefined);

  // Run A stops while holding its lock: fixes any drifted Jobs text before giving back lock
  const snap = await readSnapshot(worldA.services);
  const jRow = snap.tabs.Jobs.pages[0].values;
  const col = jRow[0].indexOf('applicationStatus');
  const idxF = jRow.findIndex((r) => r[0] === ids.job.F);
  await worldA.services.sheet.updateCells([{ tab: 'Jobs', row: idxF + 1, column: col, value: APPLICATION_STATUS.NONE }]);
  const stopped = await worldA.step('stop');
  assert.equal(stopped.ok, true);
  assert.ok([...(stopped.before ?? []), ...stopped.updates].some((u) => u.tab === 'Jobs' && u.header === 'applicationStatus'));
  await worldA.save(stopped);
  await worldA.step('stopped');
  const afterStop = await worldA.store();
  assert.equal(afterStop.jobs.find((j) => j.jobId === ids.job.F).applicationStatus, APPLICATION_STATUS.NEEDS_REVIEW);
});

test('planted faults: (a) batch answer saving rows before historyRows fails cut safety, (b) merging same-worded warnings fails', async (t) => {
  // Planted fault (a): suppose a buggy batch answer put ApplicationHistory append BEFORE Jobs.historyRows!
  // If cut right after the append (before historyRows updates), the job has an UNLISTED row!
  // On a sound job with an ambiguous row, answering 'rejected' and writing rows BEFORE historyRows
  // means cutting before historyRows leaves the job NOT WHOLE, while its readable text wasn't raised or
  // the order violates the contract (historyRows MUST precede ApplicationHistory rows in `before`).
  const world = createWorld({
    version: 2,
    steps: { ...batch },
    change: (all) => {
      const jF = all.Jobs.find((j) => j.jobId === ids.job.F);
      const ev = makeSoundRow(jF, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', source: 'mail' });
      all.ApplicationHistory.push(ev);
      jF.historyRows = formatHistoryRows('', [ev]);
      jF.applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
    },
  });
  t.after(() => world.cleanup());
  await startRun(world);
  const st = await world.store();
  const q = describeHistoryQuestion(st, st.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() });
  const ans = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'rejected', date: '2026-12-10', mark: q.mark }] });
  assert.equal(ans.ok, true);

  const checkBatchAnswerOrder = (answer) => {
    const hasHistRowAppend = (answer.appends ?? []).some((a) => a.tab === 'ApplicationHistory');
    const hasListBefore = (answer.before ?? []).some((u) => u.tab === 'Jobs' && u.header === 'historyRows');
    const hasListAfter = (answer.updates ?? []).some((u) => u.tab === 'Jobs' && u.header === 'historyRows');
    assert.ok(!hasHistRowAppend || (hasListBefore && !hasListAfter), 'batch answer MUST write Jobs.historyRows in before, ahead of ApplicationHistory rows');
  };
  // Real answer passes!
  checkBatchAnswerOrder(ans);
  // Planted fault: move historyRows from before to updates (after appends) -> MUST FAIL!
  const plantedAnswer = {
    ...ans,
    before: (ans.before ?? []).filter((u) => !(u.tab === 'Jobs' && u.header === 'historyRows')),
    updates: [...(ans.updates ?? []), ...(ans.before ?? []).filter((u) => u.tab === 'Jobs' && u.header === 'historyRows')],
  };
  assert.throws(() => checkBatchAnswerOrder(plantedAnswer), /MUST write Jobs\.historyRows in before/);

  // Planted fault (b): merging two same-worded site warnings into one -> fails!
  const checkRepeatedWarningsNotMerged = (evidenceList) => {
    const warnings = evidenceList.filter((e) => e.kind === 'historyWarning');
    assert.equal(warnings.length, 2, 'two same-worded site warnings must produce 2 separate historyWarning entries');
  };
  const p1 = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Same warning text' });
  await world.save(p1);
  const p2 = await world.step('park', { applicationIds: [ids.app.F], blocker: 'history', nextAction: 'Same warning text' });
  await world.save(p2);
  const realRow = await world.row(ids.app.F);
  checkRepeatedWarningsNotMerged(realRow.evidence);
  // Planted fault: deduplicated evidence list with only 1 warning -> MUST FAIL!
  const mergedEvidence = realRow.evidence.filter((e, i, arr) => e.kind !== 'historyWarning' || arr.findIndex((x) => x.kind === 'historyWarning' && x.detail === e.detail) === i);
  assert.throws(() => checkRepeatedWarningsNotMerged(mergedEvidence), /must produce 2 separate historyWarning entries/);
  await stopRun(world);
});

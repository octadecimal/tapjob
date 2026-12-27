// Fix round 8 TDD regression tests: Points 1, 2, 3, and 4.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { localLockState } from '../skills/shared/lib/local-lock.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { MAIL_GAP, RULED_OUT } from '../skills/shared/lib/history.mjs';
import { buildHistoryMark, describeHistoryQuestion, eventIdFor, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';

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

function makePlainEnv(t, { version = 2, includeOldHistory = false, change } = {}) {
  const base = mkdtempSync(join(tmpdir(), `tapjob-fix8-v${version}-`));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = version === 2 ? recordsV2({ includeOldHistory }) : records();
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
    { ...SEARCH_SETTING },
    { key: 'historyCoverage', value: JSON.stringify(COVERED), scope: '', source: 'tapjob', updatedAt: NOW },
  ];
  all.Jobs = [];
  all.Applications = [];
  if (version === 2) all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);
  const tabSet = version === 2 ? V2_TABS : ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
  const services = createPracticeServices(all, { version, includeOldHistory });
  let clock = Date.parse(NOW);
  let seq = 9300;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 1000) => new Date(clock += ms).toISOString();
  const read = async () => ({
    root: project, binding, accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), tabs: (await readSnapshot(services, tabSet)).tabs,
    now: tick(),
  });
  const apply = async (w) => {
    if (!w) return;
    const before = w.before ?? w.writes?.before ?? [];
    const appends = w.appends ?? w.writes?.appends ?? [];
    const updates = w.updates ?? w.writes?.updates ?? [];
    for (const u of before) await services.sheet.updateCells([u]);
    for (const a of appends) await services.sheet.appendRecords(a.tab, a.records ?? [a.record]);
    for (const u of updates) await services.sheet.updateCells([u]);
  };
  const store = async () => loadStore(await readSnapshot(services, tabSet), { tabs: tabSet, versions: version === 2 ? [1, 2] : [1] });
  const findOpts = { project, lockRoot, newId, versions: version === 2 ? [1, 2] : [1] };
  const runEnv = (now) => ({ lockRoot, project, now, versions: version === 2 ? [1, 2] : [1] });
  return { base, project, lockRoot, binding, services, tabSet, tick, read, apply, store, findOpts, runEnv };
}

function makeClaudeV2(t, { session = 'fix8-sess', change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix8-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
    { ...SEARCH_SETTING },
    { key: 'historyCoverage', value: JSON.stringify(COVERED), scope: '', source: 'tapjob', updatedAt: NOW },
  ];
  all.Jobs = [];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);
  const connector = createClaudeConnector({ address: ME });
  const v2Tabs = Object.keys(tabsForVersion(2));
  const tabs = v2Tabs.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
  const sheet = connector.add(ME, 'Tapjob-Fix8', { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  let clock = Date.now() - 20_000;
  let callNum = 0;
  let seq = 9700;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 200) => new Date(clock = Math.min(Date.now(), clock + ms)).toISOString();
  const advanceMs = (ms) => { clock += ms; return new Date(clock).toISOString(); };

  const doRead = (at = tick()) => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } }, { project, now: at });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: at, lockRoot });
  };

  const runFind = (cmd, extra = {}, { at } = {}) => {
    const now = at ?? tick();
    doRead(now);
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now, ...extra,
    }, { session, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      const kept = keepSave(rest, { ...writes, writes }, { session, project, taken, step: cmd, now, lockRoot });
      return { ...kept, _rawWrites: writes };
    }
    return res;
  };

  const sendSave = ({ saveReq = SAVE_REQUEST, cutAfterRequest = Infinity, fail400 = false, at } = {}) => {
    const now = at ?? tick();
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [saveReq] },
    }, { project, now, lockRoot });
    if (filled?.hookSpecificOutput?.permissionDecision === 'deny') {
      return { denied: true, reason: filled.hookSpecificOutput.permissionDecisionReason };
    }
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    const slice = reqs.slice(0, cutAfterRequest);
    const wasCut = cutAfterRequest < reqs.length;
    const resp = slice.length ? connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice }) : JSON.stringify({ spreadsheetId: sheet.id, replies: [] });
    if (wasCut || fail400) {
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project });
    } else {
      endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
    }
    return { denied: false, total: reqs.length, sent: slice.length };
  };

  const readRawTabs = () => Object.fromEntries(V2_TABS.map((title) => {
    const rows = sheet.tabs.find((x) => x.title === title).rows;
    return [title, { pages: [{ startRow: 1, count: rows.length, values: rows, more: false, grid: { before: rows.length, after: rows.length } }] }];
  }));

  const applyDirect = (res) => {
    const before = res.before ?? [];
    const appends = res.appends ?? [];
    const updates = res.updates ?? [];
    for (const u of [...before, ...updates]) {
      const tab = sheet.tabs.find((x) => x.title === u.tab);
      tab.rows[u.row - 1][u.column] = u.value;
    }
    for (const a of appends) {
      const tab = sheet.tabs.find((x) => x.title === a.tab);
      tab.rows.push(a.values);
    }
  };

  const runApply = (fn, extra = {}, { at } = {}) => {
    const now = at ?? tick();
    const res = fn({
      root: project, accounts: [ME],
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false },
      tabs: readRawTabs(), ...extra,
    }, { lockRoot, project, now, session, versions: [1, 2] });
    return res;
  };

  return { base, project, lockRoot, session, sheet, binding, tick, advanceMs, runFind, sendSave, readRawTabs, applyDirect, runApply };
}

// ============================================================================
// Point 1: batch.next makes the same history check as prepare on version 2
// (and leaves version 1 completely unchanged).
// ============================================================================

test('P1 (fix8): batch.next parks and skips a v2 job ruled out by history, an applied answer after settled site denial, and an ambiguous own attempt; hands out normal retries; v1 unchanged', async (t) => {
  // (1a) v2: F approved while a save about F's earlier application arrives later without selection cells; G is clean.
  {
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1'], [ids.job.G, 'r2']] }, count: 2, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'LateHist Co', employerKey: 'latehist-co', title: 'Support Engineer',
          postingId: 'LH-1', url: 'https://lh.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [],
        });
        const appliedRow = makeSoundRow(jF, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
        jF.historyRows = formatHistoryRows('', [appliedRow]);
        jF.applicationStatus = APPLICATION_STATUS.APPLIED;
        jF.employerHistory = NO_EMPLOYER_HISTORY;

        const jG = jobRecord('G', {
          jobId: ids.job.G, employer: 'CleanNext Co', employerKey: 'cleannext-co', title: 'Support Engineer',
          postingId: 'CN-1', url: 'https://cn.example.test/1', listId: ids.list, number: 2, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF, jG];
        all.ApplicationHistory = [appliedRow];
        all.Applications = [
          applicationRecord('F', 'queued', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '' }),
          applicationRecord('G', 'queued', { applicationId: ids.app.G, jobId: ids.job.G, batchId: ids.batch, blockers: [], nextAction: '' }),
        ];
        all.Answers = [];
        all.Replies = [];
      },
    });
    t.after(() => world.cleanup());
    await startRun(world, ids.run);

    const nxt = await world.step('next', { mode: 'away' });
    assert.equal(nxt.ok, true, nxt.reason);
    assert.equal(nxt.job?.jobId, ids.job.G, 'v2 next must skip F and hand out G');
    await world.save(nxt);
    const rowF = await world.row(ids.app.F);
    assert.equal(rowF.state, 'parked', 'F must be parked by next');
    assert.deepEqual(rowF.blockers, ['historyRule']);
    assert.equal(rowF.nextAction, RULED_OUT);
  }

  // (1b) v2: an `applied` answer after a settled site denial keeps its tick; next parks and skips it.
  {
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1'], [ids.job.G, 'r2']] }, count: 2, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'DeniedThenApplied Co', employerKey: 'deniedthenapplied-co', title: 'Support Engineer',
          postingId: 'DTA-1', url: 'https://dta.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const jG = jobRecord('G', {
          jobId: ids.job.G, employer: 'NextClean Co', employerKey: 'nextclean-co', title: 'Support Engineer',
          postingId: 'NC-2', url: 'https://nc2.example.test/1', listId: ids.list, number: 2, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF, jG];
        all.ApplicationHistory = [];
        all.Applications = [
          applicationRecord('F', 'queued', {
            applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
            evidence: [
              { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url },
              { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site said applied' },
              { at: '2026-12-22T10:05:00.000Z', kind: 'historyDenied', mark: 'v2:2026-12-22:1:1::000000000000:0000000000000000', warnings: ['2026-12-22T10:00:00.000Z'] },
            ],
          }),
          applicationRecord('G', 'queued', { applicationId: ids.app.G, jobId: ids.job.G, batchId: ids.batch, blockers: [], nextAction: '' }),
        ];
        all.Answers = [];
        all.Replies = [];
      },
    });
    t.after(() => world.cleanup());
    await startRun(world, ids.run);
    const s0 = await world.store();
    const mark = buildHistoryMark(s0, s0.jobs.find((j) => j.jobId === ids.job.F), { now: world.now() });
    const ans = await world.step('history', { resolutions: [{ jobId: ids.job.F, outcome: 'applied', date: '2026-12-20', mark }] });
    assert.equal(ans.ok, true, ans.reason);
    await world.save(ans);
    assert.equal((await world.store()).jobs.find((j) => j.jobId === ids.job.F).selected, true, 'F keeps its tick after settled denial + applied');

    const nxt = await world.step('next', { mode: 'away' });
    assert.equal(nxt.ok, true, nxt.reason);
    assert.equal(nxt.job?.jobId, ids.job.G, 'next must skip F and hand out G');
    await world.save(nxt);
    const rowF = await world.row(ids.app.F);
    assert.equal(rowF.state, 'parked');
    assert.deepEqual(rowF.blockers, ['historyRule']);
    assert.equal(rowF.nextAction, RULED_OUT);
  }

  // (1c) v2: normal retry (earlier failed row on same job, retry row queued) is STILL handed out.
  {
    const retryId = ids.make(9410);
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        all.Jobs = [jobRecord('F', {
          jobId: ids.job.F, employer: 'Retry Co', employerKey: 'retry-co', title: 'Support Engineer',
          postingId: 'RT-1', url: 'https://rt.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.ApplicationHistory = [];
        all.Applications = [
          applicationRecord('F', 'failed', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '' }),
          applicationRecord('F', 'queued', {
            applicationId: retryId, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
            evidence: [{ at: NOW, kind: 'retryOf', applicationId: ids.app.F, detail: 'Follows failed' }],
          }),
        ];
        all.Answers = [];
        all.Replies = [];
      },
    });
    t.after(() => world.cleanup());
    await startRun(world, ids.run);
    const nxt = await world.step('next', { mode: 'away' });
    assert.equal(nxt.ok, true, nxt.reason);
    assert.equal(nxt.job?.applicationId, retryId, 'normal retry must still be handed out on v2');
  }

  // (1d) v2: ambiguous own attempt (ambiguous history entry on F, uncertain attempt on twin posting, or earlier uncertain row on F) is NOT handed out.
  for (const kind of ['ambiguousHistory', 'uncertainSamePosting', 'uncertainOwnRow']) {
    const retryId = ids.make(9411);
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'AmbigOwn Co', employerKey: 'ambigown-co', title: 'Support Engineer',
          postingId: 'AO-1', url: 'https://ao.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        });
        if (kind === 'ambiguousHistory') {
          const ambig = makeSoundRow(jF, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'ambiguous' });
          jF.historyRows = formatHistoryRows('', [ambig]);
          all.ApplicationHistory = [ambig];
          all.Jobs = [jF];
          all.Applications = [
            applicationRecord('F', 'queued', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '' }),
          ];
        } else if (kind === 'uncertainSamePosting') {
          const jTwin = jobRecord('A', {
            jobId: ids.job.A, employer: 'AmbigOwn Co', employerKey: 'ambigown-co', title: 'Support Engineer',
            postingId: 'AO-1', url: 'https://ao.example.test/1', listId: null, number: null, selected: false,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NOT_CONFIRMED, employerHistory: NO_EMPLOYER_HISTORY,
          });
          all.Profile.push({
            key: `batch/${ids.make(9413)}`, scope: '', source: 'tapjob', updatedAt: NOW,
            value: JSON.stringify({ listId: ids.make(9414), mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.A, 'r1']] }, count: 1, ready: true }),
          });
          all.ApplicationHistory = [];
          all.Jobs = [jTwin, jF];
          all.Applications = [
            applicationRecord('A', 'uncertain', { applicationId: ids.app.A, jobId: ids.job.A, batchId: ids.make(9413), attemptId: ids.make(9412), runId: ids.otherRun, attemptedAt: NOW }),
            applicationRecord('F', 'queued', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '' }),
          ];
        } else {
          all.ApplicationHistory = [];
          all.Jobs = [jF];
          all.Applications = [
            applicationRecord('F', 'uncertain', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, attemptId: ids.make(9412), runId: ids.otherRun, attemptedAt: NOW }),
            applicationRecord('F', 'queued', {
              applicationId: retryId, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '',
              evidence: [{ at: NOW, kind: 'retryOf', applicationId: ids.app.F, detail: 'Follows uncertain' }],
            }),
          ];
        }
        all.Answers = [];
        all.Replies = [];
      },
    });
    t.after(() => world.cleanup());
    await startRun(world, ids.run);
    const nxt = await world.step('next', { mode: 'away' });
    assert.equal(nxt.ok, true, `${kind}: ${nxt.reason}`);
    assert.equal(nxt.job, undefined, `${kind}: ambiguous own attempt must NOT be handed out`);
    assert.equal(nxt.done, true);
    await world.save(nxt);
    if (kind !== 'uncertainOwnRow') {
      const curRow = await world.row(ids.app.F);
      assert.equal(curRow.state, 'parked', `${kind}: row must be parked`);
      assert.deepEqual(curRow.blockers, ['historyRule']);
      assert.equal(curRow.nextAction, RULED_OUT);
    }
  }

  // (1e) v1: exact master behavior preserved (next does NOT park a queued v1 job on history).
  {
    const world = createWorld({
      version: 1,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        all.Jobs = [jobRecord('F', {
          jobId: ids.job.F, employer: 'V1Keep Co', employerKey: 'v1keep-co', title: 'Support Engineer',
          postingId: 'V1-1', url: 'https://v1.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [{ source: 'mail', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' }],
        })];
        all.Applications = [
          applicationRecord('F', 'queued', { applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch, blockers: [], nextAction: '' }),
        ];
        all.Answers = [];
        all.Replies = [];
      },
    });
    t.after(() => world.cleanup());
    await startRun(world, ids.run);
    const nxt = await world.step('next', { mode: 'away' });
    assert.equal(nxt.ok, true, nxt.reason);
    assert.equal(nxt.job?.jobId, ids.job.F, 'v1 next keeps exact master behavior');
    assert.equal(nxt.updates.some((u) => u.tab === 'Applications'), false, 'v1 next must not park on history');
  }
});

// ============================================================================
// Point 2: A ledger counts only for its own run while that run holds the lock;
// check without runId ignores a stopped or dead run's ledger.
// ============================================================================

test('P2 (fix8): stopped apply run after cut trim (1/4 and 4/4 without verify) and dead search after takeover do not block check or offer (plain and Claude Code)', async (t) => {
  const waitingJob = () => jobRecord('A', {
    jobId: ids.job.A, employer: 'Trimmed Co', employerKey: 'trimmed-co', title: 'Support Engineer',
    postingId: 'TR-1', url: 'https://tr.example.test/1', listId: ids.list, number: 1,
    verification: 'unverified', selected: false,
    reason: 'Waiting on eligibility (US): Licensed? · Matches duties',
    history: [], historyRows: EMPTY_LIST,
    applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
  });
  const readyJob = () => jobRecord('B', {
    jobId: ids.job.B, employer: 'Ready Co', employerKey: 'ready-co', title: 'Support Engineer',
    postingId: 'RD-1', url: 'https://rd.example.test/1', listId: ids.list, number: 2,
    verification: 'verified', selected: true, reason: 'Matches duties',
    history: [], historyRows: EMPTY_LIST,
    applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
  });

  // (2a) Plain connector: apply run -> trim cut at 1/4 and at 4/4 without verify -> stop -> check -> offer
  for (const cutKind of ['1of4', '4of4']) {
    const env = makePlainEnv(t, { version: 2, change(all) { all.Jobs = [waitingJob(), readyJob()]; } });
    const startInp = await env.read();
    const st = runMod.start({ ...startInp, runId: ids.run }, env.runEnv(startInp.now));
    assert.equal(st.ok, true, st.reason);
    await env.apply(st);

    const trimmed = find('trim', { ...(await env.read()), runId: ids.run, listId: ids.list, eligibility: { 1: 'yes' } }, env.findOpts);
    assert.equal(trimmed.ok, true, trimmed.reason);
    // While R1 holds the lock with open ledger, check(runId: R1) says approval.ok: false naming verify.
    const duringR1 = find('check', { ...(await env.read()), runId: ids.run }, env.findOpts);
    assert.equal(duringR1.ok, true, duringR1.reason);
    assert.equal(duringR1.approval.ok, false);
    assert.match(duringR1.approval.first, /tapjob-find.*verify/i);

    if (cutKind === '1of4') {
      // Only first part (Answers append) lands, none of the Jobs updates land.
      for (const a of trimmed.writes.appends ?? []) await env.services.sheet.appendRecords(a.tab, a.records);
    } else {
      // All 4 parts land, without calling verify!
      await env.apply(trimmed.writes);
    }

    // Stop R1
    const stopInp = await env.read();
    const stopped = runMod.stop({ ...stopInp, runId: ids.run }, env.runEnv(stopInp.now));
    assert.equal(stopped.ok, true, stopped.reason);
    await env.apply(stopped);
    const doneInp = await env.read();
    assert.equal(runMod.stopped({ ...doneInp, runId: ids.run }, env.runEnv(doneInp.now)).ok, true);

    // Now check WITHOUT runId MUST ignore R1's ledger and answer from the Sheet!
    const chk = find('check', await env.read(), env.findOpts);
    assert.equal(chk.ok, true, `${cutKind} check: ${chk.reason}`);
    assert.equal(chk.approval.ok, true, `${cutKind}: stopped run's ledger must not block approval`);
    assert.deepEqual(chk.approval.jobs.map((j) => j.employer), cutKind === '4of4' ? ['Trimmed Co', 'Ready Co'] : ['Ready Co']);

    // New apply run can offer immediately!
    const s2Inp = await env.read();
    const st2 = runMod.start({ ...s2Inp, runId: ids.otherRun }, env.runEnv(s2Inp.now));
    assert.equal(st2.ok, true, st2.reason);
    await env.apply(st2);
    const offInp = await env.read();
    const off = batch.offer({ ...offInp, runId: ids.otherRun, listId: ids.list }, env.runEnv(offInp.now));
    assert.equal(off.ok, true, `${cutKind} offer: ${off.reason}`);
    assert.equal(off.count, cutKind === '4of4' ? 2 : 1);
  }

  // (2b) Plain connector: dead search with open ledger whose lock was taken over -> check & offer succeed
  {
    const env = makePlainEnv(t, { version: 2, change(all) { all.Jobs = [readyJob()]; } });
    const locked = find('lock', await env.read(), env.findOpts);
    await env.apply(locked.writes);
    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { mail: { checked: true, complete: true }, entries: [] },
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    }, env.findOpts);
    assert.equal(planned.ok, true, planned.reason);
    // Cut (nothing landed, ledger stays open in search.json), then search goes stale (20 min past wall-clock mtime) and apply run takes over!
    const staleNow = new Date(Date.now() + 20 * 60 * 1000).toISOString();
    const takeInp = { ...(await env.read()), now: staleNow };
    const taken = runMod.start({ ...takeInp, runId: ids.otherRun, takeover: { runId: locked.runId, personConfirmedStopped: true } }, env.runEnv(staleNow));
    assert.equal(taken.ok, true, taken.reason);
    await env.apply(taken);
    // check with the new runId AND offer with the new runId both succeed!
    const afterNow = new Date(Date.now() + 20 * 60 * 1000 + 2000).toISOString();
    const chk = find('check', { ...(await env.read()), runId: ids.otherRun, now: afterNow }, env.findOpts);
    assert.equal(chk.ok, true, chk.reason);
    assert.equal(chk.approval.ok, true);
    assert.deepEqual(chk.approval.jobs.map((j) => j.employer), ['Ready Co']);
    const offNow = new Date(Date.now() + 20 * 60 * 1000 + 4000).toISOString();
    const offInp = { ...(await env.read()), now: offNow };
    const off = batch.offer({ ...offInp, runId: ids.otherRun, listId: ids.list }, env.runEnv(offNow));
    assert.equal(off.ok, true, off.reason);
    assert.equal(off.count, 1);
  }

  // (2c) Claude Code connector: apply run -> trim cut at 1/4 and 4/4 without verify -> stop -> check & offer
  for (const cutKind of ['1of4', '4of4']) {
    const s = makeClaudeV2(t, { change(all) { all.Jobs = [waitingJob(), readyJob()]; } });
    const st = s.runApply(runMod.start, { runId: ids.run });
    assert.equal(st.ok, true, st.reason);
    s.applyDirect(st);

    const trimmed = s.runFind('trim', { runId: ids.run, listId: ids.list, eligibility: { 1: 'yes' } });
    assert.equal(trimmed.ok, true, trimmed.reason);
    if (cutKind === '1of4') {
      s.sendSave({ cutAfterRequest: 1 });
    } else {
      s.sendSave();
    }

    const stopped = s.runApply(runMod.stop, { runId: ids.run });
    assert.equal(stopped.ok, true, stopped.reason);
    s.applyDirect(stopped);
    assert.equal(s.runApply(runMod.stopped, { runId: ids.run }).ok, true);

    const chk = s.runFind('check');
    assert.equal(chk.ok, true, `claude ${cutKind} check: ${chk.reason}`);
    assert.equal(chk.approval.ok, true, `claude ${cutKind}: stopped run's ledger must not block approval`);
    assert.deepEqual(chk.approval.jobs.map((j) => j.employer), cutKind === '4of4' ? ['Trimmed Co', 'Ready Co'] : ['Ready Co']);

    const st2 = s.runApply(runMod.start, { runId: ids.otherRun });
    assert.equal(st2.ok, true, st2.reason);
    s.applyDirect(st2);
    const off = s.runApply(batch.offer, { runId: ids.otherRun, listId: ids.list });
    assert.equal(off.ok, true, `claude ${cutKind} offer: ${off.reason}`);
    assert.equal(off.count, cutKind === '4of4' ? 2 : 1);
  }

  // (2d) Claude Code connector: dead search with open ledger taken over -> check & offer succeed
  {
    const s = makeClaudeV2(t, { change(all) { all.Jobs = [readyJob()]; } });
    const locked = s.runFind('lock');
    s.sendSave();
    const planned = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: { mail: { checked: true, complete: true }, entries: [] },
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    });
    assert.equal(planned.ok, true, planned.reason);
    s.sendSave({ cutAfterRequest: 1 });

    // Make the search lock stale (20 minutes in the past on both Sheet and local lock) -> apply run takes over!
    const past = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const profRows = s.sheet.tabs.find((x) => x.title === 'Profile').rows;
    const lockRow = profRows.find((r) => r[0] === 'lock');
    const lockObj = JSON.parse(lockRow[1]);
    lockObj.heartbeat = past;
    lockObj.start = past;
    lockRow[1] = JSON.stringify(lockObj);
    const pastDate = new Date(Date.now() - 20 * 60 * 1000);
    const lockDir = localLockState(s.sheet.id, { root: s.lockRoot }).dir;
    utimesSync(lockDir, pastDate, pastDate);
    utimesSync(join(lockDir, 'owner.json'), pastDate, pastDate);

    const taken = s.runApply(runMod.start, { runId: ids.otherRun, takeover: { runId: locked.runId, personConfirmedStopped: true } });
    assert.equal(taken.ok, true, taken.reason);
    s.applyDirect(taken);

    const chk = s.runFind('check', { runId: ids.otherRun });
    assert.equal(chk.ok, true, chk.reason);
    assert.equal(chk.approval.ok, true);
    assert.deepEqual(chk.approval.jobs.map((j) => j.employer), ['Ready Co']);
    const off = s.runApply(batch.offer, { runId: ids.otherRun, listId: ids.list });
    assert.equal(off.ok, true, off.reason);
    assert.equal(off.count, 1);
  }
});

// ============================================================================
// Point 3: Parked row with no blocker left after cut release (legacy & explicit
// ============================================================================
// Point 3 (fix9): Sign-in/CAPTCHA park cut after state (before blockers) with
// an older denial is NOT queued or handed out in Away mode; and a release cut
// before state, then unlocked, is finished by repeating the original answer
// with its mark, as at eb7160c.
// ============================================================================

test('P3a (fix9): sign-in or CAPTCHA park cut after state (before blockers), with an older denial on the row, is not queued or handed out in Away mode', async (t) => {
  for (const blocker of ['signIn', 'captcha']) {
    const env = makePlainEnv(t, {
      version: 2,
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'CutPark Co', employerKey: 'cutpark-co', title: 'Support Engineer',
          postingId: `CP-${blocker}`, url: `https://cp.example.test/${blocker}`, listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF];
        // Row previously had a settled site-warning denial, was queued, then a sign-in/CAPTCHA park
        // landed `state: 'parked'` and was cut before `blockers: [blocker]` arrived.
        all.Applications = [applicationRecord('F', 'queued', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: [], nextAction: '',
          updatedAt: '2026-12-22T10:05:00.000Z',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site says already applied' },
            { at: '2026-12-22T10:05:00.000Z', kind: 'historyDenied', mark: 'v2:2026-12-22:1:1::000000000000:0000000000000000', warnings: ['2026-12-22T10:00:00.000Z'] },
          ],
        })];
      },
    });

    const sInp = await env.read();
    const st = runMod.start({ ...sInp, runId: ids.run }, env.runEnv(sInp.now));
    await env.apply(st);
    const pInp = await env.read();
    const parked = batch.park({
      ...pInp, runId: ids.run, applicationIds: [ids.app.F],
      blocker, nextAction: blocker === 'signIn' ? 'Sign in to continue' : 'Solve CAPTCHA',
    }, env.runEnv(pInp.now));
    assert.equal(parked.ok, true, `${blocker}: ${parked.reason}`);
    // Cut the park write after `state: 'parked'`, before `blockers` lands.
    const snap = await readSnapshot(env.services, V2_TABS);
    const hdr = snap.tabs.Applications.pages[0].values[0];
    const stateCol = hdr.indexOf('state');
    const stateCell = parked.updates.find((u) => u.tab === 'Applications' && u.column === stateCol);
    assert.ok(stateCell, `${blocker}: park must write state cell`);
    await env.services.sheet.updateCells([stateCell]);

    const mid = (await env.store()).applications[0];
    assert.equal(mid.state, 'parked', blocker);
    assert.deepEqual(mid.blockers, [], blocker);

    // Away mode MUST NOT queue or hand out this parked row.
    const nInp = await env.read();
    const nxt = batch.next({ ...nInp, runId: ids.run, mode: 'away' }, env.runEnv(nInp.now));
    assert.equal(nxt.ok, true, `${blocker}: ${nxt.reason}`);
    assert.equal(nxt.job, undefined, `${blocker}: Away mode must not hand out cut-parked row`);
    assert.equal(nxt.done, true, blocker);
    assert.equal(nxt.updates.some((u) => u.tab === 'Applications'), false, `${blocker}: Away mode must not queue cut-parked row`);
    await env.apply(nxt);

    // A search `plan` also MUST NOT release this row out of `parked`.
    const stopInp = await env.read();
    const stopRes = runMod.stop({ ...stopInp, runId: ids.run }, env.runEnv(stopInp.now));
    assert.equal(stopRes.ok, true, `${blocker}: ${stopRes.reason}`);
    await env.apply(stopRes);
    const doneInp = await env.read();
    const doneRes = runMod.stopped({ ...doneInp, runId: ids.run }, env.runEnv(doneInp.now));
    assert.equal(doneRes.ok, true, `${blocker}: ${doneRes.reason}`);
    const l2 = find('lock', await env.read(), env.findOpts);
    assert.equal(l2.ok, true, `${blocker}: ${l2.reason}`);
    await env.apply(l2.writes);
    const pl = find('plan', {
      ...(await env.read()), runId: l2.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { mail: { checked: true, complete: true }, entries: [] }, passes: [],
    }, env.findOpts);
    assert.equal(pl.ok, true, `${blocker}: ${pl.reason}`);
    await env.apply(pl.writes);
    const after = (await env.store()).applications[0];
    assert.equal(after.state, 'parked', `${blocker}: row must remain parked`);
    assert.deepEqual(after.blockers, [], blocker);
  }
});

test('P3b (fix9): a release cut before state, then unlocked, is finished by repeating the original answer with its mark', async (t) => {
  for (const finishBy of ['plan', 'history']) {
    const env = makePlainEnv(t, {
      version: 2,
      change(all) {
        all.Profile.push({
          key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
          value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.F, 'r1']] }, count: 1, ready: true }),
        });
        const jF = jobRecord('F', {
          jobId: ids.job.F, employer: 'CutRel Co', employerKey: 'cutrel-co', title: 'Support Engineer',
          postingId: `CR-${finishBy}`, url: `https://cr.example.test/${finishBy}`, listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        });
        all.Jobs = [jF];
        all.Applications = [applicationRecord('F', 'parked', {
          applicationId: ids.app.F, jobId: ids.job.F, batchId: ids.batch,
          blockers: ['history'], nextAction: 'Site says already applied',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: jF.title, url: jF.url },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site says already applied' },
          ],
        })];
      },
    });

    const locked = find('lock', await env.read(), env.findOpts);
    await env.apply(locked.writes);
    const stBefore = await env.store();
    const mark1 = buildHistoryMark(stBefore, stBefore.jobs[0], { now: env.tick() });
    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] }, passes: [],
    }, env.findOpts);
    assert.equal(planned.ok, true, planned.reason);

    // Apply before + first 4 Applications cells (evidence, blockers, updatedAt, nextAction), stopping before `state: 'queued'`, then unlock.
    await env.services.sheet.updateCells(planned.writes.before ?? []);
    const appUpdates = planned.writes.updates.filter((u) => u.tab === 'Applications');
    assert.equal(appUpdates.length, 5, 'release must have 5 Applications cells');
    await env.services.sheet.updateCells(appUpdates.slice(0, 4));
    const ul = find('unlock', { ...(await env.read()), runId: locked.runId, stop: 'cut' }, env.findOpts);
    await env.apply(ul.writes);

    const mid = (await env.store()).applications[0];
    assert.equal(mid.state, 'parked', finishBy);
    assert.deepEqual(mid.blockers, [], finishBy);
    // Known limit: status shows "Check the last attempt", no new question.
    const stInp = await env.read();
    const stScreen = statusScreen({
      view: 'jobs', now: stInp.now, binding: stInp.binding, accounts: stInp.accounts, file: stInp.file, tabs: stInp.tabs,
    }, { lockRoot: env.lockRoot, versions: [1, 2] });
    assert.equal(stScreen.blocked, false, stScreen.text);
    assert.match(stScreen.text, /Check the last attempt/, `${finishBy}: status must show Check the last attempt`);

    // Repeating the original answer with its mark finishes the release to `queued`.
    if (finishBy === 'plan') {
      const l2 = find('lock', await env.read(), env.findOpts);
      await env.apply(l2.writes);
      const p2 = find('plan', {
        ...(await env.read()), runId: l2.runId, width: 'everything', sources: ['careers'], candidates: [],
        history: { resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] }, passes: [],
      }, env.findOpts);
      assert.equal(p2.ok, true, `${finishBy}: ${p2.reason}`);
      await env.apply(p2.writes);
    } else {
      const sInp = await env.read();
      const st = runMod.start({ ...sInp, runId: ids.otherRun }, env.runEnv(sInp.now));
      await env.apply(st);
      const hInp = await env.read();
      const res = batch.history({ ...hInp, runId: ids.otherRun, resolutions: [{ jobId: ids.job.F, outcome: 'notApplied', mark: mark1 }] }, env.runEnv(hInp.now));
      assert.equal(res.ok, true, `${finishBy}: ${res.reason}`);
      await env.apply(res);
    }

    const finalApp = (await env.store()).applications[0];
    assert.equal(finalApp.state, 'queued', `${finishBy}: repeated original answer must finish release to queued`);
    assert.deepEqual(finalApp.blockers, [], finishBy);
    assert.equal(finalApp.nextAction, '', finishBy);
  }
});

// ============================================================================
// Point 4: Removing `v2HistoryQuestions(...).length === 0` in batch.mjs openList
// OR in status.mjs MUST each fail a test!
// ============================================================================

test('P4 (fix8): with only MAIL_GAP open on v2, any v2 history question stops finish: historyCheck in batch.offer and stops "finish my history check" in statusScreen', async (t) => {
  for (const kind of ['damaged', 'uncopiedOldCell', 'siteWarning', 'unsettled']) {
    const env = makePlainEnv(t, {
      version: 2,
      includeOldHistory: kind === 'uncopiedOldCell',
      change(all) {
        all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify(CONFIRMED_MAIL);
        const jA = jobRecord('A', {
          jobId: ids.job.A, employer: 'Clean Co', employerKey: 'clean-co', title: 'Support Engineer',
          postingId: 'CL-1', url: 'https://clean.example.test/1', listId: ids.list, number: 1, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const jB = jobRecord('B', {
          jobId: ids.job.B, employer: 'Asked Co', employerKey: 'asked-co', title: 'Support Engineer',
          postingId: 'AK-1', url: 'https://asked.example.test/1', listId: ids.list, number: 2, selected: true,
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        });
        if (kind === 'damaged') {
          const missing = makeSoundRow(jB, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed' });
          jB.historyRows = formatHistoryRows('', [missing]);
        } else if (kind === 'uncopiedOldCell') {
          jB.oldHistory = JSON.stringify([{ source: 'old log', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' }]);
        } else if (kind === 'siteWarning') {
          all.Profile.push({
            key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
            value: JSON.stringify({ listId: ids.make(7899), mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.B, 'r1']] }, count: 1, ready: true }),
          });
          all.Applications = [applicationRecord('B', 'parked', {
            applicationId: ids.app.B, jobId: ids.job.B, batchId: ids.batch, blockers: ['history'], nextAction: 'Site warning',
            evidence: [
              { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved' },
              { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' },
            ],
          })];
        } else if (kind === 'unsettled') {
          const ambig = makeSoundRow(jB, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'ambiguous' });
          jB.historyRows = formatHistoryRows('', [ambig]);
          all.ApplicationHistory = [ambig];
        }
        all.Jobs = [jA, jB];
      },
    });

    // (a) statusScreen MUST suggest "find jobs" to confirm, NOT "finish my history check"!
    const stInp = await env.read();
    const stOut = statusScreen({
      view: 'summary', now: stInp.now, binding: stInp.binding, accounts: stInp.accounts, file: stInp.file, tabs: stInp.tabs,
    }, { lockRoot: env.lockRoot, versions: [1, 2] });
    assert.equal(stOut.blocked, false, `${kind} status blocked: ${stOut.text}`);
    assert.match(stOut.text, /Say “find jobs” to confirm your earlier applications\./, `${kind}: status must ask to confirm`);
    assert.doesNotMatch(stOut.text, /finish my history check/i, `${kind}: status must NOT say finish my history check`);

    // (b) batch.offer (openList) MUST NOT set finish: 'historyCheck'!
    const startInp = await env.read();
    const started = runMod.start({ ...startInp, runId: ids.run }, env.runEnv(startInp.now));
    assert.equal(started.ok, true, started.reason);
    await env.apply(started);
    const offInp = await env.read();
    const off = batch.offer({ ...offInp, runId: ids.run, listId: ids.list }, env.runEnv(offInp.now));
    assert.equal(off.ok, false);
    assert.equal(off.finish, undefined, `${kind}: batch.offer must omit finish: historyCheck`);
    assert.doesNotMatch(off.reason, /Finish the history check/i, `${kind}: batch.offer reason must not say finish the history check`);
  }
});

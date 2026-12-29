// Fix round 7 Part A TDD regression tests: Points 1, 2, 3, 4, and Point 5d fault proofs.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { MAIL_GAP } from '../skills/shared/lib/history.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, lastSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { buildHistoryMark, describeHistoryQuestion, eventIdFor, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { barred } from '../skills/shared/lib/job-state.mjs';
import { applicationRecord, ids, jobRecord, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const ME = 'person@example.test';
const EMPTY_LIST = formatHistoryRows('', []);
const V2_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', APPLICATION_HISTORY_TAB];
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

function makePlainV2(t, { change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix7-plain-'));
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
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key)),
    { ...SEARCH_SETTING },
  ];
  all.Jobs = [];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);
  const services = createPracticeServices(all, { version: 2 });
  let clock = Date.parse(NOW);
  let seq = 9200;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 1000) => new Date(clock += ms).toISOString();
  const read = async () => ({
    root: project, binding, accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), tabs: (await readSnapshot(services, V2_TABS)).tabs,
    now: tick(),
  });
  const apply = async (writes) => {
    if (!writes) return;
    for (const u of writes.before ?? []) await services.sheet.updateCells([u]);
    for (const a of writes.appends ?? []) await services.sheet.appendRecords(a.tab, a.records);
    for (const u of writes.updates ?? []) await services.sheet.updateCells([u]);
  };
  const store = async () => loadStore(await readSnapshot(services, V2_TABS), { tabs: V2_TABS, versions: [1, 2] });
  const opts = { project, lockRoot, newId, versions: [1, 2] };
  return { base, project, lockRoot, binding, services, opts, tick, read, apply, store };
}

function makeClaudeV2(t, { session = 'fix7-sess', change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix7-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key)),
    { ...SEARCH_SETTING },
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
  const sheet = connector.add(ME, 'Tapjob-Fix7', { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  let clock = Date.now() - 20_000;
  let callNum = 0;
  let seq = 9600;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 50) => new Date(clock = Math.min(Date.now(), clock + ms)).toISOString();

  const doRead = () => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } }, { project, now: tick(200) });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: tick(200), lockRoot });
  };

  const runFind = (cmd, extra = {}) => {
    doRead();
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: tick(200), ...extra,
    }, { session, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      const kept = keepSave(rest, { ...writes, writes }, { session, project, taken, step: cmd, now: tick(200), lockRoot });
      return { ...kept, _rawWrites: writes };
    }
    return res;
  };

  const sendSave = ({ saveReq = SAVE_REQUEST, cutAfterRequest = Infinity, fail400 = false } = {}) => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [saveReq] },
    }, { project, now: tick(200), lockRoot });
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

  const storeNow = () => {
    const wrapped = Object.fromEntries(V2_TABS.map((title) => {
      const rows = sheet.tabs.find((x) => x.title === title).rows;
      return [title, { pages: [{ startRow: 1, count: rows.length, values: rows, more: false, grid: { before: rows.length, after: rows.length } }] }];
    }));
    return loadStore({ tabs: wrapped }, { tabs: V2_TABS, versions: [1, 2] });
  };

  return { base, project, lockRoot, session, sheet, binding, tick, runFind, sendSave, storeNow };
}

const touchesReadable = (writes) => [
  ...(writes?.before ?? []),
  ...(writes?.updates ?? []),
].some((u) => u.tab === 'Jobs' && ['applicationStatus', 'employerHistory'].includes(u.header));

// ============================================================================
// Point 1: While a ledger is open, ONLY verify of that ledger writes
// applicationStatus / employerHistory (`heartbeat`, `stop`, `unlock`, `verify` of lock/heartbeat leave them alone)
// ============================================================================

test('P1 (fix7): while a ledger is open, heartbeat, verify(lock), verify(heartbeat), unlock, and run.stop never lower or touch readable columns at any cut; after ledger closes they repair drift', async (t) => {
  const jobId = ids.job.A;
  const siblingId = ids.job.B;
  const setupHalfSaved = async () => {
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [
          jobRecord('A', {
            jobId, employer: 'LateRow Co', employerKey: 'laterow-co', title: 'Support Engineer',
            postingId: 'LR-1', url: 'https://lr.example.test/1',
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
          jobRecord('B', {
            jobId: siblingId, employer: 'LateRow Co', employerKey: 'laterow-co', title: 'Staff Engineer',
            postingId: 'LR-2', url: 'https://lr.example.test/2',
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
        ];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        entries: [{ employer: 'LateRow Co', role: 'Support Engineer', postingId: 'LR-1', url: 'https://lr.example.test/1', date: '2026-12-01', disposition: 'applied', evidence: 'mail-lr', confidence: 'confirmed' }],
      },
      passes: [{ source: 'careers', pass: 1, query: 'lr-q', cursor: '', complete: true, gaps: [] }],
    }, env.opts);
    assert.equal(planned.ok, true, planned.reason);
    return { env, locked, planned };
  };

  // Test across EVERY cut prefix of `before` (including all `before` landed, append still late!)
  const probe = await setupHalfSaved();
  const beforeCount = (probe.planned.writes.before ?? []).length;
  assert.ok(beforeCount >= 2, 'plan must have before cells (readable covering text + historyRows)');

  for (let cutBefore = 1; cutBefore <= beforeCount; cutBefore += 1) {
    const { env, locked, planned } = await setupHalfSaved();
    await env.services.sheet.updateCells(planned.writes.before.slice(0, cutBefore));

    // 1) find heartbeat leaves applicationStatus & employerHistory completely alone!
    const hb = find('heartbeat', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(hb.ok, true, hb.reason);
    assert.equal(touchesReadable(hb.writes), false, `cutBefore=${cutBefore}: heartbeat must NOT write readable columns while ledger is open`);
    await env.apply(hb.writes);

    // 2) verify(lock) leaves readable columns alone!
    const vLock = find('verify', { ...(await env.read()), writes: locked.writes }, env.opts);
    assert.equal(vLock.ok, true, vLock.reason);
    assert.equal(touchesReadable(vLock.writes), false, `cutBefore=${cutBefore}: verify(lock) must NOT write readable columns while ledger is open`);

    // 3) verify(heartbeat) leaves readable columns alone!
    const vHb = find('verify', { ...(await env.read()), writes: hb.writes }, env.opts);
    assert.equal(vHb.ok, true, vHb.reason);
    assert.equal(touchesReadable(vHb.writes), false, `cutBefore=${cutBefore}: verify(heartbeat) must NOT write readable columns while ledger is open`);

    // 4) run.stop (also in apply run!) leaves readable columns alone while ledger is open!
    const snapBeforeStop = await env.read();
    const stopped = runMod.stop({ ...snapBeforeStop, runId: locked.runId }, { now: snapBeforeStop.now, lockRoot: env.lockRoot, versions: [1, 2] });
    assert.equal(stopped.ok, true, stopped.reason);
    assert.equal(touchesReadable(stopped), false, `cutBefore=${cutBefore}: run.stop must NOT write readable columns while ledger is open`);

    // 5) Status stayed covering ("Applied" once all before landed), then late append arrives and everything is exact!
    if (cutBefore === beforeCount) {
      const mid = await env.store();
      assert.equal(mid.jobs.find((j) => j.jobId === jobId).applicationStatus, APPLICATION_STATUS.APPLIED, 'status must stay Applied while append is late');
    }
    // Let the remaining parts arrive late!
    if (cutBefore < beforeCount) await env.services.sheet.updateCells(planned.writes.before.slice(cutBefore));
    for (const a of planned.writes.appends) await env.services.sheet.appendRecords(a.tab, a.records);
    if (planned.writes.updates?.length) await env.services.sheet.updateCells(planned.writes.updates);

    let vDone = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
    while (!vDone.ok) {
      assert.ok(vDone.writes, `cutBefore=${cutBefore}: verify after late arrival: ${vDone.reason}`);
      await env.apply(vDone.writes);
      vDone = find('verify', { ...(await env.read()), writes: vDone.writes }, env.opts);
    }
    assert.equal(vDone.ok, true, `cutBefore=${cutBefore}: verify after late arrival: ${vDone.reason}`);
    const after = await env.store();
    assert.equal(after.jobs.find((j) => j.jobId === jobId).applicationStatus, APPLICATION_STATUS.APPLIED);
    independentCheckReadableTexts(after, `P1-cut-${cutBefore}`, { exact: true });

    // 6) AFTER the ledger is closed, heartbeat & run.stop repair drifted readable texts as before!
    const snapDrifted = await readSnapshot(env.services, V2_TABS);
    const jobsHdr = snapDrifted.tabs.Jobs.pages[0].values[0];
    await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsHdr.indexOf('applicationStatus'), header: 'applicationStatus', id: jobId, value: APPLICATION_STATUS.NONE }]);
    const hbAfter = find('heartbeat', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(touchesReadable(hbAfter.writes), true, 'after ledger closes, heartbeat repairs drifted readable texts');
    const snapStopAfter = await env.read();
    const stopAfter = runMod.stop({ ...snapStopAfter, runId: locked.runId }, { now: snapStopAfter.now, lockRoot: env.lockRoot, versions: [1, 2] });
    assert.equal(touchesReadable(stopAfter), true, 'after ledger closes, run.stop repairs drifted readable texts');
  }

  // Also test `unlock` while ledger is open leaves readable columns alone!
  {
    const { env, locked, planned } = await setupHalfSaved();
    await env.services.sheet.updateCells(planned.writes.before);
    const ul = find('unlock', { ...(await env.read()), runId: locked.runId, stop: 'pausing' }, env.opts);
    assert.equal(ul.ok, true, ul.reason);
    assert.equal(touchesReadable(ul.writes), false, 'unlock must never write readable columns');
  }
});

// ============================================================================
// Point 2: Legacy warning `updatedAt` changed by hand (before first cell AND after denial landed)
// ============================================================================

test('P2 (fix7): legacy warning updatedAt changed by hand (before first cell, and after denial landed) prevents release, names updatedAt as changed, keeps row parked, and asks again (plain & Claude)', async (t) => {
  for (const connector of ['plain', 'claude']) {
    for (const timing of ['beforeFirstCell', 'afterDenialLanded']) {
      const jobId = ids.job.H;
      const appId = ids.app.H;
      const origUpdatedAt = '2026-12-22T10:00:00.000Z';
      const handUpdatedAt = '2026-12-23T18:00:00.000Z';
      const setup = (all) => {
        all.Jobs = [jobRecord('H', {
          jobId, employer: 'LegacyWarn Co', employerKey: 'legacywarn-co', title: 'Support Engineer',
          postingId: 'LW-1', url: 'https://lw.example.test/1',
          listId: ids.list, number: 1, selected: true, dismissed: false, verification: 'verified',
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        // Legacy warning: blockers: ['history'], NO explicit historyWarning in evidence -> time is updatedAt!
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: appId, jobId,
          blockers: ['history'], nextAction: 'You may have applied before',
          updatedAt: origUpdatedAt,
          evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved' }],
        })];
      };

      if (connector === 'plain') {
        const env = makePlainV2(t, { change: setup });
        const locked = find('lock', await env.read(), env.opts);
        await env.apply(locked.writes);
        const s0 = await env.store();
        const mark = buildHistoryMark(s0, s0.jobs[0], { now: env.tick() });

        const planned = find('plan', {
          ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: { resolutions: [{ jobId, outcome: 'notApplied', mark }] },
          passes: [],
        }, env.opts);
        assert.equal(planned.ok, true, `${connector}/${timing}: ${planned.reason}`);

        if (timing === 'afterDenialLanded') {
          const evCell = planned.writes.updates.find((u) => u.tab === 'Applications' && u.header === 'evidence');
          assert.ok(evCell, 'denial evidence cell must exist');
          await env.services.sheet.updateCells([evCell]);
        }

        // Hand-edit Applications.updatedAt!
        const snap = await readSnapshot(env.services, V2_TABS);
        const appHdr = snap.tabs.Applications.pages[0].values[0];
        await env.services.sheet.updateCells([{ tab: 'Applications', row: 2, column: appHdr.indexOf('updatedAt'), header: 'updatedAt', id: appId, value: handUpdatedAt }]);

        const v = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
        assert.equal(v.ok, false, `${connector}/${timing}: verify must refuse`);
        assert.equal(v.writes, undefined, `${connector}/${timing}: nothing of that answer may be written to the row`);
        assert.equal(v.ledgerClosed, true, `${connector}/${timing}: ledger must close`);
        assert.ok(v.changed?.some((c) => c.includes(appId) && c.includes('updatedAt')), `${connector}/${timing}: must name updatedAt in changed=${JSON.stringify(v.changed)}`);

        const st = await env.store();
        const app = st.applications[0];
        assert.equal(app.state, 'parked', `${connector}/${timing}: row must stay parked`);
        assert.deepEqual(app.blockers, ['history'], `${connector}/${timing}: history blocker must stay`);
        assert.equal(app.updatedAt, handUpdatedAt, `${connector}/${timing}: hand-edited updatedAt must stay untouched`);
        if (timing === 'beforeFirstCell') {
          assert.equal(app.evidence.some((e) => e.kind === 'historyDenied'), false, 'denial must not have been written');
        }
        assert.equal(barred(st, st.jobs[0], env.tick())?.kind, 'history', `${connector}/${timing}: row must still be asked about again`);
      } else {
        const s = makeClaudeV2(t, { change: setup });
        const locked = s.runFind('lock');
        s.sendSave();
        const s0 = s.storeNow();
        const mark = buildHistoryMark(s0, s0.jobs[0], { now: s.tick() });

        const planned = s.runFind('plan', {
          runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: { resolutions: [{ jobId, outcome: 'notApplied', mark }] },
          passes: [],
        });
        assert.equal(planned.ok, true, `${connector}/${timing}: ${planned.reason}`);

        if (timing === 'beforeFirstCell') {
          s.sendSave({ cutAfterRequest: 0, fail400: true });
        } else {
          // Cut right after Applications.evidence cell (first update)
          const beforeLen = (planned._rawWrites.before ?? []).length;
          s.sendSave({ cutAfterRequest: beforeLen + 1, fail400: true });
          assert.equal(s.storeNow().applications[0].evidence.some((e) => e.kind === 'historyDenied'), true, 'denial landed before edit');
        }

        // Hand-edit Applications.updatedAt
        const appRows = s.sheet.tabs.find((x) => x.title === 'Applications').rows;
        appRows[1][appRows[0].indexOf('updatedAt')] = handUpdatedAt;

        const v = s.runFind('verify', { writes: 'latest' });
        assert.equal(v.ok, false, `${connector}/${timing}: verify must refuse`);
        assert.equal(v.save, undefined, `${connector}/${timing}: nothing may be queued to save`);
        assert.equal(v.ledgerClosed, true, `${connector}/${timing}: ledger must close`);
        assert.ok(v.changed?.some((c) => c.includes(appId) && c.includes('updatedAt')), `${connector}/${timing}: must name updatedAt in changed=${JSON.stringify(v.changed)}`);

        const st = s.storeNow();
        const app = st.applications[0];
        assert.equal(app.state, 'parked');
        assert.deepEqual(app.blockers, ['history']);
        assert.equal(app.updatedAt, handUpdatedAt);
        if (timing === 'beforeFirstCell') {
          assert.equal(app.evidence.some((e) => e.kind === 'historyDenied'), false);
        }
        assert.equal(barred(st, st.jobs[0], s.tick())?.kind, 'history');
      }
    }
  }
});

// ============================================================================
// Point 3: `verify(latest)` on v2 when ledger was lost and `check` ran in between
// ============================================================================

test('P3 (fix7): Claude Code verify(latest) on v2 refuses and says run the step again from a fresh read when ledger was lost and check ran in between', (t) => {
  const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-LOST', url: 'https://glost.example.test/1' };
  const gGap = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1' });
  const s = makeClaudeV2(t, {
    change(all) {
      all.Jobs = [jobRecord('G', {
        ...gSpec, selected: false, dismissed: false,
        historyRows: formatHistoryRows('', [gGap]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      })];
    },
  });
  const locked = s.runFind('lock');
  s.sendSave();

  // 2-stage plan: save 1 lands completely, save 2 is still missing!
  const p = s.runFind('plan', {
    runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
    history: {
      entries: [
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-LOST', url: 'https://glost.example.test/1', date: '2026-12-01', disposition: 'applied', evidence: 'mail-1', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-LOST', url: 'https://glost.example.test/1', date: '2026-12-05', disposition: 'rejected', evidence: 'mail-2', confidence: 'confirmed' },
      ],
    },
    passes: [],
  });
  assert.equal(p.ok, true, p.reason);
  s.sendSave(); // save 1 lands completely (save 2 missing!)

  // `check` runs in between (retires `.sent` since save 1 landed), AND search.json (ledger) is lost!
  assert.equal(s.runFind('check', { runId: locked.runId }).ok, true);
  rmSync(join(s.project, '.tapjob', 'search.json'), { force: true });

  // verify(latest) MUST NOT say ok: true! Must say to run the step again from a fresh read!
  const v = s.runFind('verify', { writes: 'latest' });
  assert.equal(v.ok, false, 'verify(latest) must NOT say ok when ledger was lost and nothing is stored');
  assert.equal(v.save, undefined);
  assert.match(v.reason, /run the step again from a fresh read/i, `got: ${v.reason}`);
});

// ============================================================================
// Point 4: Older replaced save with nothing open does NOT say "run the step again" blindly
// ============================================================================

test('P4 (fix7): older replaced save with nothing open says it is no longer open, latest choice counts, read afresh with check, and only run again for what is really missing', async (t) => {
  const env = makePlainV2(t, {
    change(all) {
      all.Profile = all.Profile.filter((r) => !r.key.startsWith('batch/'));
      all.Jobs = [jobRecord('A', {
        jobId: ids.job.A, listId: ids.list, number: 1, selected: true, dismissed: false, verification: 'verified',
        history: [], historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
      })];
    },
  });
  const locked = find('lock', await env.read(), env.opts);
  await env.apply(locked.writes);

  const t1 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, remove: [1] }, env.opts);
  await env.apply(t1.writes);
  assert.equal(find('verify', { ...(await env.read()), writes: t1.writes }, env.opts).ok, true);

  const t2 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, keep: [1] }, env.opts);
  await env.apply(t2.writes);
  assert.equal(find('verify', { ...(await env.read()), writes: t2.writes }, env.opts).ok, true);

  const t3 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, remove: [1] }, env.opts);
  await env.apply(t3.writes);
  assert.equal(find('verify', { ...(await env.read()), writes: t3.writes }, env.opts).ok, true);

  const vOld = find('verify', { ...(await env.read()), writes: t2.writes }, env.opts);
  assert.equal(vOld.ok, false);
  assert.equal(vOld.writes, undefined);
  assert.doesNotMatch(vOld.reason, /Run the step again/i, `must not tell caller to blindly run the step again: ${vOld.reason}`);
  assert.match(vOld.reason, /no longer open/i);
  assert.match(vOld.reason, /latest choice/i);
  assert.match(vOld.reason, /check/i);
  assert.match(vOld.reason, /really missing/i);
});

// ============================================================================
// Point 5d dedicated proofs:
// (1) half-saved heartbeat finishes via verify (not treated as old save)
// (2) release cells are NOT sent after a rescued answer
// (3) successful verify with closedStored=false does NOT forget kept saves
// ============================================================================

test('P5d (fix7): half-saved heartbeat finishes via verify; rescued answer skips release cells; successful non-closing verify keeps kept saves', async (t) => {
  // (1) Half-saved heartbeat (only 1 of 2 lock cells landed) -> verify hands back missing lock cell!
  {
    const env = makePlainV2(t);
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const hb = find('heartbeat', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(hb.ok, true, hb.reason);
    const lockUpdates = hb.writes.updates.filter((u) => u.tab === 'Profile' && u.id === 'lock');
    assert.equal(lockUpdates.length, 2, 'heartbeat must update lock value + updatedAt');
    // Apply ONLY 1 of the 2 lock cells (half-saved heartbeat!)
    await env.services.sheet.updateCells([lockUpdates[0]]);

    const vHb = find('verify', { ...(await env.read()), writes: hb.writes }, env.opts);
    assert.equal(vHb.ok, false, 'half-saved heartbeat must not be ok yet');
    assert.ok(vHb.writes, `half-saved heartbeat must return writes for missing lock cell, got: ${vHb.reason}`);
    assert.equal(vHb.writes.updates.some((u) => u.tab === 'Profile' && u.id === 'lock' && u.header === lockUpdates[1].header), true);
    await env.apply(vHb.writes);
    assert.equal(find('verify', { ...(await env.read()), writes: vHb.writes }, env.opts).ok, true);
  }

  // (2) Rescued answer (ambiguous row + site warning, cut after list, hand edit clears list -> row rescued) MUST NOT send release cells!
  {
    const jobId = ids.job.H;
    const appId = ids.app.H;
    const ambigSpec = { jobId, employer: 'RescueRel Co', employerKey: 'rescuerel-co', title: 'Support Engineer', postingId: 'RR-1', url: 'https://rr.example.test/1' };
    const ambigRow = makeSoundRow(ambigSpec, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'ambiguous', source: 'old-mail' });
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('H', {
          ...ambigSpec, listId: ids.list, number: 1, selected: true, dismissed: false, verification: 'verified',
          history: [], historyRows: formatHistoryRows('', [ambigRow]),
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.ApplicationHistory = [ambigRow];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: appId, jobId, blockers: ['history'], nextAction: 'Site warning',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved' },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site said applied' },
          ],
        })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const s0 = await env.store();
    const mark = buildHistoryMark(s0, s0.jobs[0], { now: env.tick() });

    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId, outcome: 'notApplied', mark }] },
      passes: [],
    }, env.opts);
    assert.equal(planned.ok, true, planned.reason);
    // Cut after `before` (historyRows landed, answer row & release cells did NOT land!), then hand-clear historyRows!
    await env.services.sheet.updateCells(planned.writes.before);
    const snap = await readSnapshot(env.services, V2_TABS);
    const jobsHdr = snap.tabs.Jobs.pages[0].values[0];
    await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsHdr.indexOf('historyRows'), header: 'historyRows', id: jobId, value: '' }]);

    // First verify rescues the missing ApplicationHistory row, MUST NOT emit any Applications release cells!
    const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
    assert.equal(v1.ok, false);
    assert.ok(v1.writes.appends.some((a) => a.tab === APPLICATION_HISTORY_TAB && a.records.length === 1), 'missing answer row rescued');
    assert.equal(v1.writes.updates.some((u) => u.tab === 'Applications'), false, 'release cells must NOT be sent after a rescued answer');
    await env.apply(v1.writes);

    // Next verify closes ledger with conflict; app MUST stay parked!
    const v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
    assert.equal(v2.ok, false);
    assert.equal(v2.ledgerClosed, true);
    const st = await env.store();
    assert.equal(st.applications[0].state, 'parked', 'app must stay parked after rescued answer conflict');
    assert.deepEqual(st.applications[0].blockers, ['history']);
  }

  // (3) Successful non-closing verify (`closedStored === false`) MUST NOT forget kept saves!
  {
    const s = makeClaudeV2(t);
    const locked = s.runFind('lock');
    s.sendSave();
    const p1 = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { entries: [{ employer: 'KeptCo', role: 'Support Engineer', postingId: 'KP-1', url: 'https://kp.example.test/1', date: '2026-10-01', disposition: 'applied', evidence: 'mail-kp', confidence: 'confirmed' }] },
      passes: [{ source: 'careers', pass: 1, query: 'kp-q', cursor: '', complete: true, gaps: [] }],
    });
    assert.equal(p1.ok, true, p1.reason);
    s.sendSave({ cutAfterRequest: 0, fail400: true }); // lost! `.sent` stays on disk for p1
    assert.ok(lastSave(s.project, s.session, { lockRoot: s.lockRoot }), 'lost p1 save must be kept');

    // Run a successful `verify` of `lock` writes with a non-matching runId so `lookFor` leaves p1's `.sent` untouched
    // and `verify` returns `ok: true` with `closedStored === false` — MUST NOT delete p1's kept `.sent`!
    const vLockOk = s.runFind('verify', { runId: '00000000-0000-4000-8000-999999999999', writes: locked._rawWrites });
    assert.equal(vLockOk.ok, true, vLockOk.reason);
    assert.ok(lastSave(s.project, s.session, { lockRoot: s.lockRoot }), 'successful non-closing verify must NOT forget kept saves!');
  }
});

// ============================================================================
// Point 7: Version 2 integration with #80 (open ledger -> approval.ok false
// naming tapjob-find verify; agreement across damaged job, uncopied old cell,
// open site warning, and unsettled record).
// ============================================================================

test('P7a (fix7): while a version 2 ledger is open, check.approval is ok: false naming tapjob-find verify and naming no jobs (plain and Claude Code)', async (t) => {
  const COVERED = { confirmed: true, confirmedNoPriorHistory: true, sources: [], from: '', to: '', gaps: [], undated: [] };

  // Plain connector: history is already covered and a clean job is listed, yet ledger is open.
  {
    const env = makePlainV2(t, {
      change(all) {
        all.Profile.push({ key: 'historyCoverage', value: JSON.stringify(COVERED), scope: '', source: 'tapjob', updatedAt: NOW });
        all.Jobs = [
          jobRecord('A', {
            jobId: ids.job.A, employer: 'Clean Co', employerKey: 'clean-co', title: 'Support Engineer',
            postingId: 'CL-1', url: 'https://clean.example.test/1', listId: ids.list, number: 1, selected: true,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
          jobRecord('B', {
            jobId: ids.job.B, employer: 'Past Co', employerKey: 'past-co', title: 'Support Engineer',
            postingId: 'PA-1', url: 'https://past.example.test/1', listId: null, number: null, selected: false,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
        ];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);

    // Before opening a ledger, Clean Co is approvable.
    const before = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(before.ok, true, before.reason);
    assert.equal(before.approval.ok, true);
    assert.deepEqual(before.approval.jobs.map((j) => j.employer), ['Clean Co']);

    // Open a ledger via plan (cut after `before`, so ledger stays open).
    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        mail: { checked: true, complete: true },
        entries: [{ employer: 'Past Co', role: 'Support Engineer', postingId: 'PA-1', url: 'https://past.example.test/1', date: '2026-12-01', disposition: 'applied', evidence: 'mail-pa', confidence: 'confirmed' }],
      },
      passes: [{ source: 'careers', pass: 1, query: 'pa-q', cursor: '', complete: true, gaps: [] }],
    }, env.opts);
    assert.equal(planned.ok, true, planned.reason);
    await env.services.sheet.updateCells(planned.writes.before);

    // With ledger open, check.approval MUST be ok: false, name tapjob-find verify, and name NO jobs!
    const during = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(during.ok, true, during.reason);
    assert.equal(during.approval.ok, false);
    assert.equal(during.approval.jobs, undefined);
    assert.match(during.approval.first, /tapjob-find.*verify/i);

    // Finish verify to close the ledger -> approval opens again!
    const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
    assert.equal(v1.ok, false);
    await env.apply(v1.writes);
    const v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
    assert.equal(v2.ok, true, v2.reason);

    const after = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
    assert.equal(after.ok, true, after.reason);
    assert.equal(after.approval.ok, true);
    assert.deepEqual(after.approval.jobs.map((j) => j.employer), ['Clean Co']);
  }

  // Claude Code connector: cut save leaves ledger open -> check.approval ok: false naming verify.
  {
    const s = makeClaudeV2(t, {
      change(all) {
        all.Profile.push({ key: 'historyCoverage', value: JSON.stringify(COVERED), scope: '', source: 'tapjob', updatedAt: NOW });
        all.Jobs = [
          jobRecord('A', {
            jobId: ids.job.A, employer: 'Clean Co', employerKey: 'clean-co', title: 'Support Engineer',
            postingId: 'CL-1', url: 'https://clean.example.test/1', listId: ids.list, number: 1, selected: true,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
          jobRecord('B', {
            jobId: ids.job.B, employer: 'Past Co', employerKey: 'past-co', title: 'Support Engineer',
            postingId: 'PA-1', url: 'https://past.example.test/1', listId: null, number: null, selected: false,
            history: [], historyRows: EMPTY_LIST,
            applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
          }),
        ];
      },
    });
    const locked = s.runFind('lock');
    s.sendSave();
    const planned = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: {
        mail: { checked: true, complete: true },
        entries: [{ employer: 'Past Co', role: 'Support Engineer', postingId: 'PA-1', url: 'https://past.example.test/1', date: '2026-12-01', disposition: 'applied', evidence: 'mail-pa', confidence: 'confirmed' }],
      },
      passes: [{ source: 'careers', pass: 1, query: 'pa-q', cursor: '', complete: true, gaps: [] }],
    });
    assert.equal(planned.ok, true, planned.reason);
    s.sendSave({ cutAfterRequest: 1 });

    const during = s.runFind('check', { runId: locked.runId });
    assert.equal(during.ok, true, during.reason);
    assert.equal(during.approval.ok, false);
    assert.equal(during.approval.jobs, undefined);
    assert.match(during.approval.first, /tapjob-find.*verify/i);
  }
});

test('P7b (fix7): approval.jobs, historyQuestion, and offer refusals agree on v2 for damaged job, uncopied old cell, open site warning (blocker and cut-mid-park), and unsettled record', async (t) => {
  const COVERED = { confirmed: true, confirmedNoPriorHistory: true, sources: [], from: '', to: '', gaps: [], undated: [] };
  const UNCONFIRMED_MAIL = { confirmed: false, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: [MAIL_GAP], undated: [] };
  const CONFIRMED_MAIL = { confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: [MAIL_GAP], undated: [] };

  const makeCase = (kind, coverage, { includeClean = true } = {}) => {
    const cleanJob = jobRecord('A', {
      jobId: ids.job.A, employer: 'Clean Co', employerKey: 'clean-co', title: 'Support Engineer',
      postingId: 'CL-1', url: 'https://clean.example.test/1', listId: ids.list, number: 1, selected: true,
      history: [], historyRows: EMPTY_LIST,
      applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
    });
    const baseTarget = jobRecord('B', {
      jobId: ids.job.B, employer: 'Held Co', employerKey: 'held-co', title: 'Support Engineer',
      postingId: 'HD-1', url: 'https://held.example.test/1', listId: ids.list, number: 2, selected: true,
      history: [], historyRows: EMPTY_LIST,
      applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
    });
    const base = mkdtempSync(join(tmpdir(), `tapjob-fix7-p7b-${kind}-`));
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
    const all = recordsV2({ includeOldHistory: kind === 'uncopiedOldCell' });
    all.Profile = [
      ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
      { ...SEARCH_SETTING },
      { key: 'historyCoverage', value: JSON.stringify(coverage), scope: '', source: 'tapjob', updatedAt: NOW },
    ];
    all.Answers = [];
    all.Replies = [];
    all.Applications = [];
    all.ApplicationHistory = [];
    const jobs = includeClean ? [cleanJob] : [];
    let expectedAskedJobId = ids.job.B;

    if (kind === 'damaged') {
      const missingRow = makeSoundRow(baseTarget, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed' });
      baseTarget.historyRows = formatHistoryRows('', [missingRow]);
      jobs.push(baseTarget);
    } else if (kind === 'uncopiedOldCell') {
      baseTarget.oldHistory = JSON.stringify([{ source: 'old log', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' }]);
      baseTarget.historyRows = EMPTY_LIST;
      jobs.push(baseTarget);
    } else if (kind === 'siteWarningBlocker' || kind === 'siteWarningCutMidPark') {
      // Earlier record of the same posting has an open site warning; twin on openList is eligible for offer/approval.
      const priorJob = jobRecord('C', {
        jobId: ids.job.C, employer: 'Held Co', employerKey: 'held-co', title: 'Support Engineer',
        postingId: 'HD-1', url: 'https://held.example.test/1', listId: null, number: null, selected: false,
        history: [], historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      });
      expectedAskedJobId = ids.job.C;
      all.Profile.push({
        key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
        value: JSON.stringify({ listId: ids.make(7890), mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.C, 'r']] }, count: 1, ready: true }),
      });
      all.Applications = [applicationRecord('C', kind === 'siteWarningBlocker' ? 'parked' : 'queued', {
        applicationId: ids.app.C, jobId: ids.job.C, batchId: ids.batch,
        blockers: kind === 'siteWarningBlocker' ? ['history'] : [],
        nextAction: kind === 'siteWarningBlocker' ? 'Site says applied' : '',
        evidence: [
          { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: priorJob.title, url: priorJob.url },
          { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site says already applied' },
        ],
      })];
      jobs.push(priorJob, baseTarget);
    } else if (kind === 'unsettled') {
      const ambigRow = makeSoundRow(baseTarget, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'ambiguous' });
      baseTarget.historyRows = formatHistoryRows('', [ambigRow]);
      all.ApplicationHistory = [ambigRow];
      jobs.push(baseTarget);
    }
    all.Jobs = jobs;
    const services = createPracticeServices(all, { version: 2, includeOldHistory: kind === 'uncopiedOldCell' });
    let clock = Date.parse(NOW);
    const tick = (ms = 1000) => new Date(clock += ms).toISOString();
    const read = async () => ({
      root: project, binding, accounts: await services.mail.accounts(),
      file: await services.sheet.fileMetadata(), tabs: (await readSnapshot(services, V2_TABS)).tabs,
      now: tick(),
    });
    const opts = { project, lockRoot, versions: [1, 2] };
    return { project, lockRoot, binding, services, read, opts, expectedAskedJobId };
  };

  for (const kind of ['damaged', 'uncopiedOldCell', 'siteWarningBlocker', 'siteWarningCutMidPark', 'unsettled']) {
    // (1) Unconfirmed with only MAIL_GAP: MUST NOT ask 'inventory' again; asks 'gaps' with unsettled naming the job.
    {
      const env = makeCase(kind, UNCONFIRMED_MAIL);
      const chk = find('check', await env.read(), env.opts);
      assert.equal(chk.ok, true, `${kind} unconfirmed: ${chk.reason}`);
      assert.equal(chk.historyQuestion.ask, 'gaps', `${kind}: must not fall back to inventory`);
      assert.ok(chk.historyQuestion.unsettled.some((q) => q.jobId === env.expectedAskedJobId && q.mark), `${kind}: unsettled must name ${env.expectedAskedJobId} with mark`);
      assert.equal(chk.approval.ok, false);
      assert.match(chk.approval.first, /historyQuestion/);
    }

    // (2) A mail gap plus an ordinary uncertain record needs a mail check. Repairs and warnings still need the person.
    {
      const env = makeCase(kind, CONFIRMED_MAIL);
      const locked = find('lock', await env.read(), env.opts);
      for (const a of locked.writes.appends ?? []) await env.services.sheet.appendRecords(a.tab, a.records);
      const chk = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
      assert.equal(chk.ok, true, `${kind} mail-only: ${chk.reason}`);
      assert.equal(chk.historyQuestion.ask, 'gaps');
      const record = chk.historyQuestion.unsettled.find((q) => q.jobId === env.expectedAskedJobId);
      assert.ok(record);
      if (kind === 'damaged' || kind === 'uncopiedOldCell') assert.ok(record.repair && record.issue);
      if (kind.startsWith('siteWarning')) assert.equal(record.siteWarnings[0].detail, 'Site says already applied');
      assert.match(chk.historyQuestion.how, /repairs and site warnings/i);
      assert.equal(chk.approval.ok, false);
      assert.equal(/nothing to answer/i.test(chk.approval.first), kind === 'unsettled', kind);
      const offInput = await env.read();
      const off = batch.offer({ ...offInput, runId: locked.runId, listId: ids.list }, { lockRoot: env.lockRoot, now: offInput.now, versions: [1, 2] });
      assert.equal(off.ok, false);
      assert.match(off.reason, /earlier applications are not confirmed yet/i);
      assert.equal(off.finish, kind === 'unsettled' ? 'historyCheck' : undefined, kind);
    }

    // (3) Covered: approval.jobs excludes the affected job, historyQuestion asks about it, and offer agrees (refusing when alone, excluding when paired with clean job).
    {
      const env = makeCase(kind, COVERED, { includeClean: true });
      const locked = find('lock', await env.read(), env.opts);
      for (const a of locked.writes.appends ?? []) await env.services.sheet.appendRecords(a.tab, a.records);
      const chk = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
      assert.equal(chk.ok, true, `${kind} covered: ${chk.reason}`);
      assert.equal(chk.approval.ok, true);
      assert.deepEqual(chk.approval.jobs.map((j) => j.employer), ['Clean Co'], `${kind}: affected job must not be in approval.jobs`);
      assert.equal(chk.historyQuestion?.ask, 'unsettled', `${kind}: historyQuestion must ask when covered`);
      assert.ok(chk.historyQuestion.unsettled.some((q) => q.jobId === env.expectedAskedJobId && q.mark), `${kind}: historyQuestion must name ${env.expectedAskedJobId}`);
      const offInput = await env.read();
      const off = batch.offer({ ...offInput, runId: locked.runId, listId: ids.list }, { lockRoot: env.lockRoot, now: offInput.now, versions: [1, 2] });
      assert.equal(off.ok, true, `${kind} offer: ${off.reason}`);
      assert.equal(off.count, 1);
      assert.ok(off.left.some((l) => l.jobId === ids.job.B && l.ask?.some((a) => a.jobId === env.expectedAskedJobId)), `${kind}: offer.left must ask about ${env.expectedAskedJobId}`);
      assert.doesNotMatch(off.screen, /Say whether you did\.|Say if it has ended\./, kind);
    }

    // (4) Covered with ONLY the affected job on the list: approval.jobs is [] and offer refuses with left naming it.
    {
      const env = makeCase(kind, COVERED, { includeClean: false });
      const locked = find('lock', await env.read(), env.opts);
      for (const a of locked.writes.appends ?? []) await env.services.sheet.appendRecords(a.tab, a.records);
      const chk = find('check', { ...(await env.read()), runId: locked.runId }, env.opts);
      assert.equal(chk.ok, true, `${kind} alone: ${chk.reason}`);
      assert.equal(chk.approval.ok, true);
      assert.deepEqual(chk.approval.jobs, []);
      const offInput = await env.read();
      const off = batch.offer({ ...offInput, runId: locked.runId, listId: ids.list }, { lockRoot: env.lockRoot, now: offInput.now, versions: [1, 2] });
      assert.equal(off.ok, false);
      assert.ok(off.left.some((l) => l.jobId === ids.job.B && l.ask?.some((a) => a.jobId === env.expectedAskedJobId)), `${kind}: sole-job offer refusal must name ${env.expectedAskedJobId}`);
    }
  }
});

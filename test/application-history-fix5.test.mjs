// Fix round 5 named regression tests for application-history/2:
// Point 1: Verifying heartbeat/lock/older-plan writes never closes the unfinished stored ledger.
// Point 2: A changed cell (list cleared, old cell edited, or 1st row's source changed) never stops
//          missing ApplicationHistory rows of the same job; all rows land first, then conflict closes ledger
//          and repair question shows every record.
// Point 3: Interrupted `trim` stores its ledger through the shared helper (`plan` and `trim`), refuses
//          follow-up steps with LEDGER_PENDING, survives heartbeat, and verify finishes every answer/job.
// Point 4: Version 1 release writes every cell master writes in exact order even when a release cell
//          already has its target value (`nextAction: ''`, `RULED_OUT`, `UNCONFIRMED`, `batch.next`).
// Point 5: Claude Code `verify(latest)` on v2 keeps both write-order checks ("may still be on its way"
//          and "read began before the last write was over") across every save of a multi-save plan.
// Point 6: `historyMarks` removed from batch.report/find.check/find.report; missing or stale mark on
//          v2 batch.history and find.plan writes nothing and returns current records + mark in `ask`,
//          and resending with that mark succeeds; both guides document it.
// Point 7: `code: "MALFORMED"` in search step error answers is returned on version 2 only.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { createWorld, startRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { describeHistoryQuestion, eventIdFor, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { RULED_OUT, UNCONFIRMED } from '../skills/shared/lib/history.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const ME = 'person@example.test';
const EMPTY_LIST = formatHistoryRows('', []);
const V2_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', APPLICATION_HISTORY_TAB];
const NONE = { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' };
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

function leadFor(employer, { postingId, url, title = 'Support Engineer', pass = 1, eligibility = [] } = {}) {
  return {
    employer, title, location: 'Remote (US)', postingId, url,
    aliases: [], source: 'careers', sourceKind: 'careers', pass,
    destination: { trusted: true, open: true }, checkedAt: NOW,
    titleMatch: 'yes', locationMatch: 'yes', jurisdiction: 'US',
    eligibility, requirements: NONE, mustHaves: [],
    pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
    fit: 'strong', reason: 'Matches duties',
  };
}

function makeSoundRow(job, { position, date, outcome, confidence, source, role = '', replaces = [], answerTo = '', postingMatch = 'exact' }) {
  const base = { jobId: job.jobId, position, date, outcome, confidence, source, role, postingMatch, replaces, answerTo, recordedAt: NOW };
  return { ...base, eventId: eventIdFor(base) };
}

function makePlainV2(t, { change, start = NOW } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix5-plain-'));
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
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  all.Jobs = [];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);
  const services = createPracticeServices(all, { version: 2 });
  let clock = Date.parse(start);
  let seq = 9100;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = () => new Date(clock += 1000).toISOString();
  const read = async () => ({
    root: project, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
    tabs: (await readSnapshot(services, V2_TABS)).tabs, now: tick(),
  });
  const apply = async (writes) => {
    if (!writes) return;
    if (writes.before?.length) await services.sheet.updateCells(writes.before);
    for (const a of writes.appends ?? []) await services.sheet.appendRecords(a.tab, a.records ?? [a.record]);
    if (writes.updates?.length) await services.sheet.updateCells(writes.updates);
  };
  const store = async () => loadStore({ tabs: (await readSnapshot(services, V2_TABS)).tabs }, { tabs: V2_TABS, versions: [1, 2] });
  const opts = { project, lockRoot, newId, versions: [1, 2] };
  return { project, lockRoot, binding, services, opts, read, apply, store, tick };
}

function makeClaudeV2(t, { change, session = 'fix5-claude-sess' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix5-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
  all.Jobs = [];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  change?.(all);

  const connector = createClaudeConnector({ address: ME });
  const v2Tabs = Object.keys(tabsForVersion(2));
  const tabs = v2Tabs.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
  const sheet = connector.add(ME, 'Tapjob - Fix5', { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));

  let clock = Date.now() - 20_000;
  let callNum = 0;
  let seq = 9500;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = () => new Date(clock = Math.min(Date.now(), clock + 100)).toISOString();

  const startRead = () => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } }, { project, now: tick() });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    return { id, req, raw };
  };
  const finishRead = ({ id, req, raw }) => {
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: tick(), lockRoot });
  };
  const runFind = (cmd, extra = {}, { existingRead = false } = {}) => {
    if (!existingRead) finishRead(startRead());
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: tick(), ...extra,
    }, { session, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      return { ...keepSave(rest, { ...writes, writes }, { session, project, taken, step: cmd, now: tick(), lockRoot }), _rawWrites: writes };
    }
    return res;
  };
  const startWrite = () => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] },
    }, { project, now: tick(), lockRoot });
    assert.ok(filled?.hookSpecificOutput?.updatedInput, `fillWrite denied: ${filled?.hookSpecificOutput?.permissionDecisionReason}`);
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    return {
      id, reqs,
      complete: (count = reqs.length) => {
        const slice = reqs.slice(0, count);
        const resp = slice.length ? connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice }) : JSON.stringify({ spreadsheetId: sheet.id, replies: [] });
        endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
      },
      fail503: (landCount = 0) => {
        const slice = reqs.slice(0, landCount);
        if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
        endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project });
      },
      arriveLate: (count = reqs.length) => {
        const slice = reqs.slice(0, count);
        if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
      },
    };
  };
  const sendSave = ({ cutAfterRequest = Infinity, cutAppendRowsAt = null, error503 = false } = {}) => {
    const w = startWrite();
    if (error503) w.fail503(Math.min(cutAfterRequest, w.reqs.length));
    else if (cutAppendRowsAt && cutAppendRowsAt.reqIndex < w.reqs.length) {
      const slice = w.reqs.slice(0, cutAppendRowsAt.reqIndex + 1).map((req, idx) => (
        idx === cutAppendRowsAt.reqIndex && req.appendCells
          ? { appendCells: { ...req.appendCells, rows: req.appendCells.rows.slice(0, cutAppendRowsAt.rows) } }
          : req
      ));
      if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: w.id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: w.reqs }, error: '400 INVALID_ARGUMENT' }, { project });
    } else if (cutAfterRequest < w.reqs.length) {
      const slice = w.reqs.slice(0, cutAfterRequest);
      if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: w.id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: w.reqs }, error: '400 INVALID_ARGUMENT' }, { project });
    } else w.complete();
    return w;
  };
  const ageWrites = (ms = 4 * 60_000) => {
    const dir = join(project, '.tapjob', 'reads');
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.writing')) continue;
      const p = join(dir, f);
      const obj = JSON.parse(readFileSync(p, 'utf8'));
      obj.at = new Date(Date.parse(obj.at) - ms).toISOString();
      writeFileSync(p, JSON.stringify(obj));
    }
  };
  const storeNow = () => {
    const tabsObj = Object.fromEntries(V2_TABS.map((title) => {
      const tRows = sheet.tabs.find((x) => x.title === title).rows;
      return [title, { pages: [{ startRow: 1, count: tRows.length, values: tRows, more: false, grid: { before: tRows.length, after: tRows.length } }] }];
    }));
    return loadStore({ tabs: tabsObj }, { tabs: V2_TABS, versions: [1, 2] });
  };
  return { project, lockRoot, sheet, startRead, finishRead, runFind, startWrite, sendSave, ageWrites, storeNow };
}

// ---- Point 1: Verifying heartbeat / lock / older plan never closes unfinished stored ledger ----

test('P1 (fix5): verify of lock, heartbeat, or older plan writes does not close the unfinished stored ledger', async (t) => {
  const env = makePlainV2(t);
  const locked = find('lock', await env.read(), env.opts);
  assert.equal(locked.ok, true);
  await env.apply(locked.writes);

  // Older plan 1 lands completely and is verified.
  const plan1 = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor('FirstCo', { postingId: 'F-1', url: 'https://first.example.test/1', pass: 1 })],
    passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
  }, env.opts);
  assert.equal(plan1.ok, true, plan1.reason);
  await env.apply(plan1.writes);
  const vPlan1 = find('verify', { ...(await env.read()), writes: plan1.writes }, env.opts);
  assert.equal(vPlan1.ok, true, vPlan1.reason);

  // Plan 2 adds confirmed application for AppliedH, cut before AppliedH's Jobs/ApplicationHistory rows land!
  const plan2 = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [],
    history: {
      entries: [
        { employer: 'AppliedG', role: 'Support Engineer', postingId: 'AP-G', url: 'https://g.example.test/1', date: '2026-11-01', disposition: 'applied', evidence: 'mail-g', confidence: 'confirmed' },
        { employer: 'AppliedH', role: 'Support Engineer', postingId: 'AP-H', url: 'https://h.example.test/1', date: '2026-11-02', disposition: 'applied', evidence: 'mail-h', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true, noMail: 'No mailbox' },
    },
    passes: [{ source: 'careers', pass: 2, query: 'q2', cursor: '', complete: true, gaps: [] }],
  }, env.opts);
  assert.equal(plan2.ok, true, plan2.reason);
  // Cut after ONLY AppliedG's Jobs row!
  const jobsAppend = plan2.writes.appends.find((a) => a.tab === 'Jobs');
  await env.services.sheet.appendRecords('Jobs', [jobsAppend.records[0]]);

  // Run heartbeat and save it.
  const hb = find('heartbeat', { ...(await env.read()), runId: locked.runId }, env.opts);
  assert.equal(hb.ok, true);
  await env.apply(hb.writes);

  // Verify lock's writes, heartbeat's writes, and older plan1's writes: NONE may delete search.ledger!
  for (const [label, otherWrites] of [['lock', locked.writes], ['heartbeat', hb.writes], ['older plan1', plan1.writes]]) {
    const vOther = find('verify', { ...(await env.read()), writes: otherWrites }, env.opts);
    assert.equal(vOther.ok, true, `${label} verify: ${vOther.reason}`);
    const kept = JSON.parse(readFileSync(join(env.project, '.tapjob', 'search.json'), 'utf8'));
    assert.ok(kept.ledger, `verify(${label}) must NOT delete the unfinished plan2 ledger!`);
  }

  // Next plan offering AppliedH as a candidate MUST still refuse with LEDGER_PENDING!
  const blocked = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor('AppliedH', { postingId: 'AP-H', url: 'https://h.example.test/1', pass: 3 })],
    passes: [{ source: 'careers', pass: 3, query: 'q3', cursor: '', complete: true, gaps: [] }],
  }, env.opts);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'LEDGER_PENDING');

  // Now verify plan2 itself -> finishes AppliedG and AppliedH, closes search.ledger, and subsequent plan drops AppliedH!
  let v = find('verify', { ...(await env.read()), writes: plan2.writes }, env.opts);
  while (!v.ok) {
    assert.ok(v.writes, v.reason);
    await env.apply(v.writes);
    v = find('verify', { ...(await env.read()), writes: v.writes }, env.opts);
  }
  const afterClose = JSON.parse(readFileSync(join(env.project, '.tapjob', 'search.json'), 'utf8'));
  assert.equal(afterClose.ledger, undefined, 'verify of plan2 itself must close search.ledger');

  const plan3 = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor('AppliedH', { postingId: 'AP-H', url: 'https://h.example.test/1', pass: 3 })],
    passes: [{ source: 'careers', pass: 3, query: 'q3', cursor: '', complete: true, gaps: [] }],
  }, env.opts);
  assert.equal(plan3.ok, true, plan3.reason);
  assert.equal(plan3.summary.removed.some((r) => r.employer === 'AppliedH' && r.reason === 'already applied'), true);
});

// ---- Point 2: A changed cell never stops missing ApplicationHistory rows of the same job ----

test('P2 (fix5): cut after 1st of 2 evidence rows + hand edit (cleared list, changed old cell, changed 1st row source) lands 2nd row first, then closes with both records in repair question', async (t) => {
  for (const kind of ['clearedList', 'changedOldCell', 'changedFirstRowSource']) {
    const jobId = ids.job.H;
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('H', {
          jobId, employer: 'TwoRow Co', employerKey: 'tworow-co', title: 'Support Engineer',
          postingId: 'TR-1', url: 'https://tworow.example.test/1',
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);

    const planned = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [],
      history: {
        entries: [
          { employer: 'TwoRow Co', role: 'Support Engineer', postingId: 'TR-1', url: 'https://tworow.example.test/1', date: '2026-10-01', disposition: 'applied', evidence: 'ambig-note', confidence: 'ambiguous' },
          { employer: 'TwoRow Co', role: 'Support Engineer', postingId: 'TR-1', url: 'https://tworow.example.test/1', date: '2026-10-05', disposition: 'applied', evidence: 'confirmed-receipt', confidence: 'confirmed' },
        ],
        mail: { checked: true, complete: true, noMail: 'No mailbox' },
      },
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    }, env.opts);
    assert.equal(planned.ok, true, `${kind}: ${planned.reason}`);

    // Apply `before` and ONLY the first ApplicationHistory row (ambiguous), cutting before the 2nd (confirmed)!
    if (planned.writes.before?.length) await env.services.sheet.updateCells(planned.writes.before);
    const histAppend = planned.writes.appends.find((a) => a.tab === APPLICATION_HISTORY_TAB);
    assert.equal(histAppend.records.length, 2, `${kind}: expected 2 planned history rows`);
    const [firstRow, secondRow] = histAppend.records;
    await env.services.sheet.appendRecords(APPLICATION_HISTORY_TAB, [firstRow]);

    // Now perform the hand edit!
    const snap = await readSnapshot(env.services, V2_TABS);
    if (kind === 'clearedList') {
      const jobsRows = snap.tabs.Jobs.pages[0].values;
      await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsRows[0].indexOf('historyRows'), header: 'historyRows', id: jobId, value: '' }]);
    } else if (kind === 'changedOldCell') {
      const jobsRows = snap.tabs.Jobs.pages[0].values;
      await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsRows[0].indexOf('history'), header: 'history', id: jobId, value: '[{"source":"hand","date":"2026-01-01","outcome":"applied","confidence":"confirmed"}]' }]);
    } else {
      const histRows = snap.tabs[APPLICATION_HISTORY_TAB].pages[0].values;
      await env.services.sheet.updateCells([{ tab: APPLICATION_HISTORY_TAB, row: 2, column: histRows[0].indexOf('source'), header: 'source', id: firstRow.eventId, value: 'hand-edited-source' }]);
    }

    // First verify MUST hand out the missing 2nd (confirmed) ApplicationHistory row WITHOUT overwriting the hand-edited cell!
    const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
    assert.equal(v1.ok, false, `${kind}: v1 must not be ok`);
    assert.equal(v1.ledgerClosed, undefined, `${kind}: v1 must NOT close ledger before 2nd row lands`);
    assert.ok(v1.writes, `${kind}: v1 must emit writes for missing 2nd row`);
    const emittedHist = v1.writes.appends.filter((a) => a.tab === APPLICATION_HISTORY_TAB).flatMap((a) => a.records);
    assert.deepEqual(emittedHist.map((r) => r.eventId), [secondRow.eventId], `${kind}: must append the missing confirmed row`);
    assert.equal((v1.writes.before ?? []).some((u) => u.header === 'historyRows'), false, `${kind}: must not overwrite historyRows`);
    assert.equal((v1.writes.updates ?? []).some((u) => u.header === 'historyRows' || u.header === 'history' || u.tab === APPLICATION_HISTORY_TAB), false, `${kind}: must not overwrite hand-edited cells`);
    await env.apply(v1.writes);

    // Next verify (all rows now stand): reports conflict, leaves hand-edited cell alone, closes ledger!
    let v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
    while (!v2.ok && !v2.ledgerClosed && v2.writes) {
      await env.apply(v2.writes);
      v2 = find('verify', { ...(await env.read()), writes: v2.writes }, env.opts);
    }
    assert.equal(v2.ok, false, `${kind}: conflict verify must report ok=false`);
    assert.equal(v2.ledgerClosed, true, `${kind}: conflict verify must close ledger once all rows stand`);
    assert.ok(v2.changed?.some((c) => c.includes(jobId)), `${kind}: must name conflicted job`);

    // Repair question now shows EVERY record (both the 1st row and the newly landed confirmed row)!
    const st = await env.store();
    assert.equal(st.applicationHistory.length, 2, `${kind}: both ApplicationHistory rows must stand`);
    assert.equal(st.historyIntegrity.get(jobId).whole, false, `${kind}: job must be not-whole requiring repair`);
    const q = describeHistoryQuestion(st, st.jobs[0], { now: env.tick() });
    assert.equal(q.repair, true, `${kind}: must be a repair question`);
    assert.equal(q.entries.length, 2, `${kind}: repair question must show both records`);
    assert.ok(q.entries.some((e) => e.source === 'confirmed-receipt' && e.confidence === 'confirmed'), `${kind}: confirmed record must appear in repair question`);
    independentCheckReadableTexts(st, `P2-${kind}`);
  }
});

// ---- Point 3: Interrupted `trim` stores its ledger through the shared helper ----

test('P3 (fix5): interrupted trim stores its ledger (both plain and Claude, and inside an apply run), refuses follow-up with LEDGER_PENDING, and verify finishes it', async (t) => {
  // Part A: Claude Code connector — trim with 2 answers cut after 1st answer, intervening heartbeat, verify(latest) finishes both!
  {
    const s = makeClaudeV2(t);
    const locked = s.runFind('lock');
    s.sendSave();
    const planned = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [
        leadFor('TrimAlpha', { postingId: 'TA-1', url: 'https://ta.example.test/1', eligibility: [{ question: 'Hold licence A?', status: 'unknown' }] }),
        leadFor('TrimBeta', { postingId: 'TB-1', url: 'https://tb.example.test/1', eligibility: [{ question: 'Hold licence B?', status: 'unknown' }] }),
      ],
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    });
    assert.equal(planned.ok, true, planned.reason);
    s.sendSave();
    const vPlan = s.runFind('verify', { writes: 'latest' });
    assert.equal(vPlan.ok, true, vPlan.reason);

    const listId = planned.summary.listId;
    const trimmed = s.runFind('trim', { runId: locked.runId, listId, eligibility: { 1: 'yes', 2: 'yes' } });
    assert.equal(trimmed.ok, true, trimmed.reason);
    // Cut trim INSIDE the Answers appendCells request so ONLY the 1st of 2 answers lands (2nd answer + both Jobs updates lost)!
    s.sendSave({ cutAppendRowsAt: { reqIndex: 0, rows: 1 } });
    assert.equal(s.storeNow().answers.length, 1, 'cut inside appendCells must leave only 1 of 2 answers in Sheet');
    assert.ok(JSON.parse(readFileSync(join(s.project, '.tapjob', 'search.json'), 'utf8')).ledger, 'trim must store its ledger in search.json');

    // Follow-up plan and trim MUST refuse with LEDGER_PENDING!
    const blockedPlan = s.runFind('plan', { runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [], passes: [] });
    assert.equal(blockedPlan.ok, false);
    assert.equal(blockedPlan.code, 'LEDGER_PENDING');
    const blockedTrim = s.runFind('trim', { runId: locked.runId, listId, remove: [1] });
    assert.equal(blockedTrim.ok, false);
    assert.equal(blockedTrim.code, 'LEDGER_PENDING');

    // verify(latest) finishes the remaining answer + both Jobs updates without duplicating answer 1!
    let v = s.runFind('verify', { writes: 'latest' });
    while (!v.ok) {
      assert.ok(v.save, `trim verify stalled: ${v.reason}`);
      s.sendSave();
      v = s.runFind('verify', { writes: 'latest' });
    }
    const st = s.storeNow();
    assert.equal(st.answers.length, 2, 'both answers must be in Sheet with no duplicates');
    assert.equal(st.jobs.filter((j) => j.selected).length, 2, 'both trimmed jobs must be selected');
  }

  // Part B: Plain connector — `trim` called inside an `apply` run (no prior `find lock` / search.json) still stores its ledger!
  {
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Profile = all.Profile.filter((p) => !p.key.startsWith('batch/'));
        all.Jobs = [jobRecord('A', {
          jobId: ids.job.A, listId: ids.list, number: 1, selected: false, dismissed: false, verification: 'unverified',
          reason: 'Waiting on eligibility (US): Hold licence A? · Matches duties',
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.Applications = [];
        all.Answers = [];
      },
    });
    try {
      await startRun(world, ids.run);
      const binding = JSON.parse(readFileSync(join(world.root, '.tapjob', 'binding.json'), 'utf8'));
      const snap = await readSnapshot(world.services, V2_TABS);
      const tr = find('trim', {
        root: world.root, binding, accounts: await world.services.mail.accounts(),
        file: await world.services.sheet.fileMetadata(), tabs: snap.tabs, now: world.now(),
        runId: ids.run, listId: ids.list, eligibility: { 1: 'yes' },
      }, { project: world.root, lockRoot: world.lockRoot, versions: [1, 2] });
      assert.equal(tr.ok, true, tr.reason);
      // Cut trim (apply nothing): search.json MUST hold the ledger so batch.next refuses with LEDGER_PENDING!
      assert.ok(JSON.parse(readFileSync(join(world.root, '.tapjob', 'search.json'), 'utf8')).ledger, 'trim in apply run must store ledger');
      const blockedNext = await world.step('next', { mode: 'away' });
      assert.equal(blockedNext.ok, false);
      assert.equal(blockedNext.code, 'LEDGER_PENDING');
    } finally {
      world.cleanup();
    }
  }
});

// ---- Point 4: Version 1 release with each release cell already at its target ----

test('P4 (fix5): v1 batch.history and batch.next write every cell master writes in exact order even when nextAction is already empty or at target', async () => {
  // batch.history with nextAction already '' -> writes blockers, updatedAt, nextAction, state in exact order
  {
    const world = createWorld({
      steps: batch,
      change(all) {
        const j = all.Jobs.find((x) => x.jobId === ids.job.H);
        j.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: '',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: j.title, url: j.url }],
        })];
      },
    });
    try {
      await startRun(world, ids.run);
      const res = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] });
      assert.equal(res.ok, true, res.reason);
      const appUpdates = res.updates.filter((u) => u.tab === 'Applications');
      assert.deepEqual(appUpdates.map((u) => [u.header, u.value]), [
        ['blockers', '[]'],
        ['updatedAt', res.updates.find((u) => u.tab === 'Applications' && u.header === 'updatedAt').value],
        ['nextAction', ''],
        ['state', 'queued'],
      ]);
    } finally {
      world.cleanup();
    }
  }

  // batch.history with nextAction already RULED_OUT and UNCONFIRMED -> still writes blockers, updatedAt, nextAction
  for (const [label, note, setup] of [
    ['already RULED_OUT', RULED_OUT, (all) => {
      const jA = all.Jobs.find((x) => x.jobId === ids.job.A);
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jA.employer = 'Employer H'; jA.employerKey = 'employer-h';
      jA.history = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }];
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: RULED_OUT, updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
    ['already UNCONFIRMED', UNCONFIRMED, (all) => {
      all.Profile = all.Profile.filter((p) => p.key !== 'historyCoverage');
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: UNCONFIRMED, updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
  ]) {
    const world = createWorld({ steps: batch, change: setup });
    try {
      await startRun(world, ids.run);
      const res = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] });
      assert.equal(res.ok, true, `${label}: ${res.reason}`);
      const appUpdates = res.updates.filter((u) => u.tab === 'Applications');
      assert.deepEqual(appUpdates.map((u) => u.header), ['blockers', 'updatedAt', 'nextAction'], `${label}: exact headers`);
      assert.equal(appUpdates[2].value, note);
    } finally {
      world.cleanup();
    }
  }

  // batch.next releasing a parked siteBlock row whose nextAction is already '' -> writes blockers, nextAction, state
  {
    const world = createWorld({
      steps: batch,
      change(all) {
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['siteBlock'], nextAction: '',
          updatedAt: '2026-12-20T10:00:00.000Z',
          evidence: [{ at: '2026-12-20T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' }],
        })];
      },
    });
    try {
      await startRun(world, ids.run);
      const res = await world.step('next', { mode: 'away' });
      assert.equal(res.ok, true, res.reason);
      const appUpdates = res.updates.filter((u) => u.tab === 'Applications');
      assert.deepEqual(appUpdates.map((u) => [u.header, u.value]), [
        ['blockers', '[]'],
        ['nextAction', ''],
        ['state', 'queued'],
      ]);
    } finally {
      world.cleanup();
    }
  }
});

// ---- Point 5: Late arrival & read-before-write-over after EACH save of a multi-save plan ----

test('P5 (fix5): Claude Code verify(latest) waits on 503 and refuses read-before-write-over after save 1, save 2, and coverage save', (t) => {
  // Multi-save plan: existing job G has 1 missing gap row + 1 new row + new Profile.historyCoverage row
  // -> Save 1 (new row + historyRows), Save 2 (gap row + falling readable text), Save 3 (new Profile.historyCoverage row).
  const gSpec = { jobId: ids.job.G, employer: 'Employer G', employerKey: 'employer-g', title: 'Role G', postingId: 'PG-5', url: 'https://g5.example.test/1' };
  const gGap = makeSoundRow(gSpec, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail-1', role: 'Role G' });
  const s = makeClaudeV2(t, {
    change(all) {
      all.Profile = all.Profile.filter((r) => r.key !== 'historyCoverage');
      all.Jobs = [jobRecord('G', {
        ...gSpec, selected: false, dismissed: false, history: [],
        historyRows: formatHistoryRows('', [gGap]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      })];
    },
  });
  const locked = s.runFind('lock');
  assert.equal(locked.ok, true);
  s.sendSave();

  const planned = s.runFind('plan', {
    runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
    history: {
      answered: true,
      sources: [{ name: 'mail', read: true, from: '2026-01-01', to: '2026-12-20' }],
      entries: [
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-5', url: 'https://g5.example.test/1', evidence: 'mail-1', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
        { employer: 'Employer G', role: 'Role G', postingId: 'PG-5', url: 'https://g5.example.test/1', evidence: 'mail-2', date: '2026-12-05', disposition: 'rejected', confidence: 'confirmed' },
      ],
      mail: { checked: true, complete: true, noMail: 'No mailbox' },
    },
  });
  assert.equal(planned.ok, true, planned.reason);
  assert.ok(planned.save);

  // Test late arrival (503 -> wait -> arrives late -> verify sees it landed) + read-before-write-over on EVERY save!
  let saveNum = 0;
  let hasNextSave = true;
  while (hasNextSave) {
    saveNum += 1;
    // Start the write, take a read BEFORE it ends, then end with 503 (not landed yet)!
    const w = s.startWrite();
    const earlySnap = s.startRead();
    w.fail503(0);
    s.finishRead(earlySnap);

    // 1. Must refuse while write may still be on its way (503)!
    const vWait = s.runFind('verify', { writes: 'latest' }, { existingRead: true });
    assert.equal(vWait.ok, false, `save ${saveNum}: verify must refuse on in-flight 503`);
    assert.equal(vWait.save, undefined, `save ${saveNum}: verify must NOT hand out save again while first may still arrive`);
    assert.match(vWait.reason, /still be on its way|Wait \d+ minute/i, `save ${saveNum}: expected wait message, got: ${vWait.reason}`);

    // 2. Now the save ARRIVES LATE! Fresh read + verify(latest) sees it landed and advances cleanly!
    w.arriveLate();
    const vNext = s.runFind('verify', { writes: 'latest' });
    if (vNext.ok) {
      hasNextSave = false;
    } else {
      assert.ok(vNext.save, `save ${saveNum}: expected next save after late arrival, got: ${vNext.reason}`);
    }
  }
  assert.ok(saveNum >= 3, `expected at least 3 saves (save 1, save 2, coverage save 3), saw ${saveNum}`);

  // Also test "that read began before the last write was over" on a definitely-completed partial write!
  const planB = s.runFind('plan', {
    runId: locked.runId, width: 'mustHaves', sources: ['careers'],
    candidates: [leadFor('OrderCo', { postingId: 'OC-1', url: 'https://oc.example.test/1', pass: 1 })],
    passes: [{ source: 'careers', pass: 1, query: 'q-order', cursor: '', complete: true, gaps: [] }],
  });
  assert.equal(planB.ok, true, planB.reason);
  const wb = s.startWrite();
  const snapBeforeOver = s.startRead();
  wb.complete(1); // completes cleanly with .wrote AFTER snapBeforeOver began!
  s.finishRead(snapBeforeOver);
  const vBeforeOver = s.runFind('verify', { writes: 'latest' }, { existingRead: true });
  assert.equal(vBeforeOver.ok, false);
  assert.equal(vBeforeOver.save, undefined, 'must NOT hand out writes on read-before-write-over');
  assert.match(vBeforeOver.reason, /read began before the last write was over/i);

  // Fresh read after write ended succeeds cleanly!
  let vFix = s.runFind('verify', { writes: 'latest' });
  while (!vFix.ok) {
    assert.ok(vFix.save, vFix.reason);
    s.sendSave();
    vFix = s.runFind('verify', { writes: 'latest' });
  }
  assert.equal(vFix.ok, true);
  independentCheckReadableTexts(s.storeNow(), 'P5 final', { exact: true });
});

// ---- Point 6: `historyMarks` removed; missing/old mark returns current records + mark in `ask` ----

test('P6 (fix5): historyMarks removed; missing or old v2 mark in batch.history and find.plan writes nothing, returns ask with records and mark, and resend succeeds; guides document it', async (t) => {
  // Part A: batch.history & batch.report on v2 (settled job, unasked answer without mark, then stale mark)
  {
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
        const ev = makeSoundRow(jH, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail' });
        jH.historyRows = formatHistoryRows('', [ev]);
        jH.applicationStatus = APPLICATION_STATUS.APPLIED;
        jH.employerHistory = NO_EMPLOYER_HISTORY;
        all.Jobs = [jH];
        all.ApplicationHistory = [ev];
        all.Applications = [];
        all.Replies = [];
      },
    });
    try {
      await startRun(world, ids.run);
      const rep = await world.step('report', {});
      assert.equal(rep.historyMarks, undefined, 'v2 batch.report must not return historyMarks');

      // Missing mark -> writes nothing, returns `ask` with current records and fresh `mark`!
      const noMark = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01' }] });
      assert.equal(noMark.ok, false);
      assert.equal(noMark.code, 'STALE_MARK');
      assert.equal(noMark.updates, undefined);
      assert.equal(noMark.appends, undefined);
      assert.equal(noMark.ask?.length, 1);
      assert.equal(noMark.ask[0].jobId, ids.job.H);
      assert.ok(typeof noMark.ask[0].mark === 'string' && noMark.ask[0].mark.length > 0);
      assert.equal(noMark.ask[0].entries?.length, 1);
      assert.equal(noMark.ask[0].entries[0].source, 'old mail');

      // Old/stale mark -> writes nothing, returns `ask` with current records and fresh `mark`!
      const oldMark = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01', mark: 'v2:2026-12-01:1:1::0000000000000000:0000000000000000' }] });
      assert.equal(oldMark.ok, false);
      assert.equal(oldMark.code, 'STALE_MARK');
      assert.equal(oldMark.updates, undefined);
      assert.equal(oldMark.ask?.[0]?.mark, noMark.ask[0].mark);
      assert.equal(oldMark.ask?.[0]?.entries?.length, 1);

      // Resending with the returned `mark` succeeds!
      const ok = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01', mark: noMark.ask[0].mark }] });
      assert.equal(ok.ok, true, ok.reason);
      await world.save(ok);
      const st = await world.store();
      assert.equal(st.jobs[0].applicationStatus, APPLICATION_STATUS.ENDED);
    } finally {
      world.cleanup();
    }
  }

  // Part B: find.check, find.report, and find.plan on v2
  {
    const env = makePlainV2(t, {
      change(all) {
        const jH = jobRecord('H', {
          jobId: ids.job.H, employer: 'Settled Co', employerKey: 'settled-co', title: 'Support Engineer',
          postingId: 'SET-1', url: 'https://settled.example.test/1',
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.APPLIED, employerHistory: NO_EMPLOYER_HISTORY,
        });
        const ev = makeSoundRow(jH, { position: 1, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed', source: 'old mail' });
        jH.historyRows = formatHistoryRows('', [ev]);
        all.Jobs = [jH];
        all.ApplicationHistory = [ev];
      },
    });
    const chk = find('check', await env.read(), env.opts);
    assert.equal(chk.historyMarks, undefined, 'v2 find.check must not return historyMarks');
    const rep = find('report', await env.read(), env.opts);
    assert.equal(rep.historyMarks, undefined, 'v2 find.report must not return historyMarks');

    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);

    // Missing mark in find.plan -> writes nothing, returns `ask` with records and mark!
    const noMark = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01' }] },
      passes: [],
    }, env.opts);
    assert.equal(noMark.ok, false);
    assert.equal(noMark.code, 'STALE_MARK');
    assert.equal(noMark.writes, undefined);
    assert.equal(noMark.ask?.length, 1);
    assert.equal(noMark.ask[0].entries?.length, 1);
    assert.ok(typeof noMark.ask[0].mark === 'string' && noMark.ask[0].mark.length > 0);

    // Stale mark in find.plan -> writes nothing, returns `ask` with records and mark!
    const oldMark = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01', mark: 'v2:2026-12-01:1:1::0000000000000000:0000000000000000' }] },
      passes: [],
    }, env.opts);
    assert.equal(oldMark.ok, false);
    assert.equal(oldMark.code, 'STALE_MARK');
    assert.equal(oldMark.writes, undefined);
    assert.equal(oldMark.ask?.[0]?.mark, noMark.ask[0].mark);

    // Resending with returned mark succeeds!
    const ok = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'rejected', date: '2026-12-01', mark: noMark.ask[0].mark }] },
      passes: [],
    }, env.opts);
    assert.equal(ok.ok, true, ok.reason);
    await env.apply(ok.writes);
  }

  // Part C: Both SKILL.md guides mention the missing/out-of-date mark flow
  const applyGuide = readFileSync(new URL('../skills/tapjob-apply/SKILL.md', import.meta.url), 'utf8');
  const findGuide = readFileSync(new URL('../skills/tapjob-find/SKILL.md', import.meta.url), 'utf8');
  assert.match(applyGuide, /without a `mark`.*out of date/s);
  assert.match(findGuide, /without a `mark`.*out of date/s);
});

// ---- Point 7: `code: "MALFORMED"` in search step error answers is version 2 only ----

test('P7 (fix5): search step refusal on malformed Sheet omits code on v1 and returns code:"MALFORMED" on v2', async (t) => {
  // Version 1 malformed Jobs tab -> NO `code` field!
  {
    const base = mkdtempSync(join(tmpdir(), 'tapjob-fix5-p7-v1-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const project = join(base, 'project');
    const lockRoot = join(base, 'locks');
    mkdirSync(join(project, '.tapjob'), { recursive: true });
    const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME };
    const all = records();
    all.Profile = [...all.Profile.filter((r) => r.key !== 'search'), { ...SEARCH_SETTING }];
    const services = createPracticeServices(all);
    const snap = await readSnapshot(services);
    // Corrupt Jobs.selected value to trigger TapjobError('MALFORMED')
    const selCol = snap.tabs.Jobs.pages[0].values[0].indexOf('selected');
    snap.tabs.Jobs.pages[0].values[1][selCol] = 'not-a-boolean';
    const res = find('check', {
      root: project, binding, accounts: await services.mail.accounts(),
      file: await services.sheet.fileMetadata(), tabs: snap.tabs, now: NOW,
    }, { project, lockRoot, versions: [1, 2] });
    assert.equal(res.ok, false);
    assert.equal(res.code, undefined, `v1 search refusal must NOT include code: ${JSON.stringify(res)}`);
  }

  // Version 2 malformed Jobs tab -> returns `code: 'MALFORMED'`!
  {
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('A', { history: [], historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY })];
      },
    });
    const input = await env.read();
    const selCol = input.tabs.Jobs.pages[0].values[0].indexOf('selected');
    input.tabs.Jobs.pages[0].values[1][selCol] = 'not-a-boolean';
    const res = find('check', input, env.opts);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MALFORMED', `v2 search refusal must include code:"MALFORMED": ${JSON.stringify(res)}`);
  }
});

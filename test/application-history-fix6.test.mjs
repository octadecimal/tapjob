// Fix round 6 TDD regression tests for Points 1, 2, 3, 5, 6, and 7.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, lastSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { buildHistoryMark, describeHistoryQuestion, eventIdFor, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { applicationRecord, ids, jobRecord, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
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
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix6-plain-'));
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
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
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
  let seq = 9000;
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

function makeClaudeV2(t, { session = 'fix6-sess', change } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix6-claude-'));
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
  const sheet = connector.add(ME, 'Tapjob-Fix6', { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  let clock = Date.now() - 20_000;
  let callNum = 0;
  let seq = 9500;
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

  // Supports cutting either by request count OR inside an appendCells request by row count.
  const sendSave = ({ saveReq = SAVE_REQUEST, cutAfterRequest = Infinity, cutAppendRowsAt = null, fail503 = false, fail400 = false } = {}) => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [saveReq] },
    }, { project, now: tick(200), lockRoot });
    if (filled?.hookSpecificOutput?.permissionDecision === 'deny') {
      return { denied: true, reason: filled.hookSpecificOutput.permissionDecisionReason };
    }
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    if (fail503) {
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project });
      return { denied: false, total: reqs.length, sent: 0 };
    }
    let slice = reqs.slice(0, cutAfterRequest);
    let wasCut = cutAfterRequest < reqs.length;
    if (cutAppendRowsAt && cutAppendRowsAt.reqIndex < slice.length) {
      slice = slice.slice(0, cutAppendRowsAt.reqIndex + 1).map((req, idx) => {
        if (idx !== cutAppendRowsAt.reqIndex || !req.appendCells) return req;
        wasCut = true;
        return { appendCells: { ...req.appendCells, rows: req.appendCells.rows.slice(0, cutAppendRowsAt.rows) } };
      });
    }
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

// ============================================================================
// Point 1: `verify` acts ONLY on the one stored open ledger of this run
// ============================================================================

test('P1a (fix6): trim remove 1 -> keep 1 -> remove 1, then verify with 2nd writes returns no save and leaves job 1 removed (plain & Claude)', async (t) => {
  // Plain connector
  {
    const env = makePlainV2(t, {
      change(all) {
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
    assert.equal(t1.ok, true, t1.reason);
    await env.apply(t1.writes);
    assert.equal(find('verify', { ...(await env.read()), writes: t1.writes }, env.opts).ok, true);

    const t2 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, keep: [1] }, env.opts);
    assert.equal(t2.ok, true, t2.reason);
    await env.apply(t2.writes);
    assert.equal(find('verify', { ...(await env.read()), writes: t2.writes }, env.opts).ok, true);

    const t3 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, remove: [1] }, env.opts);
    assert.equal(t3.ok, true, t3.reason);
    await env.apply(t3.writes);
    assert.equal(find('verify', { ...(await env.read()), writes: t3.writes }, env.opts).ok, true);

    // Now verify with the 2nd trim's (keep 1) writes -> MUST NOT hand out writes or restore job 1!
    const vOld = find('verify', { ...(await env.read()), writes: t2.writes }, env.opts);
    assert.equal(vOld.ok, false, 'verifying older superseded trim must not say ok');
    assert.equal(vOld.writes, undefined, 'verifying older superseded trim must return NO writes');
    assert.match(vOld.reason, /no longer open.*latest choice.*check.*really missing/i, `expected next-step guidance, got: ${vOld.reason}`);
    const st = await env.store();
    assert.equal(st.jobs[0].dismissed, true, 'job 1 must stay dismissed');
    assert.equal(st.jobs[0].selected, false, 'job 1 must stay unselected');
  }

  // Claude Code connector
  {
    const s = makeClaudeV2(t, {
      change(all) {
        all.Jobs = [jobRecord('A', {
          jobId: ids.job.A, listId: ids.list, number: 1, selected: true, dismissed: false, verification: 'verified',
          history: [], historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
      },
    });
    const locked = s.runFind('lock');
    s.sendSave();

    const t1 = s.runFind('trim', { runId: locked.runId, listId: ids.list, remove: [1] });
    assert.equal(t1.ok, true, t1.reason);
    s.sendSave();
    assert.equal(s.runFind('verify', { writes: 'latest' }).ok, true);

    const t2 = s.runFind('trim', { runId: locked.runId, listId: ids.list, keep: [1] });
    assert.equal(t2.ok, true, t2.reason);
    s.sendSave();
    assert.equal(s.runFind('verify', { writes: 'latest' }).ok, true);

    const t3 = s.runFind('trim', { runId: locked.runId, listId: ids.list, remove: [1] });
    assert.equal(t3.ok, true, t3.reason);
    s.sendSave();
    assert.equal(s.runFind('verify', { writes: 'latest' }).ok, true);

    // Explicit older writes of t2 on Claude connector -> NO save, NO writes, job 1 stays dismissed!
    const vOld = s.runFind('verify', { writes: t2._rawWrites });
    assert.equal(vOld.ok, false);
    assert.equal(vOld.save, undefined, 'must queue no save for older trim writes');
    assert.equal(vOld._rawWrites, undefined, 'must return no writes for older trim writes');
    assert.match(vOld.reason, /no longer open.*latest choice.*check.*really missing/i);
    assert.equal(s.storeNow().jobs[0].dismissed, true);
    assert.equal(s.storeNow().jobs[0].selected, false);

    // And verify(latest) changes nothing either!
    const vLatest = s.runFind('verify', { writes: 'latest' });
    assert.equal(vLatest.save, undefined);
    assert.equal(s.storeNow().jobs[0].dismissed, true);
    assert.equal(s.storeNow().jobs[0].selected, false);
  }
});

test('P1b (fix6): old plan writes verified after a history row was deleted later return no save and restore nothing (plain & Claude)', async (t) => {
  // Plain connector
  {
    const env = makePlainV2(t);
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);

    const p1 = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        entries: [{ employer: 'DeletedRowCo', role: 'Support Engineer', postingId: 'DR-1', url: 'https://dr.example.test/1', date: '2026-10-01', disposition: 'applied', evidence: 'mail-dr', confidence: 'confirmed' }],
        mail: { checked: true, complete: true, noMail: 'No mailbox' },
      },
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    }, env.opts);
    assert.equal(p1.ok, true, p1.reason);
    await env.apply(p1.writes);
    assert.equal(find('verify', { ...(await env.read()), writes: p1.writes }, env.opts).ok, true);
    assert.equal((await env.store()).applicationHistory.length, 1);

    // Delete the ApplicationHistory row later (simulate hand deletion in Sheet!)
    const histRows = env.services.sheet.tables?.ApplicationHistory ?? env.services.sheet._tabs?.ApplicationHistory;
    // Remove row 2 via read-modify or direct practice service tab:
    const snap = await readSnapshot(env.services, V2_TABS);
    assert.equal(snap.tabs[APPLICATION_HISTORY_TAB].pages[0].values.length, 2);
    // Clear the row cells or remove via sheet state: in practice service, recreate snapshot without row 2
    const tabsWithoutHist = {
      ...snap.tabs,
      [APPLICATION_HISTORY_TAB]: {
        pages: [{
          startRow: 1,
          count: 1,
          values: [snap.tabs[APPLICATION_HISTORY_TAB].pages[0].values[0]],
          more: false,
          grid: { before: 1, after: 1 },
        }],
      },
    };
    const vAfterDelete = find('verify', { ...(await env.read()), tabs: tabsWithoutHist, writes: p1.writes }, env.opts);
    assert.equal(vAfterDelete.ok, false, 'old closed plan after row deletion must not say ok');
    assert.equal(vAfterDelete.writes, undefined, 'old closed plan must return NO writes to restore deleted row');
    assert.match(vAfterDelete.reason, /no longer open.*latest choice.*check.*really missing/i);
  }

  // Claude Code connector
  {
    const s = makeClaudeV2(t);
    const locked = s.runFind('lock');
    s.sendSave();
    const p1 = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        entries: [{ employer: 'DeletedRowCo', role: 'Support Engineer', postingId: 'DR-1', url: 'https://dr.example.test/1', date: '2026-10-01', disposition: 'applied', evidence: 'mail-dr', confidence: 'confirmed' }],
        mail: { checked: true, complete: true, noMail: 'No mailbox' },
      },
      passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
    });
    assert.equal(p1.ok, true, p1.reason);
    s.sendSave();
    assert.equal(s.runFind('verify', { writes: 'latest' }).ok, true);
    assert.equal(s.storeNow().applicationHistory.length, 1);

    // Delete the ApplicationHistory row from the Sheet
    const histTab = s.sheet.tabs.find((x) => x.title === APPLICATION_HISTORY_TAB);
    histTab.rows.splice(1, 1);
    assert.equal(s.storeNow().applicationHistory.length, 0);

    const vAfterDelete = s.runFind('verify', { writes: p1._rawWrites });
    assert.equal(vAfterDelete.ok, false);
    assert.equal(vAfterDelete.save, undefined, 'must not queue a save to restore deleted row');
    assert.equal(vAfterDelete._rawWrites, undefined);
    assert.equal(s.storeNow().applicationHistory.length, 0, 'deleted row must not be restored');
  }
});

test('P1c (fix6): same writes verified twice still ok; older save while another ledger is open names verify with open save and keeps kept saves; missing stored ledger tells to run step again', async (t) => {
  // Plain: verify same writes twice -> ok; older non-landed writes while open ledger exists -> names open save
  {
    const env = makePlainV2(t, {
      change(all) {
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
    // Second verify of same completed writes -> STILL ok: true!
    assert.equal(find('verify', { ...(await env.read()), writes: t1.writes }, env.opts).ok, true);

    // Now t2 keeps job 1 (not applied yet -> open ledger exists!)
    const t2 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, keep: [1] }, env.opts);
    assert.equal(t2.ok, true);
    // Apply t2 partially so t1 no longer matches (dismissed=false landed, selected=true did not)
    await env.services.sheet.updateCells(t2.writes.updates.filter((u) => u.header === 'dismissed'));

    // Verify older t1 while t2 is open -> ok: false, NO writes, names verify with the open save, keeps t2's ledger!
    const vOldWhileOpen = find('verify', { ...(await env.read()), writes: t1.writes }, env.opts);
    assert.equal(vOldWhileOpen.ok, false);
    assert.equal(vOldWhileOpen.writes, undefined);
    assert.match(vOldWhileOpen.reason, /verify.*open save/i, `got: ${vOldWhileOpen.reason}`);

    // Real open t2 verify finishes it!
    let v2 = find('verify', { ...(await env.read()), writes: t2.writes }, env.opts);
    while (!v2.ok) {
      assert.ok(v2.writes, v2.reason);
      await env.apply(v2.writes);
      v2 = find('verify', { ...(await env.read()), writes: v2.writes }, env.opts);
    }
    assert.equal(v2.ok, true);

    // If nothing is stored although writes never landed (e.g. search.json lost) -> say to run step again from a fresh read!
    const t3 = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, remove: [1] }, env.opts);
    assert.equal(t3.ok, true);
    rmSync(join(env.project, '.tapjob', 'search.json'), { force: true });
    const vNoStored = find('verify', { ...(await env.read()), writes: t3.writes }, env.opts);
    assert.equal(vNoStored.ok, false);
    assert.equal(vNoStored.writes, undefined);
    assert.match(vNoStored.reason, /no longer open.*latest choice.*check.*really missing/i, `got: ${vNoStored.reason}`);
  }

  // Claude: lost heartbeat save -> verify(latest) says SAVE_AGAIN and MUST NOT forget kept saves!
  {
    const s = makeClaudeV2(t);
    const locked = s.runFind('lock');
    s.sendSave();
    const hb = s.runFind('heartbeat', { runId: locked.runId });
    assert.equal(hb.ok, true, hb.reason);
    s.sendSave({ cutAfterRequest: 0, fail400: true });
    assert.ok(lastSave(s.project, s.session, { lockRoot: s.lockRoot }), 'lost heartbeat save must be kept');

    const vLostHb = s.runFind('verify', { writes: 'latest' });
    assert.equal(vLostHb.ok, false);
    assert.match(vLostHb.reason, /SAVE_AGAIN|not in the Sheet/i);
    assert.ok(lastSave(s.project, s.session, { lockRoot: s.lockRoot }), 'verify must NOT forget kept saves when it did not finish the save!');
    const resent = s.sendSave({ saveReq: SAVE_AGAIN_REQUEST });
    assert.equal(resent.denied, false, resent.reason);
    assert.equal(s.runFind('verify', { writes: 'latest' }).ok, true);
  }
});

// ============================================================================
// Point 2: Half-saved ANSWER rows never disappear after a hand edit (both connectors)
// ============================================================================

test('P2a (fix6): ambiguous record -> ended on the 12th (2 rows) -> cut after list & row 1 -> hand edit (list cleared, old cell, original row source) -> row 2 lands first, then conflict closes ledger, repair question shows every record (plain & Claude)', async (t) => {
  for (const connector of ['plain', 'claude']) {
    for (const editKind of ['listCleared', 'oldCellChanged', 'origRowSourceChanged']) {
      const jobId = ids.job.H;
      const ambigSpec = { jobId, employer: 'AnswerTwo Co', employerKey: 'answertwo-co', title: 'Support Engineer', postingId: 'AT-1', url: 'https://at.example.test/1' };
      const ambigRow = makeSoundRow(ambigSpec, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'ambiguous', source: 'old-mail-note' });
      const initJobs = (all) => {
        all.Jobs = [jobRecord('H', {
          ...ambigSpec,
          history: [],
          historyRows: formatHistoryRows('', [ambigRow]),
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
          employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.ApplicationHistory = [ambigRow];
      };

      if (connector === 'plain') {
        const env = makePlainV2(t, { change: initJobs });
        const locked = find('lock', await env.read(), env.opts);
        await env.apply(locked.writes);
        const s0 = await env.store();
        const mark = buildHistoryMark(s0, s0.jobs[0], { now: env.tick() });

        const planned = find('plan', {
          ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: {
            answered: true,
            sources: [{ name: 'mail', read: true, from: '2026-01-01', to: '2026-12-01' }],
            mail: { checked: true, complete: true, noMail: 'No mailbox' },
            resolutions: [{ jobId, outcome: 'rejected', date: '2026-10-12', mark }],
          },
          passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
        }, env.opts);
        assert.equal(planned.ok, true, `${connector}/${editKind}: ${planned.reason}`);

        // Cut after historyRows list and ONLY 1st of the 2 planned answer rows!
        if (planned.writes.before?.length) await env.services.sheet.updateCells(planned.writes.before);
        const histAppend = planned.writes.appends.find((a) => a.tab === APPLICATION_HISTORY_TAB);
        assert.equal(histAppend.records.length, 2, `${connector}/${editKind}: expected 2 answer rows`);
        const [row1, row2] = histAppend.records;
        await env.services.sheet.appendRecords(APPLICATION_HISTORY_TAB, [row1]);

        // Hand edit!
        const snap = await readSnapshot(env.services, V2_TABS);
        if (editKind === 'listCleared') {
          const jobsHdr = snap.tabs.Jobs.pages[0].values[0];
          await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsHdr.indexOf('historyRows'), header: 'historyRows', id: jobId, value: '' }]);
        } else if (editKind === 'oldCellChanged') {
          const jobsHdr = snap.tabs.Jobs.pages[0].values[0];
          await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsHdr.indexOf('history'), header: 'history', id: jobId, value: '[{"source":"hand","date":"2026-01-01","outcome":"applied","confidence":"confirmed"}]' }]);
        } else {
          const histHdr = snap.tabs[APPLICATION_HISTORY_TAB].pages[0].values[0];
          await env.services.sheet.updateCells([{ tab: APPLICATION_HISTORY_TAB, row: 2, column: histHdr.indexOf('source'), header: 'source', id: ambigRow.eventId, value: 'hand-changed-orig-source' }]);
        }

        // First verify MUST rescue row2 FIRST without overwriting hand-edited cell!
        const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
        assert.equal(v1.ok, false, `${connector}/${editKind}: v1 not ok`);
        assert.equal(v1.ledgerClosed, undefined, `${connector}/${editKind}: v1 must NOT close ledger before row2 lands`);
        assert.ok(v1.writes, `${connector}/${editKind}: v1 must emit writes for missing row2`);
        const emittedHist = v1.writes.appends.filter((a) => a.tab === APPLICATION_HISTORY_TAB).flatMap((a) => a.records);
        assert.deepEqual(emittedHist.map((r) => r.eventId), [row2.eventId], `${connector}/${editKind}: must append missing 2nd answer row`);
        assert.equal((v1.writes.before ?? []).some((u) => u.header === 'historyRows'), false, `${connector}/${editKind}: must not overwrite historyRows`);
        await env.apply(v1.writes);

        // Next verify(s) finish any other unchanged writes, then report conflict and close ledger!
        let v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
        while (!v2.ok && !v2.ledgerClosed && v2.writes) {
          await env.apply(v2.writes);
          v2 = find('verify', { ...(await env.read()), writes: v2.writes }, env.opts);
        }
        assert.equal(v2.ok, false, `${connector}/${editKind}: final verify must report conflict`);
        assert.equal(v2.ledgerClosed, true, `${connector}/${editKind}: ledger must close once all rows stand`);
        assert.ok(v2.changed?.some((c) => c.includes(jobId)), `${connector}/${editKind}: must name job in changed`);

        const st = await env.store();
        assert.equal(st.applicationHistory.length, 3, `${connector}/${editKind}: original + both answer rows must stand`);
        assert.equal(st.profile.historyCoverage?.confirmed === true, false, `${connector}/${editKind}: coverage must NOT be confirmed after rescue!`);
        const q = describeHistoryQuestion(st, st.jobs[0], { now: env.tick() });
        assert.equal(q.repair, true, `${connector}/${editKind}: must show repair question`);
        assert.ok(q.entries.some((e) => e.outcome === 'rejected' && e.date === '2026-10-01'), `${connector}/${editKind}: 1st answer row must appear in repair question`);
        assert.ok(q.entries.some((e) => e.outcome === 'rejected' && e.date === '2026-10-12' && e.source === 'your answer'), `${connector}/${editKind}: 2nd answer row must appear in repair question`);
        if (editKind === 'oldCellChanged') {
          assert.equal(q.uncopiedOldHistory, true, `${connector}/${editKind}: uncopied old cell entry must be flagged`);
          assert.equal(q.uncopiedEntries.length, 1, `${connector}/${editKind}: hand old-cell entry must appear in repair question`);
        } else if (editKind === 'listCleared') {
          assert.equal(q.entries.length, 3, `${connector}/${editKind}: repair question must show all 3 rows`);
        } else {
          assert.match(q.issue, /damaged row ID|changed row/i, `${connector}/${editKind}: issue must describe changed original row`);
          assert.equal(q.entries.length, 2, `${connector}/${editKind}: repair question shows both current answer rows`);
        }
        independentCheckReadableTexts(st, `P2a-${connector}-${editKind}`);
      } else {
        const s = makeClaudeV2(t, { change: initJobs });
        const locked = s.runFind('lock');
        s.sendSave();
        const s0 = s.storeNow();
        const mark = buildHistoryMark(s0, s0.jobs[0], { now: s.tick() });

        const planned = s.runFind('plan', {
          runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
          history: {
            answered: true,
            sources: [{ name: 'mail', read: true, from: '2026-01-01', to: '2026-12-01' }],
            mail: { checked: true, complete: true, noMail: 'No mailbox' },
            resolutions: [{ jobId, outcome: 'rejected', date: '2026-10-12', mark }],
          },
          passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
        });
        assert.equal(planned.ok, true, `${connector}/${editKind}: ${planned.reason}`);

        // Cut after `before` (historyRows list) and ONLY row 1 inside ApplicationHistory appendCells!
        const beforeCount = (planned._rawWrites.before ?? []).length;
        const sent = s.sendSave({ cutAppendRowsAt: { reqIndex: beforeCount, rows: 1 } });
        assert.equal(sent.denied, false);
        assert.equal(s.storeNow().applicationHistory.length, 2, `${connector}/${editKind}: only orig + row1 landed`);

        // Hand edit!
        const jobsRows = s.sheet.tabs.find((x) => x.title === 'Jobs').rows;
        const histRows = s.sheet.tabs.find((x) => x.title === APPLICATION_HISTORY_TAB).rows;
        if (editKind === 'listCleared') {
          jobsRows[1][jobsRows[0].indexOf('historyRows')] = '';
        } else if (editKind === 'oldCellChanged') {
          jobsRows[1][jobsRows[0].indexOf('history')] = '[{"source":"hand","date":"2026-01-01","outcome":"applied","confidence":"confirmed"}]';
        } else {
          histRows[1][histRows[0].indexOf('source')] = 'hand-changed-orig-source';
        }

        // First verify(latest) MUST rescue row 2 first!
        const v1 = s.runFind('verify', { writes: 'latest' });
        assert.equal(v1.ok, false);
        assert.equal(v1.ledgerClosed, undefined);
        assert.ok(v1.save, `${connector}/${editKind}: must queue save for missing row 2`);
        s.sendSave();

        let v2 = s.runFind('verify', { writes: 'latest' });
        while (!v2.ok && !v2.ledgerClosed && v2.save) {
          s.sendSave();
          v2 = s.runFind('verify', { writes: 'latest' });
        }
        assert.equal(v2.ok, false);
        assert.equal(v2.ledgerClosed, true);
        assert.ok(v2.changed?.some((c) => c.includes(jobId)));

        const st = s.storeNow();
        assert.equal(st.applicationHistory.length, 3, `${connector}/${editKind}: all 3 rows must stand`);
        assert.equal(st.profile.historyCoverage?.confirmed === true, false, `${connector}/${editKind}: coverage must NOT be confirmed after rescue!`);
        const q = describeHistoryQuestion(st, st.jobs[0], { now: s.tick() });
        assert.equal(q.repair, true);
        assert.ok(q.entries.some((e) => e.outcome === 'rejected' && e.date === '2026-10-01'));
        assert.ok(q.entries.some((e) => e.outcome === 'rejected' && e.date === '2026-10-12' && e.source === 'your answer'));
        if (editKind === 'oldCellChanged') {
          assert.equal(q.uncopiedOldHistory, true);
          assert.equal(q.uncopiedEntries.length, 1);
        } else if (editKind === 'listCleared') {
          assert.equal(q.entries.length, 3);
        } else {
          assert.match(q.issue, /damaged row ID|changed row/i);
          assert.equal(q.entries.length, 2);
        }
        independentCheckReadableTexts(st, `P2a-${connector}-${editKind}`);
      }
    }
  }
});

test('P2b (fix6): applied answer cut after its historyRows list landed + list edited by hand -> missing row lands first, conflict closes ledger, repair question shows every record (plain & Claude)', async (t) => {
  for (const connector of ['plain', 'claude']) {
    const jobId = ids.job.H;
    const ambigSpec = { jobId, employer: 'AppliedAns Co', employerKey: 'appliedans-co', title: 'Support Engineer', postingId: 'AA-1', url: 'https://aa.example.test/1' };
    const ambigRow = makeSoundRow(ambigSpec, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'ambiguous', source: 'old-mail' });
    const initJobs = (all) => {
      all.Jobs = [jobRecord('H', {
        ...ambigSpec,
        history: [],
        historyRows: formatHistoryRows('', [ambigRow]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.ApplicationHistory = [ambigRow];
    };

    if (connector === 'plain') {
      const env = makePlainV2(t, { change: initJobs });
      const locked = find('lock', await env.read(), env.opts);
      await env.apply(locked.writes);
      const s0 = await env.store();
      const mark = buildHistoryMark(s0, s0.jobs[0], { now: env.tick() });

      const planned = find('plan', {
        ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
        history: { resolutions: [{ jobId, outcome: 'applied', date: '2026-10-02', mark }] },
        passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
      }, env.opts);
      assert.equal(planned.ok, true, planned.reason);
      // Cut right after `before` (historyRows list landed, 0 answer rows landed!)
      await env.services.sheet.updateCells(planned.writes.before);
      assert.equal((await env.store()).applicationHistory.length, 1);

      // Edit historyRows list by hand
      const snap = await readSnapshot(env.services, V2_TABS);
      const jobsHdr = snap.tabs.Jobs.pages[0].values[0];
      await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: jobsHdr.indexOf('historyRows'), header: 'historyRows', id: jobId, value: `${EMPTY_LIST} deadbeef0000111122223333` }]);

      const v1 = find('verify', { ...(await env.read()), writes: planned.writes }, env.opts);
      assert.equal(v1.ok, false);
      assert.equal(v1.ledgerClosed, undefined);
      assert.ok(v1.writes.appends.some((a) => a.tab === APPLICATION_HISTORY_TAB && a.records.length >= 1), 'must rescue missing applied answer row');
      await env.apply(v1.writes);

      let v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
      while (!v2.ok && !v2.ledgerClosed && v2.writes) {
        await env.apply(v2.writes);
        v2 = find('verify', { ...(await env.read()), writes: v2.writes }, env.opts);
      }
      assert.equal(v2.ok, false);
      assert.equal(v2.ledgerClosed, true);

      const st = await env.store();
      assert.equal(st.applicationHistory.length, 2, 'orig + applied answer row must stand');
      const q = describeHistoryQuestion(st, st.jobs[0], { now: env.tick() });
      assert.equal(q.repair, true);
      assert.equal(q.entries.length, 2);
      independentCheckReadableTexts(st, 'P2b-plain');
    } else {
      const s = makeClaudeV2(t, { change: initJobs });
      const locked = s.runFind('lock');
      s.sendSave();
      const s0 = s.storeNow();
      const mark = buildHistoryMark(s0, s0.jobs[0], { now: s.tick() });

      const planned = s.runFind('plan', {
        runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
        history: { resolutions: [{ jobId, outcome: 'applied', date: '2026-10-02', mark }] },
        passes: [{ source: 'careers', pass: 1, query: 'q1', cursor: '', complete: true, gaps: [] }],
      });
      assert.equal(planned.ok, true, planned.reason);
      const beforeCount = (planned._rawWrites.before ?? []).length;
      assert.ok(beforeCount > 0, 'historyRows must be in before');
      s.sendSave({ cutAfterRequest: beforeCount });
      assert.equal(s.storeNow().applicationHistory.length, 1);

      const jobsRows = s.sheet.tabs.find((x) => x.title === 'Jobs').rows;
      jobsRows[1][jobsRows[0].indexOf('historyRows')] = `${EMPTY_LIST} deadbeef0000111122223333`;

      const v1 = s.runFind('verify', { writes: 'latest' });
      assert.equal(v1.ok, false);
      assert.equal(v1.ledgerClosed, undefined);
      assert.ok(v1.save);
      s.sendSave();

      let v2 = s.runFind('verify', { writes: 'latest' });
      while (!v2.ok && !v2.ledgerClosed && v2.save) {
        s.sendSave();
        v2 = s.runFind('verify', { writes: 'latest' });
      }
      assert.equal(v2.ok, false);
      assert.equal(v2.ledgerClosed, true);

      const st = s.storeNow();
      assert.equal(st.applicationHistory.length, 2);
      const q = describeHistoryQuestion(st, st.jobs[0], { now: s.tick() });
      assert.equal(q.repair, true);
      assert.equal(q.entries.length, 2);
      independentCheckReadableTexts(st, 'P2b-claude');
    }
  }
});

test('P2c (fix6): answer refused before anything was saved stays refused with STALE_MARK and stores no ledger', async (t) => {
  const jobId = ids.job.H;
  const ambigSpec = { jobId, employer: 'StaleRefuse Co', employerKey: 'stalerefuse-co', title: 'Support Engineer', postingId: 'SR-1', url: 'https://sr.example.test/1' };
  const ambigRow = makeSoundRow(ambigSpec, { position: 1, date: '2026-10-01', outcome: 'applied', confidence: 'ambiguous', source: 'old-mail' });
  const env = makePlainV2(t, {
    change(all) {
      all.Jobs = [jobRecord('H', {
        ...ambigSpec,
        history: [],
        historyRows: formatHistoryRows('', [ambigRow]),
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
        employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.ApplicationHistory = [ambigRow];
    },
  });
  const locked = find('lock', await env.read(), env.opts);
  await env.apply(locked.writes);

  const refused = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
    history: { resolutions: [{ jobId, outcome: 'rejected', date: '2026-10-12', mark: 'v2:stale-bogus-mark' }] },
    passes: [],
  }, env.opts);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'STALE_MARK');
  assert.equal(refused.writes, undefined);
  assert.ok(refused.ask?.some((q) => q.jobId === jobId));
  const search = JSON.parse(readFileSync(join(env.project, '.tapjob', 'search.json'), 'utf8'));
  assert.equal(search.ledger, undefined);
});

// ============================================================================
// Point 3: `batch.history` accepts the mark it just gave for a settled site denial
// ============================================================================

test('P3 (fix6): batch.history on settled site denial (no other history) gives a fresh mark and accepts it when person says they did apply', async () => {
  const world = createWorld({
    version: 2,
    steps: batch,
    change(all) {
      all.Jobs = [jobRecord('H', {
        jobId: ids.job.H, employer: 'DeniedSite Co', employerKey: 'deniedsite-co', title: 'Support Engineer',
        postingId: 'DS-1', url: 'https://ds.example.test/1',
        listId: ids.list, number: 1, selected: true, dismissed: false, verification: 'verified',
        history: [], historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [applicationRecord('H', 'queued', {
        applicationId: ids.app.H, jobId: ids.job.H, blockers: [], nextAction: '',
        evidence: [
          { at: '2026-12-20T09:00:00.000Z', kind: 'approved', detail: 'Approved' },
          { at: '2026-12-20T10:00:00.000Z', kind: 'historyWarning', detail: 'Site said already applied' },
          { at: '2026-12-20T11:00:00.000Z', kind: 'historyDenied', detail: 'Person said they did not apply', mark: 'v2:old-settled-mark', date: '2026-12-20', warnings: ['2026-12-20T10:00:00.000Z'] },
        ],
      })];
      all.ApplicationHistory = [];
      all.Replies = [];
    },
  });
  try {
    await startRun(world, ids.run);

    // Step 1: Call batch.history without a mark -> returns STALE_MARK with fresh mark in `ask`
    const first = await world.step('history', {
      resolutions: [{ jobId: ids.job.H, outcome: 'applied', date: '2026-12-15' }],
    });
    assert.equal(first.ok, false);
    assert.equal(first.code, 'STALE_MARK', `expected STALE_MARK with ask, got: ${first.reason}`);
    const freshMark = first.ask?.find((q) => q.jobId === ids.job.H)?.mark;
    assert.ok(freshMark, 'ask must provide a fresh mark for settled site denial');

    // Step 2: Call batch.history with that fresh mark -> MUST succeed and record the confirmed applied row!
    const second = await world.step('history', {
      resolutions: [{ jobId: ids.job.H, outcome: 'applied', date: '2026-12-15', mark: freshMark }],
    });
    assert.equal(second.ok, true, `batch.history must accept the fresh mark it just gave: ${second.reason}`);
    await world.save(second);

    const st = await world.store();
    assert.equal(st.applicationHistory.length, 1);
    assert.equal(st.applicationHistory[0].outcome, 'applied');
    assert.equal(st.applicationHistory[0].date, '2026-12-15');
    assert.equal(st.jobs[0].applicationStatus, APPLICATION_STATUS.APPLIED);
    independentCheckReadableTexts(st, 'P3-batch-settled-denial');
    await stopRun(world);
  } finally {
    world.cleanup();
  }
});

// ============================================================================
// Point 5: LEDGER_PENDING names tapjob-find's verify (not apply's email verify)
// ============================================================================

test('P5 (fix6): LEDGER_PENDING reason names tapjob-find verify in both find and batch', async (t) => {
  const env = makePlainV2(t, {
    change(all) {
      all.Jobs = [jobRecord('A', {
        jobId: ids.job.A, listId: ids.list, number: 1, selected: true,
        history: [], historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
      })];
    },
  });
  const locked = find('lock', await env.read(), env.opts);
  await env.apply(locked.writes);
  const p1 = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor('PendCo', { postingId: 'PN-1', url: 'https://pn.example.test/1', pass: 1 })],
    passes: [{ source: 'careers', pass: 1, query: 'pn-q', cursor: '', complete: true, gaps: [] }],
  }, env.opts);
  assert.equal(p1.ok, true);
  // Don't apply p1 -> ledger is pending!
  const blockedFind = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [], passes: [],
  }, env.opts);
  assert.equal(blockedFind.code, 'LEDGER_PENDING');
  assert.match(blockedFind.reason, /tapjob-find.*verify/i, `find LEDGER_PENDING must name tapjob-find verify, got: ${blockedFind.reason}`);

  const snap = await env.read();
  const blockedBatch = batch.offer({ ...snap, runId: locked.runId, listId: ids.list }, { now: env.tick(), lockRoot: env.lockRoot, versions: [1, 2] });
  assert.equal(blockedBatch.code, 'LEDGER_PENDING');
  assert.match(blockedBatch.reason, /tapjob-find.*verify/i, `batch LEDGER_PENDING must name tapjob-find verify, got: ${blockedBatch.reason}`);
});

// ============================================================================
// Point 6: tapjob-find SKILL.md notes v2 cut-short trim is finished with verify
// ============================================================================

test('P6 (fix6): tapjob-find SKILL.md notes that on version 2 a cut-short trim is finished with verify', () => {
  const text = readFileSync(new URL('../skills/tapjob-find/SKILL.md', import.meta.url), 'utf8');
  assert.match(text, /cut-short `trim`.*version 2.*`verify`|version 2.*cut-short `trim`.*`verify`/i);
});

// ============================================================================
// Point 7: Lost `lock` save on Claude Code `verify(latest)` says send again (795a58d)
// ============================================================================

test('P7 (fix6): lost lock save on Claude Code verify(latest) says lock must be sent again (SAVE_AGAIN), as on 795a58d', (t) => {
  const s = makeClaudeV2(t);
  const locked = s.runFind('lock');
  assert.equal(locked.ok, true, locked.reason);
  assert.ok(locked.save);
  // Simulate lost lock save (0 requests landed, definite failure so not waiting on in-flight)
  s.sendSave({ cutAfterRequest: 0, fail400: true });

  const v = s.runFind('verify', { writes: 'latest' });
  assert.equal(v.ok, false, 'lost lock save must NOT return ok');
  assert.match(v.reason, /lock.*not in the Sheet|SAVE_AGAIN|send it again/i, `expected SAVE_AGAIN landing refusal for lost lock, got: ${v.reason}`);

  // Sending SAVE_AGAIN lands the lock, then verify(latest) succeeds!
  const resent = s.sendSave({ saveReq: SAVE_AGAIN_REQUEST });
  assert.equal(resent.denied, false, resent.reason);
  const v2 = s.runFind('verify', { writes: 'latest' });
  assert.equal(v2.ok, true, `after SAVE_AGAIN lands lock, verify(latest) must succeed: ${v2.reason}`);
});

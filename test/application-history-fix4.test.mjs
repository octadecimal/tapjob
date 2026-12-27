// Fix round 4 tests for application-history/2:
// Point 2: Half-saved denial to a legacy warning settles cleanly in a new run next day (batch & search).
// Point 3: Pending v2 ledger blocks second plan & other saving/handout steps (LEDGER_PENDING), allows
//          heartbeat/check/report/unlock/stop; verify(latest) works from ledger whatever landing says,
//          hands out missing rows & unchanged cells first, then reports changed cells, leaves them alone,
//          and closes the ledger so plan works again.
// Point 4: Release cells (blockers, updatedAt, nextAction, state) and historyCoverage.updatedAt use {was, want}.
// Point 5: Ledger is fixed when plan is made; verify never finds new releases; coverage is last write.
// Point 6: Plain connector verify on v2 refuses writes without ledger (writes.ledger).
// Point 7: Tests that catch planted faults (cell sent regardless of value, rows not compared, list not compared).
// Point 8: Marks in doubled scenario files come only from step outputs; v2 historyMarks exposed on v2 only.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import * as prepareCli from '../skills/tapjob-apply/prepare/cli.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { digestOf } from '../skills/shared/lib/digest.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { applicationRecord, ids, jobRecord, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { buildHistoryMark, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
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

function leadFor(employer, { postingId, url, title = 'Support Engineer', pass = 1 } = {}) {
  return {
    employer, title, location: 'Remote (US)', postingId, url,
    aliases: [], source: 'careers', sourceKind: 'careers', pass,
    destination: { trusted: true, open: true }, checkedAt: NOW,
    titleMatch: 'yes', locationMatch: 'yes', eligibility: [], requirements: NONE, mustHaves: [],
    pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
    fit: 'strong', reason: 'Matches duties',
  };
}

function makePlainV2(t, { change, start = NOW } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix4-plain-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');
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
  let seq = 5100;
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
  return {
    base, project, lockRoot, binding, services, newId, opts, tick, read, apply, store,
    advanceHours(h) { clock += h * 3600_000; },
    now() { return new Date(clock).toISOString(); },
  };
}

function makeClaudeV2(t, { change, session = 'fix4-claude-sess' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fix4-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');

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
  const sheet = connector.add(ME, 'Tapjob - Fix4', { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));

  let clock = Date.now() - 30_000;
  let callNum = 0;
  let seq = 6100;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = () => new Date(clock += 2000).toISOString();

  const runFind = (cmd, extra = {}, { sess = session } = {}) => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: sess, tool_input: { spreadsheetId: sheet.id } }, { project, now: tick() });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: sess, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: tick(), lockRoot });
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: tick(), ...extra,
    }, { session: sess, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      return keepSave(rest, { ...writes, writes }, { session: sess, project, taken, step: cmd, now: tick(), lockRoot });
    }
    return res;
  };

  const sendSave = ({ cutAfterRequest = Infinity, sess = session } = {}) => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: sess,
      tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] },
    }, { project, now: tick(), lockRoot });
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    if (cutAfterRequest >= reqs.length) {
      const resp = connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
      endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: sess, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
      return { total: reqs.length, sent: reqs.length };
    }
    const partial = reqs.slice(0, cutAfterRequest);
    if (partial.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: partial });
    endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: sess, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project });
    return { total: reqs.length, sent: partial.length };
  };

  const storeNow = () => {
    const tabsObj = Object.fromEntries(V2_TABS.map((title) => {
      const tRows = sheet.tabs.find((x) => x.title === title).rows;
      return [title, { pages: [{ startRow: 1, count: tRows.length, values: tRows, more: false, grid: { before: tRows.length, after: tRows.length } }] }];
    }));
    return loadStore({ tabs: tabsObj }, { tabs: V2_TABS, versions: [1, 2] });
  };

  return { project, lockRoot, sheet, binding, runFind, sendSave, storeNow, session, tick };
}

// ---- Point 2: Half-saved denial to a legacy warning settles in a new run next day (batch AND search) ----

test('P2: half-saved denial to a legacy warning (cut after evidence, stopped, new run next day) settles through batch AND search', async (t) => {
  const oldWarnAt = '2026-12-18T09:00:00.000Z';

  // Path A: settle through batch on the next day
  {
    const world = createWorld({
      version: 2,
      start: '2026-12-23T10:00:00.000Z',
      steps: batch,
      change(all) {
        all.Jobs = [all.Jobs.find((j) => j.jobId === ids.job.H)];
        all.Jobs[0].historyRows = EMPTY_LIST;
        all.Jobs[0].applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
        all.Jobs[0].employerHistory = NO_EMPLOYER_HISTORY;
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Legacy site warning',
          updatedAt: oldWarnAt,
          evidence: [{ at: '2026-12-18T08:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' }],
        })];
        all.ApplicationHistory = [];
        all.Replies = [];
        const bRow = all.Profile.find((r) => r.key === `batch/${ids.batch}`);
        bRow.value = JSON.stringify({ ...JSON.parse(bRow.value), count: 1 });
      },
    });
    try {
      await startRun(world, ids.run);
      const rep1 = await world.step('report', {});
      const q1 = (rep1.earlier ?? []).flatMap((e) => e.ask ?? []).find((x) => x.jobId === ids.job.H);
      assert.ok(q1?.mark, 'day 1 batch.report must show a mark for the legacy warning');

      const ans1 = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark: q1.mark }] });
      assert.equal(ans1.ok, true, ans1.reason);
      // Cut RIGHT AFTER Applications.evidence lands (blocker still stands, state still parked)!
      const evUpdate = ans1.updates.find((u) => u.tab === 'Applications' && u.header === 'evidence');
      assert.ok(evUpdate, 'v2 answer must write evidence first');
      await world.services.sheet.updateCells([evUpdate]);

      // Stop run, advance to the next day, start a new run!
      await stopRun(world);
      world.later(24);
      await startRun(world, ids.otherRun);

      const mid = await world.store();
      assert.deepEqual(mid.applications[0].blockers, ['history']);
      assert.equal(mid.applications[0].state, 'parked');
      assert.ok(mid.applications[0].evidence.some((e) => e.kind === 'historyDenied' && e.warnings.includes(oldWarnAt)));

      // Next day: batch.report MUST still ask with a fresh mark, and batch.history removes the blocker!
      const rep2 = await world.step('report', {});
      const q2 = (rep2.earlier ?? []).flatMap((e) => e.ask ?? []).find((x) => x.jobId === ids.job.H);
      assert.ok(q2?.mark, 'next-day batch.report must still give a question with a mark for standing history blocker');
      assert.notEqual(q2.mark, q1.mark, 'next-day mark reflects the new day');

      const ans2 = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark: q2.mark }] });
      assert.equal(ans2.ok, true, ans2.reason);
      await world.save(ans2);

      const done = await world.store();
      assert.equal(done.applications[0].state, 'queued');
      assert.deepEqual(done.applications[0].blockers, []);
      assert.equal(done.applications[0].nextAction, '');
      independentCheckReadableTexts(done, 'P2 batch settled', { exact: true });
    } finally {
      world.cleanup();
    }
  }

  // Path B: settle through search (`find.check` + `find.plan`) on the next day
  {
    const env = makePlainV2(t, {
      start: '2026-12-23T10:00:00.000Z',
      change(all) {
        all.Jobs = [jobRecord('H', {
          jobId: ids.job.H, historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
          employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Legacy site warning',
          updatedAt: oldWarnAt,
          evidence: [{ at: '2026-12-18T08:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' }],
        })];
      },
    });
    const lock1 = find('lock', await env.read(), env.opts);
    await env.apply(lock1.writes);
    const ask1 = find('plan', {
      ...(await env.read()), runId: lock1.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(ask1.ok, false);
    assert.equal(ask1.code, 'STALE_MARK');
    const m1 = (ask1.ask ?? []).find((x) => x.jobId === ids.job.H)?.mark;
    assert.ok(m1, 'day 1 find.plan ask must provide a mark');

    const p1 = find('plan', {
      ...(await env.read()), runId: lock1.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark: m1 }], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(p1.ok, true, p1.reason);
    // Cut RIGHT AFTER Applications.evidence lands!
    const evUpdate = p1.writes.updates.find((u) => u.tab === 'Applications' && u.header === 'evidence');
    assert.ok(evUpdate);
    await env.services.sheet.updateCells([evUpdate]);

    // Unlock run 1, advance 24h, lock new run 2!
    const u1 = find('unlock', { ...(await env.read()), runId: lock1.runId, stop: 'done for today' }, env.opts);
    assert.equal(u1.ok, true, u1.reason);
    await env.apply(u1.writes);
    env.advanceHours(24);
    const lock2 = find('lock', await env.read(), env.opts);
    await env.apply(lock2.writes);

    const ask2 = find('plan', {
      ...(await env.read()), runId: lock2.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(ask2.ok, false);
    assert.equal(ask2.code, 'STALE_MARK');
    const m2 = (ask2.ask ?? []).find((x) => x.jobId === ids.job.H)?.mark;
    assert.ok(m2, 'next-day find.plan ask must still provide a mark for standing history blocker');

    const p2 = find('plan', {
      ...(await env.read()), runId: lock2.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark: m2 }], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(p2.ok, true, p2.reason);
    await env.apply(p2.writes);
    const v2 = find('verify', { ...(await env.read()), writes: p2.writes }, env.opts);
    assert.equal(v2.ok, true, v2.reason);

    const done = await env.store();
    assert.equal(done.applications[0].state, 'queued');
    assert.deepEqual(done.applications[0].blockers, []);
    assert.equal(done.applications[0].nextAction, '');
    independentCheckReadableTexts(done, 'P2 search settled', { exact: true });
  }
});

// ---- Point 3a: Reviewer's case (G & H cut after G's Jobs row, second plan with H as candidate) ----

test('P3a: cut after G Jobs row -> second plan with H refuses with LEDGER_PENDING, heartbeat/check/report/unlock/stop work, verify finishes G & H', async (t) => {
  // 1) Claude Code connector (verify with writes:'latest')
  {
    const s = makeClaudeV2(t);
    const locked = s.runFind('lock');
    assert.equal(locked.ok, true, locked.reason);
    s.sendSave();

    const p1 = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: {
        mail: { checked: true, complete: true },
        entries: [
          { employer: 'Gamma Co', role: 'Support Engineer', postingId: 'G-1', url: 'https://gamma.example.test/jobs/1', evidence: 'mail-g', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
          { employer: 'Helios Co', role: 'Support Engineer', postingId: 'H-1', url: 'https://helios.example.test/jobs/1', evidence: 'mail-h', date: '2026-12-05', disposition: 'applied', confidence: 'confirmed' },
        ],
      },
    });
    assert.equal(p1.ok, true, p1.reason);
    // Simulate cut right after ONLY G's planned Jobs row landed (without H's Jobs row or any ApplicationHistory rows):
    s.sendSave({ cutAfterRequest: 0 });
    const storeEmpty = s.storeNow();
    assert.equal(storeEmpty.jobs.length, 0);
    const jobsTab = s.sheet.tabs.find((x) => x.title === 'Jobs');
    const searchJson = JSON.parse(readFileSync(join(s.project, '.tapjob', 'search.json'), 'utf8'));
    const gPlanned = searchJson.ledger.appends.find((a) => a.tab === 'Jobs').records[0];
    assert.equal(gPlanned.employer, 'Gamma Co');
    const [gRow] = sheetValues('Jobs', [gPlanned], { version: 2 }).slice(1);
    jobsTab.rows.push(gRow);

    // Second `plan` with H as a candidate MUST refuse with LEDGER_PENDING, NOT pick H, and NOT drop G+H's ledger!
    const p2 = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [leadFor('Helios Co', { postingId: 'H-1', url: 'https://helios.example.test/jobs/1' })],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: { entries: [], mail: { checked: true, complete: true } },
    });
    assert.equal(p2.ok, false, 'second plan must refuse while ledger owes');
    assert.equal(p2.code, 'LEDGER_PENDING');
    assert.match(p2.reason, /verify/i);
    assert.equal(p2.save, undefined, 'refused second plan must write nothing');

    // `heartbeat`, `check`, and `report` STILL work while the ledger owes!
    const hb = s.runFind('heartbeat', { runId: locked.runId });
    assert.equal(hb.ok, true, `heartbeat must still work: ${hb.reason}`);
    s.sendSave();
    const chk = s.runFind('check', { runId: locked.runId });
    assert.equal(chk.ok, true, `check must still work: ${chk.reason}`);
    const rep = s.runFind('report', { runId: locked.runId });
    assert.equal(rep.ok, true, `report must still work: ${rep.reason}`);

    // Now `verify` with `writes: 'latest'` works from the ledger (even after heartbeat & landing check)!
    let v = s.runFind('verify', { writes: 'latest' });
    let steps = 0;
    while (!v.ok && v.save && steps < 5) {
      s.sendSave();
      v = s.runFind('verify', { writes: 'latest' });
      steps += 1;
    }
    assert.equal(v.ok, true, `verify(latest) must finish G and H cleanly: ${JSON.stringify(v)}`);

    const settled = s.storeNow();
    assert.equal(settled.jobs.length, 2, 'both G and H Jobs rows landed');
    assert.equal(settled.applicationHistory.length, 2, 'both G and H ApplicationHistory rows landed');
    independentCheckReadableTexts(settled, 'P3a claude settled', { exact: true });

    // Now a second `plan` with H as a candidate works — and removes H as `already applied`!
    const pAfter = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [leadFor('Helios Co', { postingId: 'H-1', url: 'https://helios.example.test/jobs/1' })],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: { entries: [], mail: { checked: true, complete: true } },
    });
    assert.equal(pAfter.ok, true, pAfter.reason);
    assert.equal(pAfter.summary.removed.some((r) => r.employer === 'Helios Co' && /already applied/i.test(r.reason)), true, 'H must be rejected as already applied, never picked');
  }

  // 2) Plain connector: every other saving/handout step refuses with LEDGER_PENDING; heartbeat/check/report/unlock/stop still work!
  {
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('A', {
          jobId: ids.job.A, listId: ids.list, number: 1, selected: true,
          historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.Applications = [applicationRecord('A', 'queued', { applicationId: ids.app.A, jobId: ids.job.A, blockers: [], nextAction: '' })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);

    const p1 = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        mail: { checked: true, complete: true },
        entries: [
          { employer: 'Gamma Co', role: 'Support Engineer', postingId: 'G-1', url: 'https://gamma.example.test/jobs/1', evidence: 'mail-g', date: '2026-12-01', disposition: 'applied', confidence: 'confirmed' },
          { employer: 'Helios Co', role: 'Support Engineer', postingId: 'H-1', url: 'https://helios.example.test/jobs/1', evidence: 'mail-h', date: '2026-12-05', disposition: 'applied', confidence: 'confirmed' },
        ],
      },
    }, env.opts);
    assert.equal(p1.ok, true, p1.reason);
    // Cut right after ONLY G's Jobs row!
    const jobsAppend = p1.writes.appends.find((a) => a.tab === 'Jobs');
    await env.services.sheet.appendRecords('Jobs', [jobsAppend.records[0]]);

    // Second `plan` with H as candidate refuses with LEDGER_PENDING!
    const p2 = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [leadFor('Helios Co', { postingId: 'H-1', url: 'https://helios.example.test/jobs/1' })],
      history: { entries: [], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(p2.ok, false);
    assert.equal(p2.code, 'LEDGER_PENDING');
    assert.match(p2.reason, /verify/i);

    // `trim`, `batch.next`, `batch.offer`, `batch.park`, and `prepare` ALL refuse with LEDGER_PENDING!
    const tr = find('trim', { ...(await env.read()), runId: locked.runId, listId: ids.list, remove: [1] }, env.opts);
    assert.equal(tr.ok, false);
    assert.equal(tr.code, 'LEDGER_PENDING');

    const runEnv = { now: env.tick(), lockRoot: env.lockRoot, versions: [1, 2] };
    const snap = await env.read();
    for (const [label, fn, extra] of [
      ['batch.next', batch.next, { mode: 'away' }],
      ['batch.offer', batch.offer, { listId: ids.list }],
      ['batch.park', batch.park, { applicationIds: [ids.app.A], blocker: 'capability', nextAction: 'By hand' }],
    ]) {
      const r = fn({ ...snap, runId: locked.runId, ...extra }, runEnv);
      assert.equal(r.ok, false, `${label} must refuse`);
      assert.equal(r.code, 'LEDGER_PENDING', `${label} code`);
      assert.match(r.reason, /verify/i, `${label} reason`);
    }
    const prepRef = await prepareCli.step({
      project: env.project, applicationId: ids.app.A, runId: locked.runId, now: env.tick(),
      accounts: snap.accounts, file: snap.file, tabs: snap.tabs,
      channel: 'web', round: 1, posting: { url: 'https://jobs.example.test/A', title: 'Example Role' },
      form: { url: 'https://jobs.example.test/A', fields: [], captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false },
    }, { lockRoot: env.lockRoot, versions: [1, 2] });
    assert.equal(prepRef.status, 'refused');
    assert.equal(prepRef.code, 'LEDGER_PENDING');

    // `run.heartbeat`, `batch.report`, `find.check`, `find.report`, `run.stop`, and `find.unlock` STILL work!
    assert.equal(runMod.heartbeat({ ...snap, runId: locked.runId }, runEnv).ok, true);
    assert.equal(batch.report({ ...snap, runId: locked.runId }, runEnv).ok, true);
    assert.equal(find('check', { ...(await env.read()), runId: locked.runId }, env.opts).ok, true);
    assert.equal(find('report', { ...(await env.read()), runId: locked.runId }, env.opts).ok, true);
    assert.equal(runMod.stop({ ...snap, runId: locked.runId }, runEnv).ok, true);

    // Unlocking and starting a NEW run has NO ledger and works as now!
    const un = find('unlock', { ...(await env.read()), runId: locked.runId, stop: 'stopping' }, env.opts);
    assert.equal(un.ok, true, un.reason);
    await env.apply(un.writes);
    const lock2 = find('lock', await env.read(), env.opts);
    assert.equal(lock2.ok, true, lock2.reason);
    await env.apply(lock2.writes);
    const pNewRun = find('plan', {
      ...(await env.read()), runId: lock2.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { entries: [], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(pNewRun.ok, true, `new run must have no pending ledger: ${pNewRun.reason}`);
  }
});

// ---- Point 3b: Hand edit at EACH kind of cell -> verify finishes missing/unchanged first, then reports changed, leaves alone, closes ledger, then plan works ----

test('P3b: hand edit at each kind of cell -> verify hands out missing/unchanged first, then reports changed cell, leaves it alone, closes ledger, and plan works', async (t) => {
  const kinds = ['jobsCell', 'releaseCell', 'historyCoverage', 'passCoverage', 'historyRows', 'appendedJobRow'];
  for (const kind of kinds) {
    const jExist = ids.make(7101);
    const appExist = ids.make(7102);
    const warnAt = '2026-12-22T10:00:00.000Z';
    const s = makeClaudeV2(t, {
      session: `fix4-edit-${kind}`,
      change(all) {
        all.Profile = [
          ...all.Profile.filter((r) => r.key !== 'historyCoverage'),
          { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, sources: ['mail'], from: '2026-10-01', to: '2026-12-01', gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: NOW },
        ];
        all.Jobs = [jobRecord('A', {
          jobId: jExist, employer: 'Existing Co', employerKey: 'existing', title: 'Support Engineer',
          postingId: 'EX-1', url: 'https://existing.example.test/jobs/1',
          listId: ids.list, number: 1, selected: false, dismissed: false, verification: 'verified',
          reason: 'Original reason',
          historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW,
          employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.Applications = [applicationRecord('A', 'parked', {
          applicationId: appExist, jobId: jExist,
          blockers: ['history'], nextAction: 'Old warning note', updatedAt: warnAt,
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Support Engineer', url: 'https://existing.example.test/jobs/1' },
            { at: warnAt, kind: 'historyWarning', detail: 'Site says already applied' },
          ],
        })];
      },
    });

    const locked = s.runFind('lock');
    assert.equal(locked.ok, true, `${kind}: ${locked.reason}`);
    s.sendSave();

    // Seed an existing pass coverage row for `passCoverage` edit case
    if (kind === 'passCoverage') {
      const pSeed = s.runFind('plan', {
        runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
        passes: [{ source: 'careers', pass: 1, query: 'support', cursor: '', complete: false, gaps: ['partial'] }],
        mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
        history: { entries: [], mail: { checked: true, complete: true } },
      });
      assert.equal(pSeed.ok, true, pSeed.reason);
      s.sendSave();
      let vSeed = s.runFind('verify', { writes: 'latest' });
      while (!vSeed.ok && vSeed.save) { s.sendSave(); vSeed = s.runFind('verify', { writes: 'latest' }); }
      assert.equal(vSeed.ok, true, vSeed.reason);
    }

    // Obtain the mark for jExist via the Point 6 missing-mark ask flow (no historyMarks).
    const askRes = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: { resolutions: [{ jobId: jExist, outcome: 'notApplied' }] },
      passes: [],
    });
    assert.equal(askRes.ok, false);
    assert.equal(askRes.code, 'STALE_MARK');
    const mark = askRes.ask?.find((x) => x.jobId === jExist)?.mark;
    assert.ok(mark, `${kind}: mark must exist`);

    const planInput = {
      runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [
        leadFor('Fresh Co', { postingId: 'FR-1', url: 'https://fresh.example.test/jobs/1', pass: 1 }),
        ...(kind === 'jobsCell' ? [leadFor('Existing Co', { postingId: 'EX-1', url: 'https://existing.example.test/jobs/1', destination: { trusted: true, open: false }, pass: 1 })] : []),
      ],
      passes: kind === 'passCoverage' ? [{ source: 'careers', pass: 1, query: 'support', cursor: '', complete: true, gaps: [] }] : [],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: {
        answered: true,
        sources: [{ name: 'mail', read: true, from: '2026-10-01', to: '2026-12-23' }],
        mail: { checked: true, complete: true },
        entries: kind === 'historyRows'
          ? [{ employer: 'Existing Co', role: 'Support Engineer', postingId: 'EX-1', url: 'https://existing.example.test/jobs/1', evidence: 'mail-ex', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' }]
          : [],
        resolutions: kind === 'releaseCell' ? [{ jobId: jExist, outcome: 'notApplied', mark }] : [],
      },
    };
    const p1 = s.runFind('plan', planInput);
    assert.equal(p1.ok, true, `${kind}: ${p1.reason}`);
    // Simulate a LOST save (0 requests landed) + hand edit on the target kind of cell!
    s.sendSave({ cutAfterRequest: 0 });

    const jobsRows = s.sheet.tabs.find((x) => x.title === 'Jobs').rows;
    const appsRows = s.sheet.tabs.find((x) => x.title === 'Applications').rows;
    const profRows = s.sheet.tabs.find((x) => x.title === 'Profile').rows;
    let verifyUntouched;
    if (kind === 'jobsCell') {
      const col = jobsRows[0].indexOf('checkedAt');
      const editedAt = '2026-12-27T01:02:03Z';
      jobsRows[1][col] = editedAt;
      verifyUntouched = () => assert.equal(jobsRows[1][col], editedAt, 'hand-edited Jobs cell must stay untouched');
    } else if (kind === 'releaseCell') {
      const col = appsRows[0].indexOf('nextAction');
      appsRows[1][col] = 'Hand-written newer note';
      verifyUntouched = () => assert.equal(appsRows[1][col], 'Hand-written newer note', 'hand-edited nextAction must stay untouched');
    } else if (kind === 'historyCoverage') {
      const idx = profRows.findIndex((r) => r[0] === 'historyCoverage');
      const newerCov = JSON.stringify({ confirmed: true, sources: ['mail', 'manual'], from: '2024-01-01', to: '2026-12-27', gaps: ['Manual check'] });
      profRows[idx][1] = newerCov;
      verifyUntouched = () => assert.equal(profRows[idx][1], newerCov, 'hand-edited historyCoverage must stay untouched');
    } else if (kind === 'passCoverage') {
      const key = `coverage/${locked.runId}/careers/1`;
      const idx = profRows.findIndex((r) => r[0] === key);
      const editedPass = JSON.stringify({ scope: 'manual', query: 'manual', date: '2026-12-27', at: '2026-12-27T00:00:00Z', cursor: '', yield: 9, held: 0, ready: 0, gaps: [], complete: true });
      profRows[idx][1] = editedPass;
      verifyUntouched = () => assert.equal(profRows[idx][1], editedPass, 'hand-edited pass coverage must stay untouched');
    } else if (kind === 'historyRows') {
      const col = jobsRows[0].indexOf('historyRows');
      jobsRows[1][col] = `${EMPTY_LIST} deadbeef0000111122223333`;
      verifyUntouched = () => assert.equal(jobsRows[1][col], `${EMPTY_LIST} deadbeef0000111122223333`, 'hand-edited historyRows must stay untouched');
    } else if (kind === 'appendedJobRow') {
      // Someone manually inserted a different row with the exact same jobId as Fresh Co!
      // Find Fresh Co's planned jobId from search.json's ledger
      const searchJson = JSON.parse(readFileSync(join(s.project, '.tapjob', 'search.json'), 'utf8'));
      const freshRec = searchJson.ledger.appends.find((a) => a.tab === 'Jobs').records[0];
      const editedFresh = { ...freshRec, title: 'Hand-edited Different Title' };
      const [rowVals] = sheetValues('Jobs', [editedFresh], { version: 2 }).slice(1);
      jobsRows.push(rowVals);
      const titleCol = jobsRows[0].indexOf('title');
      const pushedIdx = jobsRows.length - 1;
      verifyUntouched = () => assert.equal(jobsRows[pushedIdx][titleCol], 'Hand-edited Different Title', 'hand-edited appended Job row must stay untouched');
    }

    // Run `verify(latest)` in a loop until it ends (no more `save`):
    // Every missing row and unchanged cell MUST land FIRST, then verify reports the changed cell,
    // leaves it alone, closes the ledger!
    let v = s.runFind('verify', { writes: 'latest' });
    let savesDone = 0;
    while (!v.ok && v.save && savesDone < 5) {
      s.sendSave();
      savesDone += 1;
      v = s.runFind('verify', { writes: 'latest' });
    }
    assert.equal(v.ok, false, `${kind}: verify must report the changed cell`);
    assert.equal(v.save, undefined, `${kind}: once missing/unchanged landed, verify queues no save`);
    assert.equal(v.ledgerClosed, true, `${kind}: ledger must be closed`);
    assert.match(v.reason, /left alone.*Run the step again/i, `${kind}: ${v.reason}`);
    verifyUntouched();
    if (kind !== 'appendedJobRow') {
      assert.equal(s.storeNow().jobs.some((j) => j.employer === 'Fresh Co'), true, `${kind}: missing Fresh Co row must have landed before reporting changed cell`);
    }
    if (kind === 'releaseCell') {
      const appNow = s.storeNow().applications.find((a) => a.applicationId === appExist);
      assert.deepEqual(appNow.blockers, [], 'releaseCell: unchanged blockers cell must have landed');
      assert.equal(appNow.state, 'queued', 'releaseCell: unchanged state cell must have landed');
    }

    // After verify closed the ledger, `plan` MUST work again!
    const pAfter = s.runFind('plan', {
      runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
      history: { entries: [], mail: { checked: true, complete: true } },
    });
    assert.equal(pAfter.ok, true, `${kind}: plan must work after ledger closed: ${pAfter.reason}`);
  }
});

// ---- Point 4: Release cells & historyCoverage.updatedAt in ledger with {was, want} ----

test('P4: release cells cut between blockers and state finish cleanly; historyCoverage.updatedAt cut finishes and hand edit is preserved', async (t) => {
  // Part 1: Cut between `blockers` and `state` in release cells
  {
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('H', {
          jobId: ids.job.H, historyRows: EMPTY_LIST,
          applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
        })];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Site warning', updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' },
          ],
        })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const st = await env.store();
    const mark = buildHistoryMark(st, st.jobs[0], { now: env.now() });
    const p = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark }], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(p.ok, true, p.reason);

    // Check release cells in ledger carry { was, want } in exact order: evidence, blockers, updatedAt, nextAction, state
    const appCells = p.writes.ledger.cells.filter((c) => c.tab === 'Applications');
    assert.deepEqual(appCells.map((c) => c.header), ['evidence', 'blockers', 'updatedAt', 'nextAction', 'state']);
    for (const c of appCells) {
      assert.ok('was' in c && 'want' in c, `ledger cell ${c.header} must carry was and want`);
    }

    // Cut AFTER evidence + blockers (before updatedAt, nextAction, state)!
    const partial = p.writes.updates.filter((u) => u.tab === 'Applications' && ['evidence', 'blockers'].includes(u.header));
    await env.services.sheet.updateCells(partial);

    const v1 = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
    assert.equal(v1.ok, false);
    const remainingAppHeaders = v1.writes.updates.filter((u) => u.tab === 'Applications').map((u) => u.header);
    assert.deepEqual(remainingAppHeaders, ['updatedAt', 'nextAction', 'state'], 'cut between blockers and state must finish remaining release cells in order');
    await env.apply(v1.writes);

    const v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
    assert.equal(v2.ok, true, v2.reason);
    const done = await env.store();
    assert.equal(done.applications[0].state, 'queued');
    assert.equal(done.applications[0].nextAction, '');
  }

  // Part 2: Cut between historyCoverage.value and historyCoverage.updatedAt, plus hand-edited updatedAt
  {
    const env = makePlainV2(t, {
      change(all) {
        all.Profile = [
          ...all.Profile.filter((r) => r.key !== 'historyCoverage'),
          { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, sources: ['mail'], from: '2026-10-01', to: '2026-12-01', gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: '2026-12-22T10:00:00.000Z' },
        ];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const p = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
      history: { answered: true, sources: [{ name: 'mail', read: true, from: '2026-10-01', to: '2026-12-23' }], mail: { checked: true, complete: true }, entries: [] },
    }, env.opts);
    assert.equal(p.ok, true, p.reason);
    assert.equal(p.writes.ledger.coverage.kind, 'update');
    assert.deepEqual(p.writes.ledger.coverage.cells.map((c) => c.header), ['value', 'updatedAt']);

    // Cut AFTER historyCoverage.value (BEFORE historyCoverage.updatedAt)!
    const covVal = p.writes.updates.find((u) => u.tab === 'Profile' && u.id === 'historyCoverage' && u.header === 'value');
    await env.services.sheet.updateCells([covVal]);

    // Verify finishes ONLY historyCoverage.updatedAt!
    const v1 = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
    assert.equal(v1.ok, false);
    assert.deepEqual(v1.writes.updates.map((u) => `${u.tab}.${u.id}.${u.header}`), ['Profile.historyCoverage.updatedAt']);

    // Now simulate someone hand-editing historyCoverage.updatedAt to a newer time before v1 lands:
    const newerTs = '2026-12-27T12:00:00.000Z';
    await env.services.sheet.updateCells([{ ...v1.writes.updates[0], value: newerTs }]);
    const v2 = find('verify', { ...(await env.read()), writes: v1.writes }, env.opts);
    assert.equal(v2.ok, false);
    assert.equal(v2.writes, undefined);
    assert.equal(v2.ledgerClosed, true);
    assert.match(v2.reason, /historyCoverage, updatedAt/);
    const snap = await readSnapshot(env.services, ['Profile']);
    const covRow = snap.tabs.Profile.pages[0].values.find((r) => r[0] === 'historyCoverage');
    assert.equal(covRow[4], newerTs, 'newer historyCoverage.updatedAt must not be overwritten');
  }
});

// ---- Point 5: Ledger is fixed when plan is made; verify never finds new releases; coverage is last write ----

test('P5: verify never finds new releases when historyCoverage is confirmed; coverage is last write; next step lifts it', async (t) => {
  const env = makePlainV2(t, {
    change(all) {
      all.Profile = [
        ...all.Profile.filter((r) => r.key !== 'historyCoverage'),
        { key: 'historyCoverage', value: JSON.stringify({ confirmed: false, sources: ['mail'], from: '2026-01-01', to: '2026-12-01', gaps: ['Sent mail and receipts not fully checked'] }), scope: '', source: 'tapjob', updatedAt: NOW },
      ];
      all.Jobs = [jobRecord('H', {
        jobId: ids.job.H, listId: ids.list, number: 1, selected: true, history: [],
        historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H, attemptId: null,
        blockers: ['historyCoverage'], nextAction: 'Confirm earlier applications', updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' }],
      })];
    },
  });
  const locked = find('lock', await env.read(), env.opts);
  await env.apply(locked.writes);

  const p = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'mustHaves', sources: [], candidates: [],
    history: {
      answered: true, sources: [{ name: 'mail', read: true, from: '2026-01-01', to: '2026-12-23' }],
      mail: { checked: true, complete: true }, entries: [],
    },
  }, env.opts);
  assert.equal(p.ok, true, p.reason);
  // historyCoverage is the VERY LAST update, and Applications is NOT released by plan or verify!
  assert.equal(p.writes.updates.some((u) => u.tab === 'Applications'), false, 'plan must not release historyCoverage-parked row');
  assert.equal(p.writes.updates.at(-1).id, 'historyCoverage', 'historyCoverage must be the last write');

  await env.apply(p.writes);
  const v = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.writes.updates.length, 0, 'verify must not find any new releases');

  const afterVerify = await env.store();
  assert.equal(afterVerify.profile.historyCoverage.confirmed, true);
  assert.equal(afterVerify.applications[0].state, 'parked', 'row stays parked after verify; lifted by next step');
  assert.deepEqual(afterVerify.applications[0].blockers, ['historyCoverage']);

  // The next step (`batch.next`) lifts `historyCoverage` and hands out the job!
  const snap = await env.read();
  const nextRes = batch.next({ ...snap, runId: locked.runId, mode: 'away' }, { now: env.tick(), lockRoot: env.lockRoot, versions: [1, 2] });
  assert.equal(nextRes.ok, true, nextRes.reason);
  assert.equal(nextRes.job?.applicationId, ids.app.H, `batch.next lifts historyCoverage and hands out the job: ${JSON.stringify(nextRes)}`);
});

// ---- Point 6: Plain connector verify refuses writes without ledger on v2 ----

test('P6: plain connector verify on v2 refuses writes missing ledger (writes.ledger), while unlock release still works', async (t) => {
  const env = makePlainV2(t);
  const locked = find('lock', await env.read(), env.opts);
  await env.apply(locked.writes);

  const p = find('plan', {
    ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor('Alpha Co', { postingId: 'A-1', url: 'https://alpha.example.test/1' })],
    history: { entries: [], mail: { checked: true, complete: true } },
  }, env.opts);
  assert.equal(p.ok, true, p.reason);

  // Strip `ledger` from writes -> MUST be refused by lostPart with writes.ledger!
  const { ledger: _dropped, ...withoutLedger } = p.writes;
  const refused = find('verify', { ...(await env.read()), writes: withoutLedger }, env.opts);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.missing, ['writes.ledger']);
  assert.match(refused.reason, /writes\.ledger/);

  // Malformed ledger (missing cells array) -> ALSO refused with writes.ledger!
  const badLedger = find('verify', { ...(await env.read()), writes: { ...withoutLedger, ledger: { runId: locked.runId } } }, env.opts);
  assert.equal(badLedger.ok, false);
  assert.deepEqual(badLedger.missing, ['writes.ledger']);

  // Whole writes with ledger works, and unlock release without ledger still works!
  await env.apply(p.writes);
  assert.equal(find('verify', { ...(await env.read()), writes: p.writes }, env.opts).ok, true);
  const un = find('unlock', { ...(await env.read()), runId: locked.runId, stop: 'done' }, env.opts);
  assert.equal(un.writes.ledger, undefined, 'unlock release has no ledger');
  await env.apply(un.writes);
  assert.equal(find('verify', { ...(await env.read()), writes: un.writes }, env.opts).ok, true);
});

// ---- Point 7: Tests that see the rule of the ledger (each of the 3 planted faults fails) ----

test('P7: ledger rules catch (a) cell sent whatever its value, (b) appended rows not compared, (c) historyRows list not compared', async (t) => {
  // (a) Cell sent whatever its value: hand-edited Jobs cell MUST NOT be overwritten in verify
  {
    const jId = ids.make(7701);
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('A', {
          jobId: jId, employer: 'CellCheck Co', employerKey: 'cellcheck', title: 'Support Engineer',
          postingId: 'CC-1', url: 'https://cellcheck.example.test/1',
          listId: ids.list, number: 1, selected: false, verification: 'verified', history: [],
          historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const p = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'],
      candidates: [leadFor('CellCheck Co', { postingId: 'CC-1', url: 'https://cellcheck.example.test/1', destination: { trusted: true, open: false } })],
      history: { entries: [], mail: { checked: true, complete: true } },
    }, env.opts);
    assert.equal(p.ok, true, p.reason);
    // Apply everything EXCEPT Jobs.checkedAt; hand-edit Jobs.checkedAt to a newer timestamp!
    const snap = await readSnapshot(env.services, ['Jobs']);
    const chkCol = snap.tabs.Jobs.pages[0].values[0].indexOf('checkedAt');
    await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: chkCol, value: '2026-12-27T01:02:03Z' }]);
    const nonJobUpdates = p.writes.updates.filter((u) => u.tab !== 'Jobs');
    await env.services.sheet.updateCells(nonJobUpdates);

    const v = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
    assert.equal(v.ok, false, '(a) must fail when cell changed from was');
    assert.equal(v.writes, undefined, '(a) must NOT re-emit a cell whose value changed from was');
    assert.equal(v.ledgerClosed, true);
    assert.match(v.reason, /checkedAt/);
  }

  // (b) Rows not compared: an appended ApplicationHistory row with same eventId but altered outcome MUST be caught
  {
    const env = makePlainV2(t);
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const p = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        mail: { checked: true, complete: true },
        entries: [{ employer: 'RowCheck Co', role: 'Support Engineer', postingId: 'RC-1', url: 'https://rowcheck.example.test/1', evidence: 'mail-1', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' }],
      },
    }, env.opts);
    assert.equal(p.ok, true, p.reason);
    // Land Jobs + coverage, then land an ApplicationHistory row with the SAME eventId but altered `outcome: 'rejected'`!
    for (const a of p.writes.appends) {
      if (a.tab === APPLICATION_HISTORY_TAB) {
        await env.services.sheet.appendRecords(a.tab, a.records.map((r) => ({ ...r, outcome: 'rejected' })));
      } else {
        await env.services.sheet.appendRecords(a.tab, a.records);
      }
    }
    await env.services.sheet.updateCells(p.writes.updates);

    let v = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
    while (!v.ok && v.writes) {
      await env.apply(v.writes);
      v = find('verify', { ...(await env.read()), writes: v.writes }, env.opts);
    }
    assert.equal(v.ok, false, '(b) must compare appended row contents, not just IDs');
    assert.equal(v.writes, undefined, '(b) must not silently accept a conflicting row');
    assert.equal(v.ledgerClosed, true);
    assert.match(v.reason, /ApplicationHistory/);
  }

  // (c) List (`historyRows`) not compared: existing job whose historyRows was edited MUST be caught
  {
    const jId = ids.make(7703);
    const env = makePlainV2(t, {
      change(all) {
        all.Jobs = [jobRecord('A', {
          jobId: jId, employer: 'ListCheck Co', employerKey: 'listcheck', title: 'Support Engineer',
          postingId: 'LC-1', url: 'https://listcheck.example.test/1',
          historyRows: EMPTY_LIST, applicationStatus: APPLICATION_STATUS.NONE, employerHistory: NO_EMPLOYER_HISTORY,
        })];
      },
    });
    const locked = find('lock', await env.read(), env.opts);
    await env.apply(locked.writes);
    const p = find('plan', {
      ...(await env.read()), runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
      history: {
        mail: { checked: true, complete: true },
        entries: [{ employer: 'ListCheck Co', role: 'Support Engineer', postingId: 'LC-1', url: 'https://listcheck.example.test/1', evidence: 'mail-lc', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' }],
      },
    }, env.opts);
    assert.equal(p.ok, true, p.reason);
    // Land the ApplicationHistory row, then edit Jobs.historyRows to a bogus token list!
    for (const a of p.writes.appends) await env.services.sheet.appendRecords(a.tab, a.records);
    const snap = await readSnapshot(env.services, ['Jobs']);
    const listCol = snap.tabs.Jobs.pages[0].values[0].indexOf('historyRows');
    await env.services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: listCol, value: `${EMPTY_LIST} ffffffffffffffffffffffff` }]);
    await env.services.sheet.updateCells(p.writes.updates);

    let v = find('verify', { ...(await env.read()), writes: p.writes }, env.opts);
    while (!v.ok && v.writes) {
      await env.apply(v.writes);
      v = find('verify', { ...(await env.read()), writes: v.writes }, env.opts);
    }
    assert.equal(v.ok, false, '(c) must compare Jobs.historyRows against planned target/before');
    assert.equal(v.writes, undefined, '(c) must not silently accept or overwrite a changed historyRows list');
    assert.equal(v.ledgerClosed, true);
    assert.match(v.reason, /history/);
  }
});

// ---- Point 8: Marks in doubled scenario files come only from step outputs (historyMarks removed in fix5) ----

test('P8: doubled scenario helpers do not call barred/jobState for marks, and historyMarks is absent', async (t) => {
  const batchTestSrc = readFileSync(new URL('./apply-batch.test.mjs', import.meta.url), 'utf8');
  const findTestSrc = readFileSync(new URL('./find.test.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(batchTestSrc, /\bbarred\b/, 'apply-batch.test.mjs must not call barred');
  assert.doesNotMatch(findTestSrc, /\bbarred\b/, 'find.test.mjs must not call barred');
  const batchHelper = batchTestSrc.slice(batchTestSrc.indexOf('async function inWorld'), batchTestSrc.indexOf('const offer ='));
  assert.doesNotMatch(batchHelper, /\bstateOf\b|\bjobState\b/, 'apply-batch helper must not call jobState for marks');

  // Neither v1 nor v2 exposes `historyMarks` on batch.report, find.check, or find.report.
  const v1World = createWorld({ steps: batch });
  try {
    await startRun(v1World, ids.run);
    const repV1 = await v1World.step('report', {});
    assert.equal(repV1.historyMarks, undefined, 'v1 batch.report must not emit historyMarks');
  } finally {
    v1World.cleanup();
  }

  const env = makePlainV2(t, {
    change(all) {
      all.Jobs = [jobRecord('H', {
        jobId: ids.job.H, historyRows: EMPTY_LIST,
        applicationStatus: APPLICATION_STATUS.NEEDS_REVIEW, employerHistory: NO_EMPLOYER_HISTORY,
      })];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: 'Site warning', updatedAt: NOW,
        evidence: [{ at: NOW, kind: 'historyWarning', detail: 'Site warning' }],
      })];
    },
  });
  const chkV2 = find('check', await env.read(), env.opts);
  assert.equal(chkV2.historyMarks, undefined, 'v2 find.check must not emit historyMarks');
  const repV2 = find('report', await env.read(), env.opts);
  assert.equal(repV2.historyMarks, undefined, 'v2 find.report must not emit historyMarks');
});

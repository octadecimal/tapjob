// Per-Sheet locks and setup's `creating/` record live beside the data project
// folder, never under the user's home folder, and fail closed without a root.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as localLock from '../skills/shared/lib/local-lock.mjs';
import { ids, records, sheetValues, NOW } from '../skills/shared/fixtures/records.mjs';
import { createClaudeConnector, searched } from '../skills/shared/practice/connector.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { askFile, FILE_READS, fillWrite, keepFile, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { CAPABILITIES } from '../skills/tapjob-setup/scripts/setup.mjs';
import { changeSearch, startSearch } from '../skills/tapjob-find/scripts/kept.mjs';

const skill = (path) => fileURLToPath(new URL(`../skills/${path}`, import.meta.url));
const ACCOUNT = 'person@example.test';
const OWNER = { deviceId: ids.device, runId: ids.run };
const OTHER = { deviceId: ids.device, runId: ids.otherRun };

function fakeHome(t, base) {
  const home = join(base, 'fake-home');
  mkdirSync(home, { recursive: true });
  return home;
}

function makeProject(base, name, { resumeFile, binding = true, install = false } = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, '.tapjob'), { recursive: true });
  if (binding) {
    writeFileSync(join(dir, '.tapjob', 'binding.json'), JSON.stringify({
      bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device,
      writerEpoch: 1, active: true, mailbox: ACCOUNT, resumeFile, installedRevision: 'a'.repeat(40),
    }));
  }
  if (install) {
    writeFileSync(join(dir, '.tapjob', 'install.json'), JSON.stringify({
      revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true, 'tapjob-find': true, 'tapjob-status': true },
    }));
  }
  return dir;
}

test('localLockRoot resolves beside the project, agrees across spellings and junctions, and rejects invalid paths', (t) => {
  assert.equal('LOCK_ROOT' in localLock, false, 'LOCK_ROOT must be removed');
  assert.equal(typeof localLock.localLockRoot, 'function', 'localLockRoot must be exported');

  const base = mkdtempSync(join(tmpdir(), 'tapjob-lockroot-'));
  const other = mkdtempSync(join(tmpdir(), 'tapjob-locklink-'));
  t.after(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  });

  const project = join(base, 'TapjobProfile');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true } }));
  const expected = join(realpathSync.native(base), '.tapjob', 'locks');

  assert.equal(localLock.localLockRoot(project), expected);
  assert.equal(localLock.localLockRoot(`${project}${sep}`), expected);
  assert.equal(localLock.localLockRoot(`${project}/`), expected);
  if (process.platform === 'win32') {
    assert.equal(localLock.localLockRoot(project.toLowerCase()), expected);
    assert.equal(localLock.localLockRoot(project.toUpperCase()), expected);
  }

  // Fresh install, setup in progress, after start-over (install.json only), and bound all pass.
  for (const files of [['install.json'], ['install.json', 'setup.json'], ['binding.json'], ['setup.json']]) {
    const p = join(base, `state-${files.join('-')}`);
    mkdirSync(join(p, '.tapjob'), { recursive: true });
    for (const f of files) writeFileSync(join(p, '.tapjob', f), '{}');
    assert.equal(localLock.localLockRoot(p), expected, `should accept ${files.join(', ')}`);
  }

  const link = join(other, 'linked-profile');
  symlinkSync(project, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(localLock.localLockRoot(link), expected);

  const file = join(base, 'not-a-folder.txt');
  writeFileSync(file, 'x');
  const plainDir = join(base, 'not-a-project');
  mkdirSync(plainDir);
  const emptyDotTapjob = join(base, 'empty-dot-tapjob');
  mkdirSync(join(emptyDotTapjob, '.tapjob'), { recursive: true });
  // A parent folder whose `.tapjob` only holds runtime `locks/` or `creating/` is NOT a data project.
  const runtimeOnly = join(base, 'parent-with-runtime');
  mkdirSync(join(runtimeOnly, '.tapjob', 'locks'), { recursive: true });
  mkdirSync(join(runtimeOnly, '.tapjob', 'creating'), { recursive: true });
  const linkedState = join(base, 'linked-state');
  mkdirSync(linkedState);
  symlinkSync(join(project, '.tapjob'), join(linkedState, '.tapjob'), process.platform === 'win32' ? 'junction' : 'dir');
  const inGit = join(base, 'repo', 'project');
  mkdirSync(join(base, 'repo', '.git'), { recursive: true });
  mkdirSync(join(inGit, '.tapjob'), { recursive: true });
  writeFileSync(join(inGit, '.tapjob', 'install.json'), '{}');
  for (const bad of [undefined, null, '', '   ', 42, join(base, 'missing'), file, plainDir, emptyDotTapjob, runtimeOnly, linkedState, inGit]) {
    assert.throws(() => localLock.localLockRoot(bad), /./, `should reject ${JSON.stringify(bad)}`);
  }
});

test('every local lock function throws when root is omitted or invalid', () => {
  const {
    acquireLocalLock, localLockHolder, localLockState, keepWithLock, keptWithLock,
    holdsLocalLock, noteChecked, lastChecked, forgetChecked, takeOverLocalLock,
    renewLocalLock, standingLock, releaseLocalLock, noteClearing,
  } = localLock;
  const active = { lock: { device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW }, writerEpoch: 1 };
  const empty = { lock: undefined, writerEpoch: 1 };

  for (const opts of [undefined, {}, { root: undefined }, { root: '' }, { root: 'relative/locks' }]) {
    const label = JSON.stringify(opts);
    assert.throws(() => acquireLocalLock(ids.sheet, OWNER, opts), /root/i, `acquireLocalLock ${label}`);
    assert.throws(() => localLockHolder(ids.sheet, opts), /root/i, `localLockHolder ${label}`);
    assert.throws(() => localLockState(ids.sheet, opts), /root/i, `localLockState ${label}`);
    assert.throws(() => keepWithLock(ids.sheet, 'a.json', {}, opts), /root/i, `keepWithLock ${label}`);
    assert.throws(() => keptWithLock(ids.sheet, 'a.json', opts), /root/i, `keptWithLock ${label}`);
    assert.throws(() => holdsLocalLock(ids.run, opts), /root/i, `holdsLocalLock ${label}`);
    assert.throws(() => noteChecked(ids.sheet, OWNER, {}, opts), /root/i, `noteChecked ${label}`);
    assert.throws(() => lastChecked(ids.sheet, OWNER, opts), /root/i, `lastChecked ${label}`);
    assert.throws(() => forgetChecked(ids.sheet, OWNER, opts), /root/i, `forgetChecked ${label}`);
    assert.throws(() => takeOverLocalLock(ids.sheet, OWNER, OTHER, opts), /root/i, `takeOverLocalLock ${label}`);
    assert.throws(() => renewLocalLock(ids.sheet, OWNER, opts), /root/i, `renewLocalLock ${label}`);
    assert.throws(() => standingLock(active, ids.sheet, opts), /root/i, `standingLock active ${label}`);
    assert.throws(() => standingLock(empty, ids.sheet, opts), /root/i, `standingLock empty ${label}`);
    assert.throws(() => releaseLocalLock(ids.sheet, OWNER, opts), /root/i, `releaseLocalLock ${label}`);
    assert.throws(() => noteClearing(ids.sheet, OWNER, opts), /root/i, `noteClearing ${label}`);
  }
});

test('spawned scripts keep locks beside the project, share across siblings and write nothing in home', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-sibling-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const projectA = makeProject(base, 'data-a', { resumeFile: resume });
  const projectB = makeProject(base, 'data-b', { resumeFile: resume });

  const all = records();
  all.Profile.find((p) => p.key === 'search').value = JSON.stringify({
    titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [],
    payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
  });
  Object.assign(all.Applications.find((a) => a.applicationId === ids.app.H), { state: 'queued', answerIds: [] });
  const services = createPracticeServices(all);
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  const runScript = async (file, input, { args = [], cwd = projectA, save = true, snapshot } = {}) => {
    const { tabs } = snapshot ?? (await readSnapshot(services));
    const full = { accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(), tabs, ...input };
    const res = spawnSync(process.execPath, [skill(file), ...args], { input: JSON.stringify(full), encoding: 'utf8', env, cwd });
    assert.ok(res.stdout, `${file}: ${res.stderr}`);
    const out = file.endsWith('status.mjs') ? { text: res.stdout } : JSON.parse(res.stdout);
    if (save && out.updates) await services.sheet.updateCells(out.updates);
    if (save && out.appends) {
      for (const { tab, values } of out.appends) {
        if (values) await services.sheet.appendRecords(tab, [{ key: values[0], value: values[1], scope: values[2], source: values[3], updatedAt: values[4] }]);
      }
    }
    return { status: res.status, stderr: res.stderr, ...out };
  };

  // Capture ONE pre-start Sheet snapshot (no lock in Sheet) to prove local lock alone stops the second start.
  const preStart = await readSnapshot(services);

  // Start a run in projectA without publishing the lock to the Sheet yet.
  const started = await runScript('tapjob-track/scripts/track.mjs', { root: projectA }, { args: ['start'], save: false, snapshot: preStart });
  assert.equal(started.status, 0, started.reason ?? started.stderr);
  const expectedLockRoot = join(realpathSync.native(base), '.tapjob', 'locks');
  assert.equal(localLock.localLockHolder(ids.sheet, { root: expectedLockRoot })?.runId, started.runId);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');

  // Sibling folder projectB with the SAME pre-start snapshot sees the local lock and refuses a second simultaneous start.
  const second = await runScript('tapjob-apply/submit/scripts/submit.mjs', { root: projectB, step: 'start' }, { cwd: projectB, save: false, snapshot: preStart });
  assert.equal(second.status, 2);
  assert.equal(second.ok, false);
  assert.match(second.reason, /Another run holds the lock/);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');

  // Sibling find.mjs lock with the SAME pre-start snapshot is also refused while projectA holds the local lock.
  const binding = JSON.parse(readFileSync(join(projectB, '.tapjob', 'binding.json'), 'utf8'));
  const findRefused = await runScript('tapjob-find/scripts/find.mjs', { root: projectB, binding, now: new Date().toISOString() }, { args: ['lock'], cwd: projectB, save: false, snapshot: preStart });
  assert.equal(findRefused.status, 2);
  assert.match(findRefused.reason, /lock/i);

  // Now publish projectA's Sheet lock so prepare/cli.mjs and unread release can run against the Sheet.
  if (started.updates) await services.sheet.updateCells(started.updates);
  if (started.appends) {
    for (const { tab, values } of started.appends) {
      if (values) await services.sheet.appendRecords(tab, [{ key: values[0], value: values[1], scope: values[2], source: values[3], updatedAt: values[4] }]);
    }
  }

  // prepare/cli.mjs on projectA sees the active run's lock beside projectA.
  const prepared = await runScript('tapjob-apply/prepare/cli.mjs', {
    project: projectA, applicationId: ids.app.H, runId: started.runId, round: 1, jurisdiction: 'US', channel: 'web',
    posting: { url: 'https://jobs.example.test/H', title: 'Example Role' },
    facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
    form: { url: 'https://jobs.example.test/H', captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: [{ key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', about: 'applicant', required: true, visible: true, value: '' }] },
  });
  assert.equal(prepared.status, 'fill', prepared.reasons?.join(' '));
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');

  // End the run unread: status.mjs in sibling projectB sees the over.json beside projectB and shows no active lock.
  const unread = await runScript('tapjob-track/scripts/track.mjs', { root: projectA, runId: started.runId, step: 'stopped', unread: true });
  assert.equal(unread.status, 0, unread.reason);
  const statusOut = await runScript('tapjob-status/scripts/status.mjs', { root: projectB, binding, now: new Date().toISOString() }, { cwd: projectB });
  assert.equal(statusOut.status, 0, statusOut.stderr);
  assert.doesNotMatch(statusOut.text, /Run in progress|Run lock/);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('Claude Code hook and scripts agree on one lock holder across spelling and junction, with nothing in home', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-hook-'));
  const linkBase = mkdtempSync(join(tmpdir(), 'tapjob-hooklink-'));
  t.after(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(linkBase, { recursive: true, force: true });
  });
  const home = fakeHome(t, base);
  const project = join(base, 'DataProject');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const connector = createClaudeConnector({ address: ACCOUNT });
  const sheet = JSON.parse(connector.call('create_file', { title: 'Tapjob - Sam Example (0123abcd)', contentMimeType: 'application/vnd.google-apps.spreadsheet' }));
  // Seed Profile + required tabs in connector's sheet.
  const all = records();
  const sheetFile = connector.files[0];
  sheetFile.tabs = Object.entries(all).map(([title, list], idx) => {
    const rows = sheetValues(title, list);
    return { title, sheetId: idx + 1, rowCount: rows.length, rows };
  });
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ACCOUNT, resumeFile: resume, installedRevision: 'a'.repeat(40),
  }));

  const link = join(linkBase, 'linked');
  symlinkSync(project, link, process.platform === 'win32' ? 'junction' : 'dir');
  const session = 'session-agree-1';
  const claudeEnv = { ...process.env, USERPROFILE: home, HOME: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session };
  let calls = 0;

  const hook = (event, projectDir = link) => {
    const res = spawnSync(process.execPath, [skill('shared/keep-read.mjs')], {
      input: JSON.stringify(event), encoding: 'utf8',
      env: { ...claudeEnv, CLAUDE_PROJECT_DIR: projectDir },
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout ? JSON.parse(res.stdout).hookSpecificOutput : null;
  };
  const readViaHook = (projectDir) => {
    const id = `toolu_${calls += 1}`;
    const request = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    hook({ session_id: session, cwd: projectDir, hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_input: { spreadsheetId: sheet.id }, tool_use_id: id }, projectDir);
    const answer = connector.call('get_spreadsheet', request);
    const out = hook({ session_id: session, cwd: projectDir, hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: request, tool_response: answer, tool_use_id: id }, projectDir);
    assert.match(out?.updatedMCPToolOutput ?? '', /^Kept for the Tapjob script/);
  };
  const driveViaHook = (projectDir) => {
    for (const tool of FILE_READS) {
      const id = `toolu_${calls += 1}`;
      const tool_input = { fileId: sheet.id, includeRichMetadata: true };
      hook({ session_id: session, cwd: projectDir, hook_event_name: 'PreToolUse', tool_name: tool, tool_input, tool_use_id: id }, projectDir);
      const answer = connector.call(tool.replace(/^.*__/, ''), tool_input);
      hook({ session_id: session, cwd: projectDir, hook_event_name: 'PostToolUse', tool_name: tool, tool_input, tool_response: answer, tool_use_id: id }, projectDir);
    }
  };
  const saveViaHook = (projectDir) => {
    const id = `toolu_${calls += 1}`;
    const event = { session_id: session, cwd: projectDir, hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] }, tool_use_id: id };
    const filled = hook(event, projectDir);
    assert.ok(filled?.updatedInput, filled?.permissionDecisionReason);
    const made = connector.call('update_spreadsheet', filled.updatedInput);
    hook({ ...event, hook_event_name: 'PostToolUse', tool_response: made }, projectDir);
  };
  const runTrack = (input) => {
    const res = spawnSync(process.execPath, [skill('tapjob-track/scripts/track.mjs')], {
      input: JSON.stringify(input), encoding: 'utf8', env: claudeEnv, cwd: project,
    });
    assert.ok(res.stdout, res.stderr);
    return { status: res.status, ...JSON.parse(res.stdout) };
  };

  // Start run with hook using the junction path and script using the canonical path.
  driveViaHook(link);
  readViaHook(link);
  const started = runTrack({ step: 'start', root: project, file: 'latest', read: 'latest' });
  assert.equal(started.ok, true, started.reason);
  saveViaHook(link);

  // Now the lock is held. Hook reads via the junction/different-case spelling and must see the same holder!
  const altDir = process.platform === 'win32' ? `${project.toLowerCase()}/` : `${link}/`;
  readViaHook(altDir);
  const keptFiles = readdirSync(join(project, '.tapjob', 'reads')).filter((f) => f.endsWith('.json'));
  assert.equal(keptFiles.length, 1);
  const kept = JSON.parse(readFileSync(join(project, '.tapjob', 'reads', keptFiles[0]), 'utf8'));
  assert.equal(kept.run, started.runId, 'hook must see the run holding the lock beside the project');

  // Heartbeat via script accepts the hook's read and hook fills the write!
  const beat = runTrack({ step: 'heartbeat', root: project, runId: started.runId, read: 'latest' });
  assert.equal(beat.ok, true, beat.reason);
  assert.ok(beat.save);
  saveViaHook(altDir);

  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('setup creating record sits beside locks and blocks a sibling folder, with nothing in home', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-creating-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const projectA = makeProject(base, 'setup-a', { binding: false, install: true });
  const projectB = makeProject(base, 'setup-b', { binding: false, install: true });
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  const callSetup = (project, extra = {}) => {
    const input = {
      project, capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
      ...extra,
    };
    const res = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], { input: JSON.stringify(input), encoding: 'utf8', env });
    assert.ok(res.stdout, res.stderr);
    return { status: res.status, ...JSON.parse(res.stdout) };
  };

  // Drive projectA to createSheet.
  const first = callSetup(projectA);
  assert.equal(first.step, 'need');
  assert.equal(first.need, 'found');
  const emptySearch = searched([], first.queries);
  const second = callSetup(projectA, { runId: first.runId, found: emptySearch });
  assert.equal(second.step, 'need', JSON.stringify(second));
  const create = callSetup(projectA, { runId: second.runId, found: searched([], second.queries) });
  assert.equal(create.step, 'do', JSON.stringify(create));
  assert.equal(create.ops[0].op, 'createSheet');

  // Verify creating/ sits beside locks/ under <base>/.tapjob/creating, and nothing in fake home.
  const creatingDir = join(realpathSync.native(base), '.tapjob', 'creating');
  assert.equal(existsSync(creatingDir), true, 'creating folder sits beside locks');
  assert.equal(readdirSync(creatingDir).length, 1);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');

  // Sibling projectB tries to set up the same mailbox while Drive still shows no Sheet: blocked!
  const b1 = callSetup(projectB);
  assert.equal(b1.step, 'need');
  const b2 = callSetup(projectB, { runId: b1.runId, found: searched([], b1.queries) });
  assert.equal(b2.step, 'blocked');
  assert.match(b2.screen ?? b2.reason ?? '', /Another Tapjob folder on this machine asked Drive for your Sheet/);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('missing or invalid project folders give clean refusals at entry points, never crashes', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-badproj-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const missing = join(base, 'does-not-exist');
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  const track = spawnSync(process.execPath, [skill('tapjob-track/scripts/track.mjs')], { input: JSON.stringify({ step: 'start', root: missing }), encoding: 'utf8', env });
  assert.deepEqual([track.status, track.stderr], [2, '']);
  assert.equal(JSON.parse(track.stdout).ok, false);

  const setup = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], { input: JSON.stringify({ project: missing }), encoding: 'utf8', env });
  assert.deepEqual([setup.status, setup.stderr], [2, '']);
  assert.equal(JSON.parse(setup.stdout).step, 'blocked');

  const prepare = spawnSync(process.execPath, [skill('tapjob-apply/prepare/cli.mjs')], { input: JSON.stringify({ project: missing }), encoding: 'utf8', env });
  assert.deepEqual([prepare.status, prepare.stderr], [2, '']);
  assert.equal(JSON.parse(prepare.stdout).status, 'refused');

  const hook = spawnSync(process.execPath, [skill('shared/keep-read.mjs')], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: { spreadsheetId: 's' }, cwd: missing }),
    encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: missing },
  });
  assert.deepEqual([hook.status, hook.stderr], [0, '']);

  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('find and status run from a junctioned skill folder require root and never dirty the clone', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-junction-cwd-'));
  const cloneBase = mkdtempSync(join(tmpdir(), 'tapjob-fake-clone-'));
  t.after(() => {
    rmSync(base, { recursive: true, force: true });
    rmSync(cloneBase, { recursive: true, force: true });
  });
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { resumeFile: resume, install: true });

  // Fake clone with .git and copied skills, linked into project/.agents/skills via junctions.
  const fakeClone = join(cloneBase, 'tapjob-code');
  mkdirSync(join(fakeClone, '.git'), { recursive: true });
  for (const name of ['shared', 'tapjob-find', 'tapjob-status', 'tapjob-apply']) {
    cpSync(skill(name), join(fakeClone, 'skills', name), { recursive: true });
  }
  const installed = join(project, '.agents', 'skills');
  mkdirSync(installed, { recursive: true });
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
  for (const name of ['shared', 'tapjob-find', 'tapjob-status', 'tapjob-apply']) {
    symlinkSync(join(fakeClone, 'skills', name), join(installed, name), linkKind);
  }
  const findDir = join(installed, 'tapjob-find');
  const statusDir = join(installed, 'tapjob-status');
  const findScript = join(findDir, 'scripts', 'find.mjs');
  const statusScript = join(statusDir, 'scripts', 'status.mjs');
  const submitScript = join(installed, 'tapjob-apply', 'submit', 'scripts', 'submit.mjs');

  // localLockRoot rejects the junctioned skill folder and the clone.
  for (const bad of [findDir, statusDir, fakeClone, join(fakeClone, 'skills')]) {
    assert.throws(() => localLock.localLockRoot(bad), /./, `localLockRoot must reject ${bad}`);
  }

  const all = records();
  all.Profile.find((p) => p.key === 'search').value = JSON.stringify({
    titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [],
    payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
  });
  const services = createPracticeServices(all);
  const binding = JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8'));
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  const noDotTapjobInClone = () => {
    const found = readdirSync(cloneBase, { recursive: true }).filter((p) => p.split(/[\\/]/).includes('.tapjob'));
    assert.deepEqual(found, [], `no .tapjob may appear under fake clone: ${found.join(', ')}`);
    assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
  };
  const snapshotInput = async (extra = {}) => ({
    binding, now: new Date().toISOString(), accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), ...(await readSnapshot(services)), ...extra,
  });

  // (b) Without `root`, running from the junctioned skill folder returns a clean correction naming `root`.
  for (const step of ['check', 'lock']) {
    const res = spawnSync(process.execPath, [findScript, step], {
      cwd: findDir, input: JSON.stringify(await snapshotInput()), encoding: 'utf8', env,
    });
    assert.deepEqual([res.status, res.stderr], [2, ''], `find ${step} without root`);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, false);
    assert.deepEqual(out.missing, ['root'], `find ${step} must ask for root: ${res.stdout}`);
    assert.equal(out.screen, undefined, `find ${step} without root must not show a screen`);
  }

  const statusNoRoot = spawnSync(process.execPath, [statusScript], {
    cwd: statusDir, input: JSON.stringify(await snapshotInput()), encoding: 'utf8', env,
  });
  assert.deepEqual([statusNoRoot.status, statusNoRoot.stderr], [2, ''], 'status without root');
  const statusNoRootJson = JSON.parse(statusNoRoot.stdout);
  assert.deepEqual([statusNoRootJson.ok, statusNoRootJson.missing], [false, ['root']], statusNoRoot.stdout);
  assert.doesNotMatch(statusNoRoot.stdout, /not set up/i);

  // In Claude Code without `root` from the junctioned skill folder: still asks for `root`, never "not set up".
  const statusClaudeNoRoot = spawnSync(process.execPath, [statusScript], {
    cwd: statusDir, input: JSON.stringify({ view: 'summary' }), encoding: 'utf8',
    env: { ...env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-no-root' },
  });
  assert.deepEqual([statusClaudeNoRoot.status, statusClaudeNoRoot.stderr], [2, '']);
  const statusClaudeJson = JSON.parse(statusClaudeNoRoot.stdout);
  assert.deepEqual([statusClaudeJson.ok, statusClaudeJson.missing], [false, ['root']], statusClaudeNoRoot.stdout);
  assert.doesNotMatch(statusClaudeNoRoot.stdout, /not set up/i);

  // First-time status (not set up yet, {"tabs":{}} without binding or root) keeps showing the first-time screen.
  const firstTime = spawnSync(process.execPath, [statusScript], {
    cwd: statusDir, input: JSON.stringify({ tabs: {} }), encoding: 'utf8', env,
  });
  assert.deepEqual([firstTime.status, firstTime.stderr], [2, '']);
  assert.match(firstTime.stdout, /not set up on this machine/);

  noDotTapjobInClone();

  // (a) With `root`, find.mjs lock sits beside the data project and blocks apply/submit start
  // even on the SAME pre-start Sheet snapshot (no lock in Sheet yet).
  const preStart = await snapshotInput();
  const checked = spawnSync(process.execPath, [findScript, 'check'], {
    cwd: findDir, input: JSON.stringify({ ...preStart, root: project }), encoding: 'utf8', env,
  });
  assert.deepEqual([checked.status, checked.stderr], [0, '']);
  assert.equal(JSON.parse(checked.stdout).ok, true);

  const locked = spawnSync(process.execPath, [findScript, 'lock'], {
    cwd: findDir, input: JSON.stringify({ ...preStart, root: project }), encoding: 'utf8', env,
  });
  assert.deepEqual([locked.status, locked.stderr], [0, '']);
  const lockOut = JSON.parse(locked.stdout);
  assert.equal(lockOut.ok, true, lockOut.reason);

  const expectedLockRoot = join(realpathSync.native(base), '.tapjob', 'locks');
  assert.equal(localLock.localLockHolder(ids.sheet, { root: expectedLockRoot })?.runId, lockOut.runId);

  // Apply/submit start with the SAME pre-start snapshot while find holds the local lock is refused.
  const applyStart = spawnSync(process.execPath, [submitScript], {
    cwd: join(installed, 'tapjob-apply'),
    input: JSON.stringify({ ...preStart, step: 'start', root: project }), encoding: 'utf8', env,
  });
  assert.deepEqual([applyStart.status, applyStart.stderr], [2, '']);
  const startOut = JSON.parse(applyStart.stdout);
  assert.equal(startOut.ok, false);
  assert.match(startOut.reason, /Another run holds the lock/);

  // Publish find's Sheet lock now so status can verify active lock and unread release.
  for (const { tab, records: added } of lockOut.writes.appends) await services.sheet.appendRecords(tab, added);
  if (lockOut.writes.updates.length) await services.sheet.updateCells(lockOut.writes.updates);

  // Status from the junctioned skill folder with `root` sees the active run, and sees unread unlock.
  const statusActive = spawnSync(process.execPath, [statusScript], {
    cwd: statusDir, input: JSON.stringify(await snapshotInput({ root: project })), encoding: 'utf8', env,
  });
  assert.deepEqual([statusActive.status, statusActive.stderr], [0, '']);
  assert.match(statusActive.stdout, /Run in progress/);

  const unlocked = spawnSync(process.execPath, [findScript, 'unlock'], {
    cwd: findDir, input: JSON.stringify({ root: project, binding, runId: lockOut.runId, stop: 'done' }), encoding: 'utf8', env,
  });
  assert.equal(unlocked.status, 2); // missing tabs -> unread local release

  const statusAfterUnread = spawnSync(process.execPath, [statusScript], {
    cwd: statusDir, input: JSON.stringify(await snapshotInput({ root: project })), encoding: 'utf8', env,
  });
  assert.deepEqual([statusAfterUnread.status, statusAfterUnread.stderr], [0, '']);
  assert.doesNotMatch(statusAfterUnread.stdout, /Run in progress|Run lock/);

  noDotTapjobInClone();
});

test('parent folder with runtime .tapjob cannot bypass the lock and cwd fallback is disabled', async (t) => {
  const outer = mkdtempSync(join(tmpdir(), 'tapjob-parent-race-'));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const parent = join(outer, 'workspace');
  mkdirSync(parent);
  const home = fakeHome(t, outer);
  const resume = join(parent, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(parent, 'data', { resumeFile: resume, install: true });

  const all = records();
  all.Profile.find((p) => p.key === 'search').value = JSON.stringify({
    titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [],
    payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
  });
  const services = createPracticeServices(all);
  const binding = JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8'));
  const preStart = {
    binding, now: new Date().toISOString(), accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), ...(await readSnapshot(services)),
  };
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  // First: start submit on `project` (creates <parent>/.tapjob/locks/...), do NOT update Sheet.
  const started = spawnSync(process.execPath, [skill('tapjob-apply/submit/scripts/submit.mjs')], {
    cwd: project, input: JSON.stringify({ ...preStart, step: 'start', root: project }), encoding: 'utf8', env,
  });
  assert.deepEqual([started.status, started.stderr], [0, '']);
  assert.equal(JSON.parse(started.stdout).ok, true);
  assert.equal(existsSync(join(parent, '.tapjob', 'locks')), true);

  // Exact reproduction: run find.mjs lock from `parent` (which now has `.tapjob/locks`) with no `root`
  // and the SAME pre-start snapshot -> must NOT succeed and must NOT write <outer>/.tapjob!
  const fromParentNoRoot = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'lock'], {
    cwd: parent, input: JSON.stringify(preStart), encoding: 'utf8', env,
  });
  assert.deepEqual([fromParentNoRoot.status, fromParentNoRoot.stderr], [2, '']);
  assert.deepEqual(JSON.parse(fromParentNoRoot.stdout).missing, ['root']);
  assert.equal(existsSync(join(outer, '.tapjob')), false, 'no lock created above parent');

  // Even passing `root: parent` explicitly must be refused because parent/.tapjob has only locks/.
  const fromParentAsRoot = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'lock'], {
    cwd: parent, input: JSON.stringify({ ...preStart, root: parent }), encoding: 'utf8', env,
  });
  assert.deepEqual([fromParentAsRoot.status, fromParentAsRoot.stderr], [2, '']);
  assert.deepEqual(JSON.parse(fromParentAsRoot.stdout).missing, ['root']);
  assert.equal(existsSync(join(outer, '.tapjob')), false, 'no lock created above parent');

  // Even with cwd === project (the real data project!), omitting `root` is refused for find and status.
  const findCwdNoRoot = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'check'], {
    cwd: project, input: JSON.stringify(preStart), encoding: 'utf8', env,
  });
  assert.deepEqual([findCwdNoRoot.status, findCwdNoRoot.stderr], [2, '']);
  assert.deepEqual(JSON.parse(findCwdNoRoot.stdout).missing, ['root']);

  const statusCwdNoRoot = spawnSync(process.execPath, [skill('tapjob-status/scripts/status.mjs')], {
    cwd: project, input: JSON.stringify(preStart), encoding: 'utf8', env,
  });
  assert.deepEqual([statusCwdNoRoot.status, statusCwdNoRoot.stderr], [2, '']);
  assert.deepEqual(JSON.parse(statusCwdNoRoot.stdout).missing, ['root']);

  const statusClaudeCwdNoRoot = spawnSync(process.execPath, [skill('tapjob-status/scripts/status.mjs')], {
    cwd: project, input: JSON.stringify({ view: 'summary' }), encoding: 'utf8',
    env: { ...env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-cwd-no-root' },
  });
  assert.deepEqual([statusClaudeCwdNoRoot.status, statusClaudeCwdNoRoot.stderr], [2, '']);
  assert.deepEqual(JSON.parse(statusClaudeCwdNoRoot.stdout).missing, ['root']);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('setup requires explicit project and warns when a prior run lock cannot be verified or released', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-setup-letgo-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { binding: false, install: true });
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  // Running setup.mjs from cwd === project WITHOUT `project` in input must refuse (no cwd fallback).
  const noProject = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    cwd: project,
    input: JSON.stringify({
      capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
    }),
    encoding: 'utf8', env,
  });
  assert.deepEqual([noProject.status, noProject.stderr], [2, '']);
  assert.equal(JSON.parse(noProject.stdout).step, 'blocked');
  assert.equal(existsSync(join(base, '.tapjob')), false, 'no lock written when project omitted');

  // Drive setup until it acquires `setup:<mailbox>` lock, then re-invoke with the SAME runId and a missing project.
  const call = (input) => {
    const res = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
      input: JSON.stringify(input), encoding: 'utf8', env,
    });
    assert.ok(res.stdout, res.stderr);
    return { status: res.status, stderr: res.stderr, ...JSON.parse(res.stdout) };
  };
  const common = {
    project, capabilities: [...CAPABILITIES], interpretsInput: false,
    accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
  };
  const s1 = call(common);
  assert.equal(s1.step, 'need');
  const s2 = call({ ...common, runId: s1.runId, found: searched([], s1.queries) });
  assert.equal(s2.step, 'need');
  // Now s2.runId holds `setup:<mailbox>` lock in <base>/.tapjob/locks.
  const lockRoot = join(realpathSync.native(base), '.tapjob', 'locks');
  assert.equal(localLock.localLockHolder(`setup:${ACCOUNT}`, { root: lockRoot })?.runId, s2.runId);

  // Call again with the same runId but a missing project so letGo cannot verify or release the lock.
  const lost = call({ ...common, project: join(base, 'gone'), runId: s2.runId });
  assert.deepEqual([lost.status, lost.stderr, lost.step], [2, '', 'blocked']);
  assert.match(lost.screen ?? '', /lock could not be checked or released/i);
  assert.match(lost.screen ?? '', /original data folder/i);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('unwritable parent folder returns a clean blocked result in every entry point, never a crash', async (t) => {
  if (process.platform !== 'win32' && process.getuid?.() === 0) return;
  const outer = mkdtempSync(join(tmpdir(), 'tapjob-unwritable-'));
  const parent = join(outer, 'locked-parent');
  const home = fakeHome(t, outer);
  mkdirSync(parent);
  const resume = join(outer, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const projectBound = makeProject(parent, 'bound', { resumeFile: resume, install: true });
  const projectSetup = makeProject(parent, 'fresh', { binding: false, install: true });

  const lockParent = () => {
    if (process.platform === 'win32') execFileSync('icacls', [parent, '/deny', `${userInfo().username}:(WD,AD)`], { stdio: 'pipe' });
    else chmodSync(parent, 0o555);
  };
  const unlockParent = () => {
    try {
      if (process.platform === 'win32') execFileSync('icacls', [parent, '/remove:d', userInfo().username], { stdio: 'pipe' });
      else chmodSync(parent, 0o755);
    } catch { /* ignore */ }
  };
  t.after(() => {
    unlockParent();
    rmSync(outer, { recursive: true, force: true });
  });

  const all = records();
  all.Profile.find((p) => p.key === 'search').value = JSON.stringify({
    titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [],
    payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
  });
  const services = createPracticeServices(all);
  const binding = JSON.parse(readFileSync(join(projectBound, '.tapjob', 'binding.json'), 'utf8'));
  const snap = {
    binding, now: new Date().toISOString(), accounts: await services.mail.accounts(),
    file: await services.sheet.fileMetadata(), ...(await readSnapshot(services)),
  };
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  // Advance setup to just before acquiring its lock (so we hit mkdirSync on <parent>/.tapjob/locks).
  const setupCommon = {
    project: projectSetup, capabilities: [...CAPABILITIES], interpretsInput: false,
    accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
  };
  const s1 = JSON.parse(spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], { input: JSON.stringify(setupCommon), encoding: 'utf8', env }).stdout);
  assert.equal(s1.step, 'need');

  lockParent();

  // setup.mjs
  const setupRes = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    input: JSON.stringify({ ...setupCommon, runId: s1.runId, found: searched([], s1.queries) }), encoding: 'utf8', env,
  });
  assert.deepEqual([setupRes.status, setupRes.stderr], [2, ''], `setup unwritable: ${setupRes.stderr}`);
  const setupOut = JSON.parse(setupRes.stdout);
  assert.equal(setupOut.step, 'blocked');
  assert.match(setupOut.screen ?? setupOut.reason ?? '', /folder that holds the data folder/i);

  // submit.mjs (shared/lib/cli.mjs)
  const submitRes = spawnSync(process.execPath, [skill('tapjob-apply/submit/scripts/submit.mjs')], {
    input: JSON.stringify({ ...snap, step: 'start', root: projectBound }), encoding: 'utf8', env,
  });
  assert.deepEqual([submitRes.status, submitRes.stderr], [2, ''], `submit unwritable: ${submitRes.stderr}`);
  const submitOut = JSON.parse(submitRes.stdout);
  assert.equal(submitOut.ok, false);
  assert.match(submitOut.reason, /folder that holds the data folder/i);

  // find.mjs
  const findRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'lock'], {
    input: JSON.stringify({ ...snap, root: projectBound }), encoding: 'utf8', env,
  });
  assert.deepEqual([findRes.status, findRes.stderr], [2, ''], `find unwritable: ${findRes.stderr}`);
  const findOut = JSON.parse(findRes.stdout);
  assert.equal(findOut.ok, false);
  assert.match(findOut.reason, /folder that holds the data folder/i);

  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('linked .tapjob, locks or creating beside the data folder is refused before reading or writing', async (t) => {
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
  for (const kind of ['.tapjob', 'locks', 'creating']) {
    const outer = mkdtempSync(join(tmpdir(), `tapjob-link-${kind}-`));
    t.after(() => rmSync(outer, { recursive: true, force: true }));
    const parent = join(outer, 'parent');
    const decoy = join(outer, 'decoy-clone');
    const home = fakeHome(t, outer);
    mkdirSync(parent);
    mkdirSync(join(decoy, '.git'), { recursive: true });
    const resume = join(outer, 'resume.pdf');
    writeFileSync(resume, 'synthetic resume bytes');
    const project = makeProject(parent, 'data', { resumeFile: resume, install: true });

    if (kind === '.tapjob') {
      symlinkSync(decoy, join(parent, '.tapjob'), linkKind);
    } else {
      mkdirSync(join(parent, '.tapjob'), { recursive: true });
      symlinkSync(decoy, join(parent, '.tapjob', kind), linkKind);
    }

    // Direct helper throws LOCK_LINKED.
    assert.throws(() => localLock.localLockRoot(project), (err) => err.code === 'LOCK_LINKED', kind);
    assert.throws(() => localLock.localLockHolder(ids.sheet, { root: join(parent, '.tapjob', 'locks') }), (err) => err.code === 'LOCK_LINKED', kind);
    assert.throws(() => localLock.acquireLocalLock(ids.sheet, OWNER, { root: join(parent, '.tapjob', 'locks') }), (err) => err.code === 'LOCK_LINKED', kind);

    const all = records();
    all.Profile.find((p) => p.key === 'search').value = JSON.stringify({
      titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [],
      payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
    });
    const services = createPracticeServices(all);
    const binding = JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8'));
    const snap = {
      binding, now: new Date().toISOString(), accounts: await services.mail.accounts(),
      file: await services.sheet.fileMetadata(), ...(await readSnapshot(services)),
    };
    const env = { ...process.env, USERPROFILE: home, HOME: home };

    // cli.mjs (submit/track) returns structured refusal with exit 2 and empty stderr (never exit 1 "Lock root is required").
    const cliRes = spawnSync(process.execPath, [skill('tapjob-track/scripts/track.mjs')], {
      input: JSON.stringify({ ...snap, step: 'start', root: project }), encoding: 'utf8', env,
    });
    assert.deepEqual([cliRes.status, cliRes.stderr], [2, ''], `cli linked ${kind}: ${cliRes.stderr}`);
    assert.equal(JSON.parse(cliRes.stdout).ok, false);
    assert.match(JSON.parse(cliRes.stdout).reason, /link/i);

    // prepare/cli.mjs returns structured refusal with exit 2 and empty stderr.
    const prepRes = spawnSync(process.execPath, [skill('tapjob-apply/prepare/cli.mjs')], {
      input: JSON.stringify({ ...snap, project, applicationId: ids.app.H, runId: ids.run, round: 1, posting: { url: 'x', title: 'x' } }),
      encoding: 'utf8', env,
    });
    assert.deepEqual([prepRes.status, prepRes.stderr], [2, ''], `prepare linked ${kind}: ${prepRes.stderr}`);
    assert.equal(JSON.parse(prepRes.stdout).status, 'refused');
    assert.match(JSON.parse(prepRes.stdout).reasons[0], /link/i);

    // find.mjs refuses cleanly.
    const findRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'check'], {
      input: JSON.stringify({ ...snap, root: project }), encoding: 'utf8', env,
    });
    assert.deepEqual([findRes.status, findRes.stderr], [2, ''], `find linked ${kind}: ${findRes.stderr}`);
    assert.equal(JSON.parse(findRes.stdout).ok, false);
    assert.match(JSON.parse(findRes.stdout).reason, /link/i);

    // status.mjs refuses cleanly.
    const statusRes = spawnSync(process.execPath, [skill('tapjob-status/scripts/status.mjs')], {
      input: JSON.stringify({ ...snap, root: project }), encoding: 'utf8', env,
    });
    assert.deepEqual([statusRes.status, statusRes.stderr], [2, ''], `status linked ${kind}: ${statusRes.stderr}`);
    assert.match(statusRes.stdout, /link/i);

    // setup.mjs refuses cleanly.
    const setupRes = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
      input: JSON.stringify({ project, capabilities: [...CAPABILITIES], interpretsInput: false, accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] } }),
      encoding: 'utf8', env,
    });
    assert.deepEqual([setupRes.status, setupRes.stderr], [2, ''], `setup linked ${kind}: ${setupRes.stderr}`);
    assert.equal(JSON.parse(setupRes.stdout).step, 'blocked');
    assert.match(JSON.parse(setupRes.stdout).screen ?? '', /link/i);

    // Nothing was written into decoy-clone.
    assert.deepEqual(readdirSync(decoy), ['.git'], `decoy untouched for linked ${kind}`);
    assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
  }
});

test('cli.mjs and prepare/cli.mjs refuse invalid root cleanly before lock helpers, never exit 1', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-badroot-cli-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  // A folder whose `.tapjob` is a link to a real state folder: readBinding succeeds,
  // but localLockRoot rejects it, so swallowing the failure would crash later with "Lock root is required".
  const realState = join(base, 'real-state');
  mkdirSync(realState, { recursive: true });
  writeFileSync(join(realState, 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ACCOUNT, resumeFile: resume, installedRevision: 'a'.repeat(40),
  }));
  const badFolder = join(base, 'linked-dot-tapjob');
  mkdirSync(badFolder, { recursive: true });
  symlinkSync(realState, join(badFolder, '.tapjob'), process.platform === 'win32' ? 'junction' : 'dir');

  const env = { ...process.env, USERPROFILE: home, HOME: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-bad' };

  // cli.mjs with reconcile (calls needsFull and forgetSearch) -> structured exit 2, empty stderr, never exit 1.
  const cliRes = spawnSync(process.execPath, [skill('tapjob-track/scripts/track.mjs')], {
    input: JSON.stringify({ step: 'reconcile', root: badFolder, runId: ids.run }), encoding: 'utf8', env,
  });
  assert.deepEqual([cliRes.status, cliRes.stderr], [2, ''], `cli badFolder: ${cliRes.stderr}`);
  assert.equal(JSON.parse(cliRes.stdout).ok, false);

  // prepare/cli.mjs with badFolder -> structured exit 2, empty stderr, never exit 1.
  const prepRes = spawnSync(process.execPath, [skill('tapjob-apply/prepare/cli.mjs')], {
    input: JSON.stringify({ project: badFolder, runId: ids.run, applicationId: ids.app.H, round: 1, posting: { url: 'x', title: 'x' } }),
    encoding: 'utf8', env,
  });
  assert.deepEqual([prepRes.status, prepRes.stderr], [2, ''], `prepare badFolder: ${prepRes.stderr}`);
  assert.equal(JSON.parse(prepRes.stdout).status, 'refused');
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('setup refuses junctioned project .tapjob before touching state, and keeps installer message for uninstalled folder', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-setup-junc-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  // Target folder holding install.json, reached via junction at project/.tapjob.
  const target = join(base, 'real-dot-tapjob');
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'install.json'), JSON.stringify({
    revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true },
  }));
  const project = join(base, 'data');
  mkdirSync(project, { recursive: true });
  symlinkSync(target, join(project, '.tapjob'), process.platform === 'win32' ? 'junction' : 'dir');

  const common = {
    project, capabilities: [...CAPABILITIES], interpretsInput: false,
    accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
  };
  const res = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    input: JSON.stringify(common), encoding: 'utf8', env,
  });
  assert.deepEqual([res.status, res.stderr], [2, ''], `setup junctioned .tapjob: ${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.step, 'blocked');
  assert.match(out.screen ?? out.reason ?? '', /link/i);
  assert.equal(existsSync(join(target, 'setup.json')), false, 'must not write setup.json into junction target');

  // startOver on the same junctioned project must also refuse cleanly, never crash exit 1.
  const over = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    input: JSON.stringify({ ...common, startOver: true }), encoding: 'utf8', env,
  });
  assert.deepEqual([over.status, over.stderr], [2, ''], `setup startOver junctioned .tapjob: ${over.stderr}`);
  assert.equal(JSON.parse(over.stdout).step, 'blocked');

  // A real uninstalled folder keeps the existing installer-specific message.
  const uninstalled = join(base, 'uninstalled');
  mkdirSync(uninstalled, { recursive: true });
  const unRes = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    input: JSON.stringify({ ...common, project: uninstalled }), encoding: 'utf8', env,
  });
  assert.deepEqual([unRes.status, unRes.stderr], [2, ''], `setup uninstalled: ${unRes.stderr}`);
  const unOut = JSON.parse(unRes.stdout);
  assert.equal(unOut.step, 'blocked');
  assert.match(unOut.screen ?? '', /installed Tapjob skills could not be checked/i);
  assert.match(unOut.screen ?? '', /run the installer/i);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('prepare and setup reject root-instead-of-project before consuming a pending Claude Drive read', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-wrong-field-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { resumeFile: resume, install: true });
  const lockRoot = localLock.localLockRoot(project);
  const session = 'sess-wrong-field';
  const now = new Date().toISOString();
  const env = { ...process.env, USERPROFILE: home, HOME: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session };

  // Create a genuine pending Claude Drive .file read in project/.tapjob/reads/.
  const seedDriveRead = (toolUseId) => {
    const tool = FILE_READS[0];
    const baseEvent = { session_id: session, tool_use_id: toolUseId, tool_name: tool, tool_input: { fileId: ids.sheet } };
    askFile({ ...baseEvent, hook_event_name: 'PreToolUse' }, { project, now, lockRoot });
    keepFile({
      ...baseEvent, hook_event_name: 'PostToolUse',
      tool_response: JSON.stringify({ id: ids.sheet, title: 'Tapjob - Sam', owner: ACCOUNT, trashed: false, visibility: 'private' }),
    }, { project, now, lockRoot });
  };
  const fileReads = () => readdirSync(join(project, '.tapjob', 'reads')).filter((n) => n.endsWith('.file'));

  seedDriveRead('toolu_drive_1');
  assert.equal(fileReads().length, 1);

  // prepare/cli.mjs given `root` instead of `project` must exit 2 (never 1) and NOT consume the pending .file read.
  const prepRes = spawnSync(process.execPath, [skill('tapjob-apply/prepare/cli.mjs')], {
    cwd: base,
    input: JSON.stringify({ root: project, file: 'latest', runId: ids.run, applicationId: ids.app.H, round: 1, posting: { url: 'x', title: 'x' } }),
    encoding: 'utf8', env,
  });
  assert.deepEqual([prepRes.status, prepRes.stderr], [2, ''], `prepare with root: ${prepRes.stderr}`);
  assert.equal(JSON.parse(prepRes.stdout).status, 'refused');
  assert.equal(fileReads().length, 1, 'prepare must not consume pending Drive read on missing project');

  // setup.mjs given `root` instead of `project` must exit 2 (never 1) and NOT consume the pending .file read.
  const setupRes = spawnSync(process.execPath, [skill('tapjob-setup/scripts/setup.mjs')], {
    cwd: base,
    input: JSON.stringify({
      root: project, file: 'latest', capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] }, name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
    }),
    encoding: 'utf8', env,
  });
  assert.deepEqual([setupRes.status, setupRes.stderr], [2, ''], `setup with root: ${setupRes.stderr}`);
  assert.equal(JSON.parse(setupRes.stdout).step, 'blocked');
  assert.equal(fileReads().length, 1, 'setup must not consume pending Drive read on missing project');
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('early refusals retire pending saves in the verified data project (never cwd) and touch nothing when project is unverified', (t) => {
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
  const base = mkdtempSync(join(tmpdir(), 'tapjob-retire-save-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const parent = join(base, 'parent');
  const decoy = join(base, 'decoy');
  const skillDir = join(base, 'skill-cwd');
  mkdirSync(parent);
  mkdirSync(decoy);
  mkdirSync(skillDir);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(parent, 'data', { resumeFile: resume, install: true });
  const lockRoot = localLock.localLockRoot(project);
  const session = 'sess-retire-save';
  const now = new Date().toISOString();
  const env = { ...process.env, USERPROFILE: home, HOME: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session };
  const readsDir = join(project, '.tapjob', 'reads');
  const filesOf = (ext) => (existsSync(readsDir) ? readdirSync(readsDir).filter((n) => n.endsWith(ext)) : []);

  const plantPendingSave = () => {
    rmSync(join(parent, '.tapjob'), { recursive: true, force: true });
    mkdirSync(lockRoot, { recursive: true });
    localLock.acquireLocalLock(ids.sheet, OWNER, { root: lockRoot });
    const taken = { sheetId: ids.sheet, tabs: [{ title: 'Applications', sheetId: 4, values: [['applicationId', 'state'], [ids.app.H, 'submitting']] }], runId: ids.run, left: [] };
    keepSave({ ok: true, runId: ids.run }, { updates: [{ tab: 'Applications', row: 2, column: 1, value: 'submitted' }] }, {
      session, project, taken, step: 'finish', now, lockRoot,
    });
    assert.equal(filesOf('.save').length, 1);
  };

  // For cli (track), status, find, prepare, setup: with cwd = skillDir and linked <parent>/.tapjob/locks,
  // the early refusal retires .save -> .sent in `project` (not cwd), preserves .sent, and blocks ordinary SAVE after repair.
  const cases = [
    ['track', skill('tapjob-track/scripts/track.mjs'), [], { step: 'reconcile', root: project, runId: ids.run }],
    ['status', skill('tapjob-status/scripts/status.mjs'), [], { root: project, view: 'summary' }],
    ['find', skill('tapjob-find/scripts/find.mjs'), ['check'], { root: project }],
    ['prepare', skill('tapjob-apply/prepare/cli.mjs'), [], { project, runId: ids.run, applicationId: ids.app.H, round: 1, posting: { url: 'x', title: 'x' } }],
    ['setup', skill('tapjob-setup/scripts/setup.mjs'), [], { project, capabilities: [...CAPABILITIES], interpretsInput: false, accounts: { gmail: [ACCOUNT], drive: [ACCOUNT] } }],
  ];
  for (const [label, scriptPath, args, payload] of cases) {
    plantPendingSave();
    // Replace locks with a junction so resolveLockRoot fails with LOCK_LINKED while `project` itself is verified.
    rmSync(lockRoot, { recursive: true, force: true });
    symlinkSync(decoy, lockRoot, linkKind);

    const res = spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: skillDir, input: JSON.stringify(payload), encoding: 'utf8', env,
    });
    assert.deepEqual([res.status, res.stderr], [2, ''], `${label} linked locks: ${res.stderr}`);
    assert.deepEqual(filesOf('.save'), [], `${label}: pending .save must be retired in data project even when cwd is skillDir`);
    assert.equal(filesOf('.sent').length, 1, `${label}: .sent record must be preserved for recovery`);

    // Repair locks and restore lock holder: ordinary SAVE must be refused (no step has an answer waiting).
    rmSync(lockRoot, { recursive: true, force: true });
    mkdirSync(lockRoot, { recursive: true });
    localLock.acquireLocalLock(ids.sheet, OWNER, { root: lockRoot });
    const denied = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, session_id: session, tool_use_id: `toolu_${label}`,
      tool_input: { spreadsheetId: ids.sheet, requests: [SAVE_REQUEST] },
    }, { project, now, lockRoot });
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny', `${label}: ordinary SAVE must be denied after repair`);
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, /no step has an answer/, label);
  }

  // Negative check: when cwd is NOT a verified project and input names no verified project, touch NOTHING.
  plantPendingSave();
  for (const [label, scriptPath, args, raw] of [
    ['track not-json (skill cwd)', skill('tapjob-track/scripts/track.mjs'), [], 'not json'],
    ['track relative root (skill cwd)', skill('tapjob-track/scripts/track.mjs'), [], JSON.stringify({ step: 'reconcile', root: '.', runId: ids.run })],
    ['status missing root (skill cwd)', skill('tapjob-status/scripts/status.mjs'), [], JSON.stringify({ view: 'summary' })],
    ['find relative root (skill cwd)', skill('tapjob-find/scripts/find.mjs'), ['check'], JSON.stringify({ root: '.' })],
    ['prepare missing project (skill cwd)', skill('tapjob-apply/prepare/cli.mjs'), [], JSON.stringify({ runId: ids.run })],
    ['setup not-json (skill cwd)', skill('tapjob-setup/scripts/setup.mjs'), [], 'not json'],
  ]) {
    const res = spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: skillDir, input: raw, encoding: 'utf8', env,
    });
    assert.deepEqual([res.status, res.stderr], [2, ''], `${label}: ${res.stderr}`);
    assert.equal(filesOf('.save').length, 1, `${label}: non-project cwd must never retire saves`);
  }

  // When input names no verified project (unreadable/missing/invalid) but cwd IS the verified data project,
  // all seven scripts retire this session's unsent save (.save -> .sent) and preserve .sent recovery.
  for (const [label, scriptPath, args, raw] of [
    ['apply not-json', skill('tapjob-apply/scripts/apply.mjs'), [], 'not json'],
    ['submit relative root', skill('tapjob-apply/submit/scripts/submit.mjs'), [], JSON.stringify({ step: 'start', root: '.' })],
    ['track not-json', skill('tapjob-track/scripts/track.mjs'), [], 'not json'],
    ['status missing root', skill('tapjob-status/scripts/status.mjs'), [], JSON.stringify({ view: 'summary' })],
    ['find relative root', skill('tapjob-find/scripts/find.mjs'), ['check'], JSON.stringify({ root: '.' })],
    ['prepare missing project', skill('tapjob-apply/prepare/cli.mjs'), [], JSON.stringify({ runId: ids.run })],
    ['setup not-json', skill('tapjob-setup/scripts/setup.mjs'), [], 'not json'],
  ]) {
    plantPendingSave();
    const res = spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: project, input: raw, encoding: 'utf8', env,
    });
    assert.deepEqual([res.status, res.stderr], [2, ''], `${label}: ${res.stderr}`);
    assert.deepEqual(filesOf('.save'), [], `${label}: verified project cwd must retire unsent .save`);
    assert.equal(filesOf('.sent').length, 1, `${label}: .sent record must be preserved for recovery`);
    const denied = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, session_id: session, tool_use_id: `toolu_cwd_${label}`,
      tool_input: { spreadsheetId: ids.sheet, requests: [SAVE_REQUEST] },
    }, { project, now, lockRoot });
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny', `${label}: plain SAVE denied after retirement`);
  }
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('find plan outside Claude Code and lists.mjs validate root before reading or overwriting search state', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-find-plan-root-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { resumeFile: resume, install: true });
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_SESSION_ID;

  // Seed an existing search plan in project/.tapjob/search.json.
  startSearch(project, undefined, { run: ids.run, started: NOW, known: [] });
  changeSearch(project, undefined, ids.run, (search) => {
    search.plan = { input: { runId: ids.run, width: 'everything', sources: ['careers'], candidates: [{ employer: 'Original' }] } };
  });
  const searchFile = join(project, '.tapjob', 'search.json');
  const before = readFileSync(searchFile, 'utf8');

  // Run find.mjs plan outside Claude Code with cwd === project and invalid root "." -> must refuse without overwriting search.json.
  const planRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/find.mjs'), 'plan'], {
    cwd: project,
    input: JSON.stringify({
      root: '.', runId: ids.run, width: 'everything', sources: ['careers'],
      passes: [{ source: 'careers', pass: 1, query: 'q', cursor: '', complete: true, gaps: [] }],
      candidates: [{ ref: '99z', titleMatch: 'yes' }],
    }),
    encoding: 'utf8', env,
  });
  assert.deepEqual([planRes.status, planRes.stderr], [2, ''], `find plan root '.': ${planRes.stderr}`);
  const planOut = JSON.parse(planRes.stdout);
  assert.equal(planOut.ok, false);
  assert.deepEqual(planOut.missing, ['root'], planRes.stdout);
  assert.equal(readFileSync(searchFile, 'utf8'), before, 'search.json must not be overwritten on invalid root');

  // lists.mjs must not fall back to cwd when root is omitted or relative, and validates via resolveLockRoot.
  for (const payload of [{}, { root: '.' }]) {
    const listsRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/lists.mjs'), 'open'], {
      cwd: project, input: JSON.stringify(payload), encoding: 'utf8', env,
    });
    assert.deepEqual([listsRes.status, listsRes.stderr], [2, ''], `lists ${JSON.stringify(payload)}: ${listsRes.stderr}`);
    assert.equal(JSON.parse(listsRes.stdout).ok, false);
    assert.match(JSON.parse(listsRes.stdout).reason, /not a Tapjob project/i);
  }
  // A folder with only .tapjob/search.json (no install/binding/setup.json) must be refused by lists.mjs.
  const searchOnly = join(base, 'search-only');
  mkdirSync(join(searchOnly, '.tapjob'), { recursive: true });
  startSearch(searchOnly, undefined, { run: ids.run, started: NOW, known: [] });
  const onlyRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/lists.mjs'), 'open'], {
    cwd: base, input: JSON.stringify({ root: searchOnly }), encoding: 'utf8', env,
  });
  assert.deepEqual([onlyRes.status, onlyRes.stderr], [2, '']);
  assert.equal(JSON.parse(onlyRes.stdout).ok, false);
  assert.match(JSON.parse(onlyRes.stdout).reason, /not a Tapjob project/i);

  // A project with a linked <parent>/.tapjob/locks must be refused by lists.mjs before reading search state.
  const linkBase = join(base, 'linked-lists');
  const linkParent = join(linkBase, 'parent');
  const linkDecoy = join(linkBase, 'decoy');
  mkdirSync(linkParent, { recursive: true });
  mkdirSync(linkDecoy, { recursive: true });
  const linkedProj = makeProject(linkParent, 'data', { resumeFile: resume, install: true });
  startSearch(linkedProj, undefined, { run: ids.run, started: NOW, known: [] });
  mkdirSync(join(linkParent, '.tapjob'), { recursive: true });
  symlinkSync(linkDecoy, join(linkParent, '.tapjob', 'locks'), process.platform === 'win32' ? 'junction' : 'dir');
  const linkedRes = spawnSync(process.execPath, [skill('tapjob-find/scripts/lists.mjs'), 'open'], {
    cwd: base, input: JSON.stringify({ root: linkedProj }), encoding: 'utf8', env,
  });
  assert.deepEqual([linkedRes.status, linkedRes.stderr], [2, '']);
  assert.equal(JSON.parse(linkedRes.stdout).ok, false);
  assert.match(JSON.parse(linkedRes.stdout).reason, /link/i);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('keep-read withholds PostToolUse Sheet rows when project fails to resolve, and leaves non-Tapjob reads alone', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-hook-withhold-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const env = { ...process.env, USERPROFILE: home, HOME: home };

  // Inside a Git repo with a real binding.json -> resolveLockRoot fails (IN_GIT), rows must be withheld.
  const gitRepo = join(base, 'repo');
  mkdirSync(join(gitRepo, '.git'), { recursive: true });
  const inGitProject = makeProject(gitRepo, 'data', { resumeFile: resume, install: true });
  const missingDir = join(base, 'missing');

  const runHook = (event, projectDir) => spawnSync(process.execPath, [skill('shared/keep-read.mjs')], {
    input: JSON.stringify(event), encoding: 'utf8', env: { ...env, CLAUDE_PROJECT_DIR: projectDir },
  });

  // Tapjob Sheet PostToolUse reads with failing project resolution must be withheld (never empty stdout).
  for (const [label, dir] of [
    ['missing project', missingDir],
    ['in-git project', inGitProject],
    ['relative project', '.'],
    ...(process.platform === 'win32' ? [['drive-less Windows path', '\\code\\x']] : []),
  ]) {
    const res = runHook({
      hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u1',
      tool_input: { spreadsheetId: ids.sheet, includeGridData: true, fields: READ_FIELDS },
      tool_response: '{"sheets":[{"properties":{"title":"Profile"},"data":[{"rowData":[]}]}]}',
    }, dir);
    assert.deepEqual([res.status, res.stderr], [0, ''], label);
    assert.ok(res.stdout, `${label}: must withhold raw Sheet rows, not pass them through`);
    assert.match(JSON.parse(res.stdout).hookSpecificOutput.updatedMCPToolOutput, /^Not kept, and not shown/, label);
  }

  // Non-Tapjob reads keep base behavior (empty stdout / null):
  // (a) Non-SHEETS_READ tool on unresolved project
  const otherTool = runHook({
    hook_event_name: 'PostToolUse', tool_name: FILE_READS[0], session_id: 's1', tool_use_id: 'u2',
    tool_input: { fileId: ids.sheet }, tool_response: '{}',
  }, missingDir);
  assert.deepEqual([otherTool.status, otherTool.stderr, otherTool.stdout], [0, '', '']);

  // (b) Metadata-only SHEETS_READ (no grid data) on unresolved project
  const metaOnly = runHook({
    hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u3',
    tool_input: { spreadsheetId: ids.sheet, includeGridData: false, fields: ['sheets.properties.title'] },
    tool_response: '{}',
  }, missingDir);
  assert.deepEqual([metaOnly.status, metaOnly.stderr, metaOnly.stdout], [0, '', '']);

  // The same asked by ID alone, which answers with the tabs' properties and no rows.
  for (const tool_input of [{ spreadsheetId: 'some-other-sheet' }, { spreadsheetId: 'some-other-sheet', fields: [] }]) {
    const byId = runHook({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u6', tool_input, tool_response: '{}' }, inGitProject);
    assert.deepEqual([byId.status, byId.stderr, byId.stdout], [0, '', ''], JSON.stringify(tool_input));
  }
  // Fields that may hold rows are still withheld.
  const rows = runHook({
    hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u7',
    tool_input: { spreadsheetId: ids.sheet, fields: ['sheets.data'] }, tool_response: '{}',
  }, inGitProject);
  assert.match(JSON.parse(rows.stdout).hookSpecificOutput.updatedMCPToolOutput, /^Not kept, and not shown/);

  // (c) Different spreadsheetId on a verified project whose locks are linked (not Tapjob's Sheet)
  const parent = join(base, 'parent');
  const decoy = join(base, 'decoy');
  mkdirSync(parent);
  mkdirSync(decoy);
  const project = makeProject(parent, 'data', { resumeFile: resume, install: true });
  mkdirSync(join(parent, '.tapjob'), { recursive: true });
  symlinkSync(decoy, join(parent, '.tapjob', 'locks'), process.platform === 'win32' ? 'junction' : 'dir');
  const otherSheet = runHook({
    hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u4',
    tool_input: { spreadsheetId: 'some-other-sheet', includeGridData: true, fields: READ_FIELDS },
    tool_response: '{}',
  }, project);
  assert.deepEqual([otherSheet.status, otherSheet.stderr, otherSheet.stdout], [0, '', '']);

  // Same project with Tapjob's own spreadsheetId MUST be withheld!
  const ownSheet = runHook({
    hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, session_id: 's1', tool_use_id: 'u5',
    tool_input: { spreadsheetId: ids.sheet, includeGridData: true, fields: READ_FIELDS },
    tool_response: '{}',
  }, project);
  assert.deepEqual([ownSheet.status, ownSheet.stderr], [0, '']);
  assert.match(JSON.parse(ownSheet.stdout).hookSpecificOutput.updatedMCPToolOutput, /^Not kept, and not shown/);
  assert.equal(existsSync(join(home, '.tapjob')), false, 'nothing written in fake home');
});

test('fully qualified path validation rejects relative and drive-less Windows paths across lock helpers', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-fullpath-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { resumeFile: resume, install: true });

  // localLockRoot must reject relative paths such as "." even when cwd is a real project.
  const prevCwd = process.cwd();
  process.chdir(project);
  try {
    assert.throws(() => localLock.localLockRoot('.'), /./, 'localLockRoot must reject "."');
    assert.throws(() => localLock.localLockRoot('relative/path'), /./, 'localLockRoot must reject relative path');
  } finally {
    process.chdir(prevCwd);
  }

  assert.equal(localLock.isFullPath(project), true);
  assert.equal(localLock.isFullPath('.'), false);
  assert.equal(localLock.isFullPath('relative/path'), false);

  if (process.platform === 'win32') {
    assert.equal(localLock.isFullPath('\\code\\x'), false, 'drive-less backslash path must be rejected on Windows');
    assert.equal(localLock.isFullPath('/code/x'), false, 'drive-less slash path must be rejected on Windows');
    assert.equal(localLock.isFullPath('C:relative'), false, 'drive-relative path must be rejected on Windows');
    assert.equal(localLock.isFullPath('C:\\code\\x'), true);
    assert.equal(localLock.isFullPath('C:/code/x'), true);
    assert.equal(localLock.isFullPath('\\\\server\\share\\x'), true);
    assert.equal(localLock.isFullPath('//server/share/x'), true);
    assert.equal(localLock.resolveLockRoot('\\code\\x').ok, false);
    assert.equal(localLock.resolveLockRoot('\\code\\x').code, 'NO_ROOT');
    assert.throws(() => localLock.acquireLocalLock(ids.sheet, OWNER, { root: '\\code\\locks' }), /Lock root is required/);
    assert.throws(() => localLock.localLockRoot('\\code\\x'), /./);
  } else {
    assert.equal(localLock.isFullPath('/tmp/tapjob'), true);
  }
});

test('prepare never reads a binding through a path that depends on the current folder', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-prepare-path-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = fakeHome(t, base);
  const resume = join(base, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const project = makeProject(base, 'data', { resumeFile: resume, install: true });
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  const paths = ['.', ...(process.platform === 'win32' ? [project.slice(2)] : [])];
  for (const path of paths) {
    const [inside, outside] = [project, base].map((cwd) => spawnSync(process.execPath, [skill('tapjob-apply/prepare/cli.mjs')], {
      input: JSON.stringify({ project: path }), encoding: 'utf8', env, cwd,
    }));
    assert.deepEqual([inside.status, inside.stderr], [2, ''], path);
    assert.equal(inside.stdout, outside.stdout, `${path}: the current folder changed the answer`);
    assert.equal(JSON.parse(inside.stdout).status, 'refused', path);
  }
});

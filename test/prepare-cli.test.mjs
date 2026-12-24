// The script a worker runs, installed beside shared, against practice services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { records, resumeDigest, ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { validateManifest } from '../skills/shared/lib/manifest.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { groupQuestions } from '../skills/tapjob-apply/prepare/prepare.mjs';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const app = ids.app.H;
const URL_H = 'https://jobs.example.test/H';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-cli-'));
  for (const name of ['shared', 'tapjob-apply']) cpSync(join(skills, name), join(root, '.agents', 'skills', name), { recursive: true });
  const project = join(root, 'data');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  writeFileSync(join(project, 'resume.pdf'), 'synthetic resume bytes');
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: 'resume.pdf',
  }));
  const all = records();
  Object.assign(all.Applications.find((a) => a.applicationId === app), { state: 'queued', answerIds: [] });
  all.Profile.push({ key: 'lock', value: JSON.stringify({ device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW }), scope: '', source: '', updatedAt: NOW });
  const services = createPracticeServices(all);
  const run = async (over = {}) => {
    const input = {
      project, ...(await readSnapshot(services)), accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
      applicationId: app, runId: ids.run, round: 1, now: NOW, jurisdiction: 'US', channel: 'web', posting: { url: URL_H, title: 'Example Role' },
      facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      form: { url: URL_H, allSectionsChecked: true, fields: [{ key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', required: true, visible: true, value: '' }] },
      ...over,
    };
    const child = spawnSync(process.execPath, [join(root, '.agents', 'skills', 'tapjob-apply', 'prepare', 'cli.mjs')], { input: JSON.stringify(input), encoding: 'utf8' });
    assert.ok(child.stdout, child.stderr);
    return { exit: child.status, ...JSON.parse(child.stdout) };
  };
  // What the worker does with the answer: append, then update cells.
  const write = async (result) => {
    for (const { tab, records: added } of result.append) await services.sheet.appendRecords(tab, added);
    await services.sheet.updateCells(result.update);
  };
  const manifestPath = join(project, 'proof', app, 'manifest.json');
  return { root, project, services, run, write, manifestPath };
}

test('the script saves answers, fills and then writes a manifest that validates against the Sheet', async () => {
  const { root, services, run, write, manifestPath } = setup();
  try {
    const first = await run();
    assert.equal(first.status, 'fill', first.reasons?.join());
    assert.equal(existsSync(manifestPath), false);
    await write(first);
    const second = await run({ round: 2, form: { url: URL_H, allSectionsChecked: true, fields: [{ key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', required: true, visible: true, value: 'Sam Example' }] } });
    assert.equal(second.status, 'prepared', second.reasons?.join());
    await write(second);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.deepEqual(manifest, second.manifest);
    const store = loadStore(await readSnapshot(services));
    assert.equal(store.applications.find((a) => a.applicationId === app).state, 'prepared');
    assert.deepEqual(validateManifest(manifest, { store, now: NOW, fileDigests: { 'resume.pdf': resumeDigest } }), { ok: true, errors: [] });
    assert.deepEqual([services.log.sends, services.log.mailReads], [[], []]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('nothing is decided or written without the writer, the Sheet, the lock and the real file', async () => {
  const { root, project, run, manifestPath } = setup();
  try {
    const refusals = [
      { runId: ids.otherRun },
      { accounts: ['other@example.test'] },
      { file: { id: ids.sheet, owner: 'person@example.test', sharedWith: ['x@example.test'], trashed: false } },
      { applicationId: '../../escape' },
      { round: 0 },
    ];
    for (const over of refusals) {
      const result = await run(over);
      assert.deepEqual([result.status, result.exit, result.append, result.update], ['refused', 2, [], []], JSON.stringify(over));
    }
    mkdirSync(join(project, 'proof', app), { recursive: true });
    writeFileSync(manifestPath, '{}');
    writeFileSync(join(project, 'resume.pdf'), 'edited');
    const changed = await run();
    assert.equal(changed.status, 'parked');
    assert.equal(existsSync(manifestPath), false, 'a manifest from an earlier try is removed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('waiting questions are grouped with their choices and every employer they hold up', () => {
  const all = records();
  const row = all.Applications.find((a) => a.applicationId === ids.app.D);
  row.answerIds = [ids.answerStart];
  const tabs = Object.fromEntries(Object.entries(all).map(([tab, list]) => [tab, list]));
  const store = {
    answers: tabs.Answers, applications: tabs.Applications, jobs: tabs.Jobs,
  };
  assert.deepEqual(groupQuestions(store), [{
    answerId: ids.answerStart, question: 'When can you start?', choices: [], employers: ['Employer C', 'Employer D'], jobIds: [ids.job.C, ids.job.D],
  }]);
});

// A practice world for the attempt protocol: an in-memory Sheet, a fake Submit
// and Send that only count, and a clock that moves. `tick` runs at every
// boundary, so a test can stop the run exactly there.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPracticeServices, readSnapshot } from '../../../shared/practice/services.mjs';
import { records, recordsV2, ids, resumeDigest } from '../../../shared/fixtures/records.mjs';
import { SCHEMA_VERSION, tabsForVersion } from '../../../shared/lib/schema.mjs';
import { loadStore } from '../../../shared/lib/store.mjs';
import { parseTable } from '../../../shared/lib/table.mjs';
import * as run from '../../../shared/lib/run.mjs';
import * as attempt from '../lib/attempt.mjs';
import { planRetry } from '../lib/retry.mjs';

export class Interrupted extends Error {}

// The form as prepare/inspect.js reads it, filled in for the fixture manifest.
const field = (label, type, more) => ({ key: label, label, type, required: true, visible: true, submitsForm: false, about: 'applicant', ...more });
export const FORM = [
  field('Full name', 'text', { value: 'Synthetic Person' }),
  field('Portfolio link', 'url', { value: 'https://portfolio.example.test' }),
  field('Résumé', 'file', { meaning: 'resume', accept: '.pdf', files: [{ name: 'resume.pdf', digest: resumeDigest }], beside: ['resume.pdf'], upload: { state: 'taken', says: 'resume.pdf' } }),
];
export const pageOf = (manifest, over = {}) => ({ url: manifest.destination, fields: FORM, captcha: false, guardTripped: 0, allSectionsChecked: true, unreadable: [], unreadNotes: [], completeForm: true, mentionsResume: false, ...over });
// The fixtures name the résumé without its folder, which differs in every world.
const located = (list, path) => list?.map((a) => (a === 'resume.pdf' ? path : a.path === 'resume.pdf' ? { ...a, path } : a));
const inFolder = (path) => (key, value) => (key === 'attachments' && Array.isArray(value) ? located(value, path) : value);
const STEPS = { ...run, ...attempt, planRetry };

// Pass `from` to open a second project or device on the same Sheet, and `steps`
// to add another skill's steps, such as reconciling.
export function createWorld({ steps, change, start = '2026-12-23T22:30:00.000Z', deviceId = ids.device, writerEpoch = 1, from, version = from?.version ?? SCHEMA_VERSION, includeOldHistory = true } = {}) {
  const base = from?.base ?? mkdtempSync(join(tmpdir(), 'tapjob-attempt-'));
  const root = join(base, from ? `data-${deviceId}` : 'data');
  mkdirSync(join(root, '.tapjob'), { recursive: true });
  // As setup saves it: the full path of the file the person chose.
  const resumeFile = join(base, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume bytes');
  const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId, writerEpoch, active: true, mailbox: 'person@example.test', resumeFile, installedRevision: 'practice' };
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = version === 2 ? recordsV2({ includeOldHistory }) : records();
  change?.(all);
  const services = from?.services ?? createPracticeServices(all, { version });
  const known = { ...STEPS, ...from?.steps, ...steps };
  const versions = version === 2 ? [1, 2] : [SCHEMA_VERSION];
  const tabsSpec = tabsForVersion(version);

  const world = {
    base, root, resumeFile, services, steps: known, version, versions, lockRoot: join(base, 'locks'), time: from?.time ?? Date.parse(start), runId: undefined,
    prepares: true, submits: 0, sends: 0, stopAt: Infinity, boundary: 0,
    transport: { name: 'practice-form', singleAction: true, automaticRetries: false },
    // Preparing leaves its manifest here, and submission wants that same one.
    leaveManifest(manifest) {
      const folder = join(root, 'proof', manifest.applicationId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest, inFolder(resumeFile)));
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
    now: () => new Date(world.time).toISOString(),
    later: (hours) => { world.time += hours * 3600000; },
    tick(name) {
      world.boundary += 1;
      if (world.boundary === world.stopAt) throw new Interrupted(name);
    },
    // Reads the Sheet fresh and runs one step. `bare`: without asking Drive.
    async step(name, { bare, ...extra } = {}) {
      world.tick(`${name}: read`);
      if (name === 'begin' && world.prepares) world.leaveManifest(extra.manifest);
      const { tabs } = await readSnapshot(services);
      const input = { root, runId: world.runId, ...(!bare && { accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata() }), tabs, ...JSON.parse(JSON.stringify(extra), inFolder(resumeFile)) };
      world.time += 1000;
      const result = known[name](input, { now: world.now(), lockRoot: world.lockRoot, versions });
      world.tick(`${name}: answered`);
      return result;
    },
    // Saves cell by cell, so a run can stop halfway through a save.
    async save({ before = [], updates = [], appends = [] }) {
      for (const update of before) {
        await services.sheet.updateCells([update]);
        world.tick(`saved before ${update.tab}.${update.header}`);
      }
      for (const { tab, record, values } of appends) {
        // A script prints the cells alone.
        await services.sheet.appendRecords(tab, record ? [record] : parseTable(tab, [Object.keys(tabsSpec[tab].columns), values], { version }).records);
        world.tick(`added to ${tab}`);
      }
      for (const update of updates) {
        await services.sheet.updateCells([update]);
        world.tick(`saved ${update.tab}.${update.header}`);
      }
    },
    store: async () => loadStore(await readSnapshot(services), { versions }),
    row: async (applicationId) => (await world.store()).applications.find((a) => a.applicationId === applicationId),
  };
  return world;
}

export async function startRun(world, runId, extra = {}) {
  const started = await world.step('start', { runId, ...extra });
  if (started.ok) {
    world.runId = started.runId;
    await world.save(started);
  }
  return started;
}

export async function stopRun(world) {
  let stopping = await world.step('stop');
  if (stopping.again) {
    await world.save(stopping);
    stopping = await world.step('stop');
  }
  if (!stopping.ok) return stopping;
  await world.save(stopping);
  return world.step('stopped');
}

export async function reconcileRun(world, extra = {}) {
  const planned = await world.step('reconcile', extra);
  if (!planned.ok) return planned;
  await world.save(planned);
  return { ...planned, confirmed: await world.step('reconciled', { search: extra.search ?? { complete: false } }) };
}

// One application from claim to close. `site` is the fake form or mailbox: it
// is called once and returns what was observed.
export async function applyOnce(world, manifest, options = {}) {
  const { site, action = 'submit', begin = {}, between = {} } = options;
  const show = options.show ?? { page: pageOf(manifest) };
  const { applicationId } = manifest;
  const common = { manifest, transport: world.transport, ...begin };
  const giveUp = async (failed) => {
    const aborted = await world.step('abort', { applicationId, reason: failed.reason });
    if (aborted.ok) {
      await world.save(aborted);
      if (!aborted.closed) await world.step('close', { applicationId });
    }
    return { ...failed, aborted };
  };
  const begun = await world.step('begin', common);
  if (!begun.ok) return begun;
  await world.save(begun);
  await between.claimed?.();
  const recorded = await world.step('record', common);
  if (!recorded.ok) return giveUp(recorded);
  await world.save(recorded);
  await between.recorded?.();
  const cleared = await world.step('dispatch', { ...common, ...show, action });
  if (!cleared.ok) return giveUp(cleared);

  world.tick('about to act');
  const outcome = await site(world);
  world.tick('acted');

  const finished = await world.step('finish', { applicationId, outcome });
  if (!finished.ok) return finished;
  await world.save(finished);
  return { ...finished, closed: await world.step('close', { applicationId }) };
}

export const acknowledged = (world) => {
  world.submits += 1;
  return { kind: 'nativeSuccess', acknowledgement: 'Thank you. We received your application for Example Role.' };
};

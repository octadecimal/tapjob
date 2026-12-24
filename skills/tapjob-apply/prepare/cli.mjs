// Reads one preparation step as JSON on standard input and prints the result.
// It writes only local files under proof/<applicationId>/. The caller writes
// `append` then `update` to the Sheet and reads them back. See prepare.md.
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../shared/lib/digest.mjs';
import { TapjobError } from '../../shared/lib/schema.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { assemblePages, encodeRecord, parseTable } from '../../shared/lib/table.mjs';
import { isUuid } from '../../shared/lib/values.mjs';
import { checkSheet, checkWriter, holdsLock } from '../../shared/lib/writer.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { renderLetter } from './letter.mjs';
import { groupQuestions, prepare } from './prepare.mjs';

const answerOf = (status, reasons = []) => ({ status, reasons, actions: [], report: [], append: [], update: [] });

const read = (snapshot, tab) => {
  const entry = snapshot.tabs[tab];
  return parseTable(tab, entry.pages ? assemblePages(tab, entry.pages) : entry.values);
};
const header = (snapshot, tab) => (snapshot.tabs[tab].pages?.[0] ?? snapshot.tabs[tab]).values[0];

const write = (path, data) => {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
};

export async function step(input) {
  try {
    const { project, applicationId, runId, interpretsInput = false } = input;
    const binding = JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
    const store = loadStore(input);
    const writer = checkWriter(binding, store.profile);
    if (!writer.ok) return answerOf('refused', [writer.reason]);
    const sheet = checkSheet(binding, input.file, store.profile.mailbox);
    if (!sheet.ok) return answerOf('refused', [sheet.reason]);
    if (!holdsLock(store.profile, { deviceId: binding.deviceId, runId })) return answerOf('refused', ['This run does not hold the lock.']);
    // The ID names a folder, so it must be one of the Sheet's.
    if (!isUuid(applicationId) || !store.applications.some((a) => a.applicationId === applicationId)) return answerOf('refused', ['No such application.']);
    const { resumeFile } = binding;
    if (typeof resumeFile !== 'string' || !resumeFile || isAbsolute(resumeFile) || resumeFile.split(/[\\/]/).includes('..')) {
      return answerOf('refused', ['The résumé must be a file in this project.']);
    }

    if (!Number.isInteger(input.round) || input.round < 1) return answerOf('refused', ['Count the rounds from 1.']);

    const folder = `proof/${applicationId}/`;
    for (const name of ['manifest.json', 'email.json']) rmSync(join(project, folder, name), { force: true });

    const digest = sha256(readFileSync(join(project, resumeFile)));
    const files = { resume: { path: resumeFile, digest } };
    let failed;
    if (typeof input.letterText === 'string') {
      try {
        files.letter = await renderLetter({ text: input.letterText, project, folder });
      } catch (error) {
        failed = error.message;
      }
    }
    const result = prepare({ ...input, store, files, noLetter: failed ?? input.noLetter, now: input.now ?? new Date().toISOString() });

    const answers = result.save.answers;
    const append = answers.length ? [{ tab: 'Answers', records: answers }] : [];
    const rows = answers.map((a) => encodeRecord('Answers', a, header(input, 'Answers'), { interpretsInput }));
    const update = result.changes ? cellUpdates('Applications', read(input, 'Applications'), applicationId, result.changes, { interpretsInput }) : [];
    if (result.status === 'prepared') {
      mkdirSync(join(project, folder), { recursive: true });
      if (result.email) write(join(project, folder, 'email.json'), JSON.stringify(result.email, null, 2));
      write(join(project, folder, 'manifest.json'), JSON.stringify(result.manifest, null, 2));
    }
    const applications = store.applications.map((a) => (a.applicationId === applicationId ? { ...a, ...result.changes } : a));
    const questions = groupQuestions({ ...store, answers: [...store.answers, ...answers], applications });
    return { ...answerOf(result.status, result.reasons), actions: result.actions, report: result.report, append, rows, update, manifest: result.manifest, email: result.email, questions };
  } catch (error) {
    if (error instanceof TapjobError) return answerOf('refused', [error.message]);
    // Other messages can quote private values.
    return answerOf('refused', ['A required file or field is missing or unreadable.']);
  }
}

async function main() {
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    // Reported below.
  }
  const result = await step(input ?? {});
  process.stdout.write(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'refused' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

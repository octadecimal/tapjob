// Reads one preparation step as JSON on standard input and prints the result.
// It writes only local files under proof/<applicationId>/. The caller writes
// `append` then `update` to the Sheet and reads them back. See prepare.md.
import { readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdLocks, lacks, proven } from '../../shared/lib/context.mjs';
import { sha256 } from '../../shared/lib/digest.mjs';
import { TapjobError } from '../../shared/lib/schema.mjs';
import { contained, LINKED, readProof } from '../../shared/lib/proof.mjs';
import { knownUploads, saveUploads, uploadSeen, withReading } from '../../shared/lib/resume-upload.mjs';
import { givenFiles, saveGiven, withGiven, withLines } from '../../shared/lib/uploads.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { assemblePages, encodeRecord, parseTable } from '../../shared/lib/table.mjs';
import { isUuid } from '../../shared/lib/values.mjs';
import { checkAccount, checkSheet, checkWriter } from '../../shared/lib/writer.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { renderLetter } from './letter.mjs';
import { groupQuestions, OPEN_STATES, prepare } from './prepare.mjs';

const answerOf = (status, reasons = [], missing = undefined) => ({ status, reasons, ...(missing && { missing }), actions: [], report: [], append: [], update: [] });
const refusal = ({ reason, missing }) => answerOf('refused', [reason], missing);

const read = (snapshot, tab) => parseTable(tab, assemblePages(tab, snapshot.tabs[tab].pages));
const header = (snapshot, tab) => snapshot.tabs[tab].pages[0].values[0];

const write = (path, data) => {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
};

const NEEDS = ['project', 'tabs', 'accounts', 'file', 'applicationId', 'runId', 'posting', 'posting.url', 'posting.title', 'round'];

// What the reading of the form and the posting must say. "Not checked" is an
// answer. Nothing at all is not, and is never taken for one.
const READ = {
  web: ['form', 'form.url', 'form.fields', 'form.captcha', 'form.allSectionsChecked', 'form.unreadable', 'form.completeForm', 'form.mentionsResume'],
  email: ['email', 'email.requestedByPosting', 'email.recipients'],
};

const bindingOf = (project) => JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));

// Setup need not be finished here: the lock already says so.
function problem(input) {
  let binding;
  try { binding = bindingOf(input.project); } catch { /* the step says so once nothing is missing */ }
  return proven(input, binding, { setup: false });
}

export async function step(input) {
  const result = await run(input);
  const found = result.missing && problem(input);
  return found ? refusal(found.refusal) : result;
}

async function run(input) {
  try {
    const gap = lacks(input, NEEDS);
    if (gap) return refusal(gap);
    const { project, applicationId, runId, interpretsInput = false } = input;
    const binding = bindingOf(project);
    const store = loadStore(input);
    const writer = checkWriter(binding, store.profile);
    if (!writer.ok) return answerOf('refused', [writer.reason]);
    for (const check of [checkAccount(store.profile.mailbox, input.accounts), checkSheet(binding, input.file, store.profile.mailbox)]) if (!check.ok) return refusal(check);
    const now = input.now ?? new Date().toISOString();
    const holds = holdLocks({ profile: store.profile, owner: { deviceId: binding.deviceId, runId }, sheetId: binding.sheetId }, { now });
    if (!holds.ok) return answerOf('refused', [holds.reason]);
    // The ID names a folder, so it must be one of the Sheet's.
    if (!isUuid(applicationId) || !store.applications.some((a) => a.applicationId === applicationId)) return answerOf('refused', ['No such application.']);
    const { resumeFile } = binding;
    // Setup saves the full path of the file the person chose.
    if (typeof resumeFile !== 'string' || !isAbsolute(resumeFile) || !statSync(resumeFile, { throwIfNoEntry: false })?.isFile()) {
      return answerOf('refused', ['The résumé file named in the binding cannot be read. Run tapjob-setup again.']);
    }

    if (!Number.isInteger(input.round) || input.round < 1) return answerOf('refused', ['Count the rounds from 1.']);

    const folder = `proof/${applicationId}/`;
    if (!contained(project, applicationId)) return answerOf('refused', [LINKED]);
    // The manifest of an attempt already made is part of its record.
    if (readProof(project, applicationId).exists) return answerOf('refused', ['An attempt was already made here. Settle it with tapjob-track instead.']);
    const { state } = store.applications.find((a) => a.applicationId === applicationId);
    if (!OPEN_STATES.includes(state)) return answerOf('refused', [`A ${state} application is not prepared again.`]);

    const unread = lacks(input, ['channel', ...(READ[input.channel] ?? [])]);
    if (unread) return refusal(unread);

    const files = { resume: { path: resumeFile, digest: sha256(readFileSync(resumeFile)) } };
    const known = knownUploads(project, store.applications, applicationId);
    const uploads = withReading(known, Array.isArray(input.form?.fields) ? input.form.fields : []);
    const noted = givenFiles(project, applicationId);
    const given = withLines(noted, input.form);
    const decide = (letter, noLetter) => prepare({ ...input, given, store, files: { ...files, ...(letter && { letter }) }, noLetter, now, resumeSeen: uploadSeen(uploads) });
    // Decide on the draft first, so no letter is rendered for a call that is
    // refused or a letter that is not permitted or accepted.
    const text = input.letterText;
    const draft = typeof text === 'string'
      ? { text, path: `${folder}letter.pdf`, textPath: `${folder}letter.txt`, digest: '0'.repeat(64) } : undefined;
    let result = decide(draft, input.noLetter);
    // A refused call changes nothing.
    if (result.status === 'refused') return { ...answerOf('refused', result.reasons), rows: [], questions: [] };
    // This preparation goes ahead. Wherever it stops, what it saw is kept and
    // the last one is over.
    try {
      if (result.formRead && (uploadSeen(uploads) || uploadSeen(known))) saveUploads(project, applicationId, uploads, now);
    } finally {
      for (const name of ['manifest.json', 'email.json']) rmSync(join(project, folder, name), { force: true });
    }
    if (result.status === 'letter') return { ...answerOf('letter', result.reasons), rows: [], questions: [] };

    if (result.usesLetter) {
      try {
        result = decide(await renderLetter({ text, project, folder }));
      } catch (error) {
        result = decide(undefined, error.message);
      }
    }

    // Noted before anything is attached: what may have been attached is never given again.
    if (result.actions.some(({ op }) => op === 'upload')) saveGiven(project, applicationId, withGiven(given, result.actions, input.form, now));
    else if (given !== noted) saveGiven(project, applicationId, given);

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
    if (error instanceof TapjobError) return refusal({ reason: error.message, missing: error.missing });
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

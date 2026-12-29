// Reads one preparation step as JSON on standard input and prints the result.
// It writes only local files under proof/<applicationId>/. The caller writes
// `append` then `update` to the Sheet and reads them back. See prepare.md.
import { readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alsoFile, claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { keepSave, retirePendingSave } from '../../shared/lib/claude-saves.mjs';
import { checkIdentity, copyFolderFault, forget, hasPendingLedger, holdLocks, lacks, LEDGER_PENDING_REASON, needsFull, proven, readsFor, remember } from '../../shared/lib/context.mjs';
import { sha256 } from '../../shared/lib/digest.mjs';
import { isFullPath, isLockBlock, lockErrorReason, resolveLockRoot } from '../../shared/lib/local-lock.mjs';
import { SCHEMA_VERSION, SCHEMA_VERSIONS, TapjobError, WORK_TABS } from '../../shared/lib/schema.mjs';
import { MANUAL_CONFIRMATION_PENDING, pendingManualConfirmations } from '../../shared/lib/evidence.mjs';
import { planReadableUpdates } from '../../shared/lib/readable-status.mjs';
import { contained, LINKED, readProof, USED } from '../../shared/lib/proof.mjs';
import { knownUploads, saveUploads, uploadSeen, withReading } from '../../shared/lib/resume-upload.mjs';
import { givenFiles, saveGiven, withGiven, withLines } from '../../shared/lib/uploads.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { assemblePages, encodeRecord, parseTable } from '../../shared/lib/table.mjs';
import { isUuid } from '../../shared/lib/values.mjs';
import { checkWriter } from '../../shared/lib/writer.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { renderLetter } from './letter.mjs';
import { groupQuestions, OPEN_STATES, prepare } from './prepare.mjs';

const answerOf = (status, reasons = [], missing = undefined) => ({ status, reasons, ...(missing && { missing }), actions: [], report: [], append: [], rows: [], update: [] });
const refusal = ({ reason, missing }) => answerOf('refused', [reason], missing);

const read = (snapshot, tab, version = SCHEMA_VERSION) => parseTable(tab, assemblePages(tab, snapshot.tabs[tab].pages), { version });
const header = (snapshot, tab) => snapshot.tabs[tab].pages[0].values[0];

const write = (path, data) => {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
};

// What of `report` is printed. How each field was filled is told once, when nothing more
// is to be done, and is all in proof/<applicationId>/report.txt: there alone when a saved
// answer went to the same question as it is. What the agent has to look into is told at once.
const FILLED = /^(Optional and left blank|Left blank, as you chose): |: (saved answer|link from your setup|chose) /;
const UNCHANGED = /: (saved answer|link from your setup) "[^"]*"$/;
function told(report, { path, last }) {
  if (!last) return { report: report.filter((line) => !FILLED.test(line)) };
  if (!report.length) return { report };
  write(path, `${report.join('\n')}\n`);
  const shown = report.filter((line) => !UNCHANGED.test(line));
  return { first: 'Before anything else, write each line of `report` to the person, and a link to `reportFile`.', report: shown, reportFile: path, ...(shown.length < report.length && { onlyInFile: report.length - shown.length }) };
}

const NEEDS = ['applicationId', 'runId', 'posting', 'posting.url', 'posting.title', 'round'];

// What the reading of the form and the posting must say. "Not checked" is an
// answer. Nothing at all is not, and is never taken for one.
const READ = {
  web: ['form', 'form.url', 'form.fields', 'form.captcha', 'form.allSectionsChecked', 'form.unreadable', 'form.completeForm', 'form.mentionsResume'],
  email: ['email', 'email.requestedByPosting', 'email.recipients'],
};

// Any other path would be looked up from the current folder.
const bindingOf = (project) => {
  if (!isFullPath(project)) throw new Error('Not a full path.');
  return JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
};

// Setup need not be finished here: the lock already says so.
function problem(input, versions = SCHEMA_VERSIONS) {
  let binding;
  try { binding = bindingOf(input.project); } catch { /* the step says so once nothing is missing */ }
  return proven(input, binding, { setup: false, versions });
}

export async function step(given, { session, lockRoot, versions = SCHEMA_VERSIONS, onRead = () => {} } = {}) {
  const copyFault = copyFolderFault({ project: given?.project, root: given?.root, binding: given?.binding });
  if (copyFault) return answerOf('refused', [copyFault]);
  const resolved = resolveLockRoot(given?.project, { explicit: lockRoot });
  retirePendingSave(resolved.project, session);
  const hasBinding = () => {
    try { return Boolean(typeof given?.project === 'string' && bindingOf(given.project)); } catch { return false; }
  };
  if (isLockBlock(resolved) || (!resolved.ok && hasBinding())) {
    return answerOf('refused', [resolved.reason]);
  }
  const root = resolved.ok ? resolved.lockRoot : undefined;
  const project = resolved.project ?? given?.project;
  const at = { root: given?.project, runId: given?.runId };
  const env = { now: new Date().toISOString(), lockRoot: root };
  const between = resolved.ok && Boolean(session) && !needsFull({ ...given, ...at }, env);
  const ended = (told) => {
    if (resolved.ok && session) forget(at, env, { mailbox: false });
    return between ? alsoFile(told) : told;
  };
  const { input, refusal: unread, taken } = resolved.ok
    ? takeRead(given, { session, lockRoot: root }, { project })
    : { input: given };
  if (unread) return refusal(ended(unread));
  onRead(taken);
  const result = await run(input, { session, lockRoot: root, versions });
  const found = result.missing && problem(input, versions);
  if (resolved.ok && result.status === 'refused' && (found || !result.missing)) forget({ ...input, root: input.project }, env);
  if (found) return refusal(found.refusal);
  if (!session || !result.missing) return result;
  const told = ended(forClaude({ reason: result.reasons[0], missing: result.missing }, input));
  return { ...result, reasons: [told.reason], missing: told.missing };
}

async function run(input, { session, lockRoot, versions = SCHEMA_VERSIONS }) {
  try {
    // How old a full check is goes by this machine's clock alone.
    const env = { now: new Date().toISOString(), lockRoot };
    const reading = { ...input, root: input.project };
    const gap = lacks(input, ['project', ...readsFor(reading, env), ...NEEDS]);
    if (gap) return refusal(gap);
    if (!lockRoot) return answerOf('refused', [resolveLockRoot(input.project).reason]);
    const { project, applicationId, runId, interpretsInput = false } = input;
    const binding = bindingOf(project);
    const store = loadStore(input, { tabs: WORK_TABS, versions });
    const version = store.profile.schemaVersion ?? SCHEMA_VERSION;
    const writer = checkWriter(binding, store.profile);
    if (!writer.ok) return answerOf('refused', [writer.reason]);
    const identity = checkIdentity(reading, { binding, profile: store.profile }, env);
    if (!identity.ok) return refusal(identity);
    const now = input.now ?? env.now;
    const holds = holdLocks({ profile: store.profile, owner: { deviceId: binding.deviceId, runId }, sheetId: binding.sheetId }, { now, lockRoot });
    if (!holds.ok) return answerOf('refused', [holds.reason]);
    if (version === 2 && hasPendingLedger(project, runId, session)) {
      return { ...answerOf('refused', [LEDGER_PENDING_REASON]), code: 'LEDGER_PENDING' };
    }
    if (pendingManualConfirmations(store).length) return { ...answerOf('refused', [MANUAL_CONFIRMATION_PENDING]), reconcile: true };
    if (identity.full) remember({ root: project, binding, profile: store.profile, now: env.now }, runId, { now, lockRoot });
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
    // Between full checks, the account is the one the last of them found.
    const accounts = identity.full ? input.accounts : [store.profile.mailbox];
    const decide = (letter, noLetter) => prepare({ ...input, session, accounts, given, store, files: { ...files, ...(letter && { letter }) }, noLetter, now, resumeSeen: uploadSeen(uploads) });
    // Decide on the draft first, so no letter is rendered for a call that is
    // refused or a letter that is not permitted or accepted.
    const text = input.letterText;
    const draft = typeof text === 'string'
      ? { text, path: `${folder}letter.pdf`, textPath: `${folder}letter.txt`, digest: '0'.repeat(64) } : undefined;
    let result = decide(draft, input.noLetter);
    // A refused call changes nothing.
    if (result.status === 'refused') return { ...answerOf('refused', result.reasons), questions: [] };
    // This preparation goes ahead. Wherever it stops, what it saw is kept and
    // the last one is over.
    try {
      if (result.formRead && (uploadSeen(uploads) || uploadSeen(known))) saveUploads(project, applicationId, uploads, now);
    } finally {
      for (const name of ['manifest.json', 'email.json', 'report.txt', USED]) rmSync(join(project, folder, name), { force: true });
    }
    if (result.status === 'letter') return { ...answerOf('letter', result.reasons), questions: [] };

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
    const rows = answers.map((a) => encodeRecord('Answers', a, header(input, 'Answers'), { interpretsInput, version }));
    const appUpdate = result.changes ? cellUpdates('Applications', read(input, 'Applications', version), applicationId, result.changes, { interpretsInput, version }) : [];
    const applications = store.applications.map((a) => (a.applicationId === applicationId ? { ...a, ...result.changes } : a));
    const afterStore = { ...store, answers: [...store.answers, ...answers], applications };
    const jobsTable = version === 2 ? read(input, 'Jobs', version) : null;
    const readable = planReadableUpdates(store, afterStore, (tab, id, changes) => cellUpdates(tab, jobsTable, id, changes, { interpretsInput, version }));
    const update = [...appUpdate, ...readable.after];
    const last = ['prepared', 'parked'].includes(result.status) && !result.actions.length;
    if (last) {
      mkdirSync(join(project, folder), { recursive: true });
      write(join(project, folder, USED), JSON.stringify(result.shown));
    }
    if (result.status === 'prepared') {
      if (result.email) write(join(project, folder, 'email.json'), JSON.stringify(result.email, null, 2));
      write(join(project, folder, 'manifest.json'), JSON.stringify(result.manifest, null, 2));
    }
    const questions = groupQuestions(afterStore);
    return { ...answerOf(result.status, result.reasons), actions: result.actions, ...told(result.report, { path: join(project, folder, 'report.txt'), last }), ...(readable.before.length && { before: readable.before }), append, rows, update, manifest: result.manifest, email: result.email, questions };
  } catch (error) {
    if (error instanceof TapjobError) return refusal({ reason: error.message, missing: error.missing });
    const lockReason = lockErrorReason(error);
    if (lockReason) return answerOf('refused', [lockReason]);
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
  const session = claudeSession();
  const earlyCopy = copyFolderFault(input);
  if (earlyCopy) {
    process.stdout.write(JSON.stringify(answerOf('refused', [earlyCopy])));
    process.exitCode = 2;
    return;
  }
  const resolved = resolveLockRoot(input?.project);
  const lockRoot = resolved.ok ? resolved.lockRoot : undefined;
  let taken;
  // `rows` holds the same answers, ready to save, and the manifest is in its file.
  const { append, manifest, ...result } = await step(input ?? {}, { session, lockRoot, onRead: (read) => { taken = read; } });
  const { rows, update, before, ...answer } = result;
  const asked = { ...(before?.length && { before }), appends: rows.length ? [{ tab: 'Answers', rows }] : [], updates: update };
  let shown = result;
  if (taken) {
    try {
      shown = keepSave(answer, asked, { session, project: resolved.project ?? input.project, taken, step: 'prepare', lockRoot });
    } catch (error) {
      shown = answerOf('refused', [lockErrorReason(error) ?? 'A required file or field is missing or unreadable.']);
    }
  }
  process.stdout.write(JSON.stringify(shown));
  process.exitCode = shown.status === 'refused' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

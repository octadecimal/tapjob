// Turns a snapshot of the Sheet into the status screen. It reads standard input
// and prints Markdown, or JSON that names what is `missing` from its input. It opens no file of records, writes nothing and opens no
// connection.
//
// Input: { view?: "summary" | "needs", now?, binding, accounts: [address],
//          file: as in ../../shared/lib/sheet-file.mjs, tabs: { <Tab>: ... } }
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { missingInput, SCHEMA_VERSIONS, TapjobError } from '../../shared/lib/schema.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { isLockBlock, lockErrorReason, NO_ROOT_REASON, resolveLockRoot, standingLock } from '../../shared/lib/local-lock.mjs';
import { claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { retirePendingSave } from '../../shared/lib/claude-saves.mjs';
import { copyBindingFault, proven, readBinding } from '../../shared/lib/context.mjs';
import { askedBy, countItems, doneItems, jobStates, needsTable, nextSteps } from '../../shared/lib/job-state.mjs';
import { historyCovered, onlyMailGap } from '../../shared/lib/history.mjs';
import { describeHistoryQuestion, describeSiteWarnings, notWholeJobs, v2HistoryQuestions } from '../../shared/lib/history-events.mjs';
import { checkWriter, checkAccount, checkSheet, checkSheetFile, describeLock } from '../../shared/lib/writer.mjs';
import { isOpen } from '../../shared/lib/questions.mjs';
import { renderScreen, external, screenTime, savedZone } from '../../shared/lib/render.mjs';

const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
const AGAIN = 'Say “what’s my status?” again';

function blocked(now, reason, actions, timeZone) {
  return { blocked: true, text: renderScreen({ skill: 'Status', time: screenTime(now, timeZone), items: ['! Status is not available', reason, 'Nothing was counted or changed'], actions }) };
}

// For the caller to add and run again. The person is not told, unless something
// is wrong already.
function lacking(input, now, timeZone, { ok, reason, missing }, versions = SCHEMA_VERSIONS) {
  const found = proven(input, input?.binding, { writer: false, setup: false, tabs: TABS_READ, versions });
  if (found) return refused(now, found, timeZone);
  return { blocked: true, missing, text: `${JSON.stringify({ ok, reason, missing })}\n` };
}

function setupScreen(now, timeZone) {
  return {
    blocked: false,
    text: renderScreen({
      skill: 'Status', time: screenTime(now, timeZone), items: ['! Setup is not finished', 'No applications can run until it is'],
      actions: ['Say “set up Tapjob” to finish setup.', `${AGAIN} after that.`],
    }),
  };
}

const jobName = ({ job }) => [job.employer, job.title].filter(Boolean).map((v) => external(v, 60)).join(' · ');

// isBehind: something a run wanted saved is not in the Sheet.
function screen(store, input, now, lockRoot, isBehind) {
  const { profile } = store;
  // The local record of an attempt is not read here: only the Sheet says where it was made.
  const states = jobStates(store, store.jobs, { now, here: (row) => row.proofDevice === input.binding.deviceId });
  const { entries } = states;
  const needing = entries.filter((e) => e.needs.length);
  const unsure = entries.filter((e) => e.label === 'Uncertain');
  const twice = entries.filter((e) => e.conflict);
  const allBroken = profile.schemaVersion === 2 ? notWholeJobs(store) : [];
  const offListBroken = allBroken.filter((j) => !needing.some((e) => e.job.jobId === j.jobId && e.held?.ask?.some((a) => a.jobId === j.jobId && a.repair)));
  const covered = historyCovered(profile);
  // One whose run ended itself here holds nothing up.
  const lock = describeLock(standingLock(profile, input.binding.sheetId, { root: lockRoot }), { now });
  const writer = profile.writerDevice ? checkWriter(input.binding, profile) : { ok: true };
  const running = (row) => lock.state === 'active' && row.state === 'submitting' && row.runId === profile.lock.run;
  const steps = nextSteps(entries.filter((e) => !(e.label === 'Uncertain' && running(e.row))));
  const needsView = input.view === 'needs';

  const items = [];
  if (isBehind) items.push('! The last save did not arrive in the Sheet, so this may be out of date');
  if (!profile.setupComplete) items.push('! Setup is not finished');
  if (lock.state === 'active') items.push(`Run in progress · last activity ${lock.minutes} ${plural(lock.minutes, 'minute')} ago`);
  if (lock.state === 'stale') items.push(`Run lock · no activity for ${lock.minutes} minutes · someone needs to check that run has stopped`);
  if (!writer.ok) items.push(`This machine can only read · ${writer.reason.replace(/\.$/, '')}`);
  if (twice.length) items.push(`More than one attempt on record · ${twice.length} ${plural(twice.length, 'job')} · check before anything else`);
  if (!needsView) {
    items.push(...countItems(states));
    const flagged = entries.filter((e) => !['Needs you', 'Skipped'].includes(e.label) && e.row?.blockers.length).length;
    if (flagged) items.push(`Also flagged · ${flagged} with a blocker still recorded`);
  }
  items.push(...doneItems(entries));
  if (!store.jobs.length) items.push('No jobs saved yet');
  else if (!covered) items.push('Earlier applications not confirmed · new job counts are provisional');
  if (allBroken.length) items.push(`History records need review · ${allBroken.length} ${plural(allBroken.length, 'job')}`);
  const linked = askedBy(store, entries);
  const unlinked = store.answers.filter((a) => !linked.has(a.answerId) && isOpen(store.answers, a)).length;
  if (unlinked) items.push(`Other unanswered questions · ${unlinked}`);
  if (needsView && !needing.length && !unsure.length && !twice.length && !allBroken.length) items.push('Nothing needs you right now');

  const brokenShown = needsView ? offListBroken : allBroken;
  const brokenRows = brokenShown.map((job) => {
    const q = describeHistoryQuestion(store, job, { now });
    const name = [external(q.employer, 60), external(q.role, 60), external(q.date, 10)].filter(Boolean).join(' · ') || 'Earlier application';
    const warnings = describeSiteWarnings(q.siteWarnings);
    const detail = [q.issue, warnings].filter(Boolean).join('; ');
    return [name, `History records need review: ${detail}. Say what happened.`];
  });
  const tables = [
    {
      headers: ['More than one attempt', 'Shown as'],
      rows: twice.filter((e) => e.label !== 'Uncertain').map((e) => [jobName(e), e.label]),
    },
    ...(brokenRows.length ? [{ headers: ['History needing review', 'What is needed'], rows: brokenRows }] : []),
    needsView
      ? { headers: ['Job', 'What is needed'], rows: needing.map((e) => [jobName(e), [e.needs.join(', '), e.next].filter(Boolean).join(' · ')]) }
      : needsTable(entries),
    {
      headers: ['Uncertain', 'What is known'],
      rows: unsure.map((e) => [jobName(e), e.conflict ? 'More than one attempt is on record. Check before anything else.'
        : running(e.row) ? 'The run in progress has not reported a result.' : 'No proof either way. It will not be sent again.']),
    },
  ];

  const actions = [];
  // able: this machine can write now. free: it may also act on applications.
  const able = writer.ok && lock.state === 'free';
  const free = able && profile.setupComplete && covered && !twice.length && !allBroken.length;
  if (!profile.setupComplete && able) actions.push('Say “set up Tapjob” to finish setup.');
  if (able && profile.setupComplete && (!covered || allBroken.length) && store.jobs.length) actions.push(!covered && onlyMailGap(profile) && v2HistoryQuestions(store).length === 0
    ? 'Say “finish my history check”, so these jobs can be approved.'
    : 'Say “find jobs” to confirm your earlier applications.');
  if (twice.length) actions.push('Check your email or the employer’s site for each job with more than one attempt.');
  if (lock.state === 'stale' && writer.ok) actions.push('Make sure the earlier run is closed, then say “set up Tapjob” to clear its lock.');
  if (lock.state === 'active') actions.push(`${AGAIN} when the run has finished.`);
  if (free) actions.push(...steps.rest);
  if (able) actions.push(...steps.receipts);
  if (!needsView) actions.push(...steps.needs);
  if (free) actions.push(...steps.ready);
  if (!writer.ok) actions.push('Continue applications on the machine that is set up as the writer.');
  if (able && profile.setupComplete && (!store.jobs.length || covered)) actions.push(...steps.find);
  if (needsView) actions.push('Say “what’s my status?” for the full counts.');
  if (actions.length < 2 && lock.state !== 'active') actions.push(`${AGAIN} at any time.`);

  return { blocked: false, text: renderScreen({ skill: 'Status', time: screenTime(now, profile.timeZone), items, tables, actions: actions.slice(0, 4) }) };
}

const FIX_SHEET = ['Ask whoever set up Tapjob to look at the Sheet while nothing is running.', `${AGAIN} once it is fixed.`];
const FAILURES = {
  CHANGED_READ: [`${AGAIN} in a moment.`, 'If it repeats, stop editing the Sheet meanwhile.'],
  SCHEMA_VERSION: ['Ask whoever set up Tapjob to update it on this machine.', `${AGAIN} after the update.`],
};

const TABS_READ = ['Profile', 'Answers', 'Jobs', 'Applications'];

function refused(now, { about, refusal }, timeZone) {
  const actions = about === 'account' ? ['Connect only the Gmail and Drive account used for setup.', `${AGAIN} after that.`] : FAILURES[refusal.code] ?? FIX_SHEET;
  return blocked(now, external(refusal.reason.replace(/\.$/, ''), 400), actions, timeZone);
}

const NO_ROOT = () => missingInput(['root'], NO_ROOT_REASON);

// project: the data project, from which Claude Code takes the binding and the rows.
export function statusScreen(given, { session, project, lockRoot, versions = SCHEMA_VERSIONS } = {}) {
  const now = given?.now ?? new Date().toISOString();
  const where = typeof given?.root === 'string' ? given.root : project;
  const resolved = resolveLockRoot(where, { explicit: lockRoot });
  retirePendingSave(resolved.project, session);
  if (isLockBlock(resolved)) return blocked(now, resolved.reason.replace(/\.$/, ''), FIX_SHEET);
  const locksRoot = resolved.ok ? resolved.lockRoot : undefined;
  if (session && !locksRoot) return lacking(given, now, undefined, NO_ROOT(), versions);
  const { input, refusal, taken } = resolved.ok
    ? takeRead(given, { session, now, lockRoot: locksRoot }, { project: resolved.project ?? where, partial: true, bound: true, look: true })
    : { input: given };
  if (refusal?.missing) return { blocked: true, missing: refusal.missing, text: `${JSON.stringify(refusal)}\n` };
  if (refusal) return blocked(now, external(refusal.reason.replace(/\.$/, ''), 400), [`${AGAIN} in a new session.`]);
  if (session && !input?.tabs && !input?.binding) return blocked(now, NO_SHEET, FIRST);
  const localBinding = resolved.ok && (resolved.project ?? where) ? readBinding(resolved.project ?? where, { allowCopy: true }).binding : undefined;
  const copyFault = copyBindingFault(input?.binding) ?? copyBindingFault(localBinding);
  if (copyFault) return blocked(now, copyFault.replace(/\.$/, ''), ['Use the Sheet update command in this folder, or open your main Tapjob project folder.'], savedZone(input?.tabs));
  const result = stateOf(input, now, locksRoot, taken?.left?.length > 0, versions);
  if (!session || !result.missing) return result;
  const told = forClaude({ ok: false, reason: '', missing: result.missing }, input);
  return { blocked: true, missing: told.missing, text: `${JSON.stringify(told)}\n` };
}
const NO_SHEET = 'Tapjob is not set up on this machine, so no Sheet is bound';
const FIRST = ['Say “set up Tapjob” to bind your Sheet.', `${AGAIN} after that.`];

function stateOf(input, now, lockRoot, isBehind, versions = SCHEMA_VERSIONS) {
  if (!input?.tabs) return lacking(input, now, undefined, missingInput(['tabs']), versions);
  const timeZone = savedZone(input.tabs);
  if (!input.binding) return blocked(now, NO_SHEET, FIRST, timeZone);
  try {
    const { profile } = loadStore(input, { tabs: ['Profile'], versions });
    if (profile.mailbox) {
      const account = checkAccount(profile.mailbox, input.accounts ?? []);
      if (account.missing) return lacking(input, now, timeZone, account, versions);
      if (!account.ok) return refused(now, { about: 'account', refusal: account }, timeZone);
    }
    const sheet = profile.mailbox ? checkSheet(input.binding, input.file, profile.mailbox) : checkSheetFile(input.binding, input.file);
    if (sheet.missing) return lacking(input, now, timeZone, sheet, versions);
    if (!sheet.ok) return refused(now, { about: 'sheet', refusal: sheet }, timeZone);
    if (profile.profileId && input.binding.profileId !== profile.profileId) return blocked(now, 'This machine is bound to another profile', FIX_SHEET, timeZone);
    if (!profile.mailbox && !profile.setupComplete) return setupScreen(now, timeZone);
    let store;
    try {
      store = loadStore(input, { tabs: TABS_READ, versions });
    } catch (error) {
      if (!profile.setupComplete && ['HEADERS', 'INCOMPLETE_READ', 'CHANGED_READ'].includes(error.code)) return setupScreen(now, timeZone);
      throw error;
    }
    if (!lockRoot) return lacking(input, now, timeZone, NO_ROOT(), versions);
    return screen(store, input, now, lockRoot, isBehind);
  } catch (error) {
    const lockReason = lockErrorReason(error);
    if (lockReason) return blocked(now, lockReason.replace(/\.$/, ''), FIX_SHEET, timeZone);
    if (!(error instanceof TapjobError)) throw error;
    if (error.missing) return lacking(input, now, timeZone, { ok: false, reason: error.message, missing: error.missing }, versions);
    return refused(now, { about: 'tabs', refusal: { reason: error.message, code: error.code } }, timeZone);
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const result = statusScreen(input, { session: claudeSession() });
  process.stdout.write(result.text);
  process.exitCode = result.blocked ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

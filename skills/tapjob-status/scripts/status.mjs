// Turns a snapshot of the Sheet into the status screen. It reads standard input
// and prints Markdown, or JSON that names what is `missing` from its input. It opens no file of records, writes nothing and opens no
// connection.
//
// Input: { view?: "summary" | "needs", now?, binding, accounts: [address],
//          file: as in ../../shared/lib/sheet-file.mjs, tabs: { <Tab>: ... } }
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { missingInput, TapjobError } from '../../shared/lib/schema.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { proven } from '../../shared/lib/context.mjs';
import { BLOCKER_NAMES, HANDOFF_WAITS, LABELS, NEVER_DISPATCHED, closedItems, closedUnsent, currentAttempt, displayState } from '../../shared/lib/states.mjs';
import { historyCovered } from '../../shared/lib/history.mjs';
import { checkWriter, checkAccount, checkSheet, checkSheetFile, describeLock } from '../../shared/lib/writer.mjs';
import { isOpen, judge, needed } from '../../shared/lib/questions.mjs';
import { renderScreen, external, screenTime, savedZone } from '../../shared/lib/render.mjs';

const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
const AGAIN = 'Say “what’s my status?” again';

function blocked(now, reason, actions, timeZone) {
  return { blocked: true, text: renderScreen({ skill: 'Status', time: screenTime(now, timeZone), items: ['! Status is not available', reason, 'Nothing was counted or changed'], actions }) };
}

// For the caller to add and run again. The person is not told, unless something
// is wrong already.
function lacking(input, now, timeZone, { ok, reason, missing }) {
  const found = proven(input, input?.binding, { writer: false, setup: false, tabs: TABS_READ });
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

// One entry per job that has something to report.
function collect(store) {
  const entries = [];
  let aside = 0;
  for (const job of store.jobs) {
    const rows = store.applications.filter((a) => a.jobId === job.jobId);
    const { row, conflict } = currentAttempt(rows);
    let label = row && displayState(row, job).label;
    // A cancelled batch ends the authority for whatever was never attempted.
    const open = row && NEVER_DISPATCHED.includes(row.state);
    if (open && store.profile[`batch/${row.batchId}`].cancelledAt) label = 'Skipped';
    if (!row && job.listId) {
      if (job.dismissed) label = job.number === null ? undefined : 'Skipped';
      else if (job.selected && job.verification === 'verified') label = 'Queued';
      else aside += 1;
    }
    if (label) entries.push({ job, row, label, conflict });
  }
  return { entries, aside };
}

const jobName = ({ job }) => [job.employer, job.title].filter(Boolean).map((v) => external(v, 60)).join(' · ');

function needsGroups(store, needing, now) {
  const groups = new Map();
  const add = (name, entry) => {
    if (!groups.has(name)) groups.set(name, new Set());
    groups.get(name).add(entry);
  };
  for (const entry of needing) {
    const needs = needed(store, entry.row, READY, now);
    for (const one of needs) add(BLOCKER_NAMES[one] ?? one, entry);
    if (!needs.length) add('Check the last attempt', entry);
  }
  return [...groups].sort(([a], [b]) => Number(b.startsWith('Question:')) - Number(a.startsWith('Question:')))
    .map(([name, set]) => {
      const employers = [...new Set([...set].map((e) => external(e.job.employer, 40)))];
      const shown = employers.length > 3 ? `${employers.slice(0, 3).join(', ')} and ${employers.length - 3} more` : employers.join(', ');
      return [`${name} · ${shown}`, String(set.size)];
    });
}

const READY = 'Answered, ready to continue';
// What the summary counts for this job. The next step is that of the last blocker,
// so a question says its own.
function needDetail(store, { row }, now) {
  const names = needed(store, row, READY, now).map((one) => BLOCKER_NAMES[one] ?? one);
  const next = names.length && row.blockers.join() === 'question' ? '' : external(row.nextAction);
  return [names.join(', ') || 'Check the last attempt', next].filter(Boolean).join(' · ');
}

function screen(store, input, now) {
  const { profile } = store;
  const { entries, aside } = collect(store);
  const count = (label) => entries.filter((e) => e.label === label).length;
  // Counted as prepared, and still the person's to send.
  const closed = entries.filter((e) => e.row && closedUnsent(e.row, e.job));
  const toSend = entries.filter((e) => e.label === 'Prepared' && e.row?.nextAction === HANDOFF_WAITS).map((e) => ({ ...e, row: { ...e.row, blockers: ['captcha'] } }));
  const needing = [...entries.filter((e) => e.label === 'Needs you'), ...toSend];
  const unsure = entries.filter((e) => e.label === 'Uncertain');
  const ready = count('Queued') + count('Prepared') - toSend.length;
  const twice = entries.filter((e) => e.conflict);
  const covered = historyCovered(profile);
  const lock = describeLock(profile.lock, { now });
  const writer = profile.writerDevice ? checkWriter(input.binding, profile) : { ok: true };
  const running = (row) => lock.state === 'active' && row.state === 'submitting' && row.runId === profile.lock.run;
  const needsView = input.view === 'needs';

  const items = [];
  if (!profile.setupComplete) items.push('! Setup is not finished');
  if (lock.state === 'active') items.push(`Run in progress · last activity ${lock.minutes} ${plural(lock.minutes, 'minute')} ago`);
  if (lock.state === 'stale') items.push(`Run lock · no activity for ${lock.minutes} minutes · someone needs to check that run has stopped`);
  if (!writer.ok) items.push(`This machine can only read · ${writer.reason.replace(/\.$/, '')}`);
  if (twice.length) items.push(`More than one attempt on record · ${twice.length} ${plural(twice.length, 'job')} · check before anything else`);
  if (!needsView) {
    for (const { symbol, label } of LABELS) if (count(label)) items.push(`${symbol} ${label} · ${count(label)}`);
    const flagged = entries.filter((e) => e.label !== 'Needs you' && !closed.includes(e) && e.row?.blockers.length).length;
    if (flagged) items.push(`Also flagged · ${flagged} with a blocker still recorded`);
    if (aside) items.push(`Saved, not queued · ${aside}`);
  }
  items.push(...closedItems(closed.map((e) => e.job)));
  if (!store.jobs.length) items.push('No jobs saved yet');
  else if (!covered) items.push('Earlier applications not confirmed · new job counts are provisional');
  const linked = new Set([...needing, ...closed].filter((e) => e.row.state === 'parked').flatMap((e) => [...e.row.answerIds, ...judge(store, e.row).open.map((one) => one.answer.answerId)]));
  const unlinked = store.answers.filter((a) => !linked.has(a.answerId) && isOpen(store.answers, a)).length;
  if (unlinked) items.push(`Other unanswered questions · ${unlinked}`);
  if (needsView && !needing.length && !unsure.length && !twice.length) items.push('Nothing needs you right now');

  const tables = [
    {
      headers: ['More than one attempt', 'Shown as'],
      rows: twice.filter((e) => e.label !== 'Uncertain').map((e) => [jobName(e), e.label]),
    },
    needsView
      ? { headers: ['Job', 'What is needed'], rows: needing.map((e) => [jobName(e), needDetail(store, e, now)]) }
      : { headers: ['What needs you', 'Jobs waiting'], rows: needsGroups(store, needing, now) },
    {
      headers: ['Uncertain', 'What is known'],
      rows: unsure.map((e) => [jobName(e), e.conflict ? 'More than one attempt is on record. Check before anything else.'
        : running(e.row) ? 'The run in progress has not reported a result.' : 'No proof either way. It will not be sent again.']),
    },
  ];

  const actions = [];
  // able: this machine can write now. free: it may also act on applications.
  const able = writer.ok && lock.state === 'free';
  const free = able && profile.setupComplete && covered && !twice.length;
  const toCheck = unsure.filter((e) => !running(e.row)).length;
  if (!profile.setupComplete && able) actions.push('Say “set up Tapjob” to finish setup.');
  if (able && profile.setupComplete && !covered && store.jobs.length) actions.push('Say “find jobs” to confirm your earlier applications.');
  if (twice.length) actions.push('Check your email or the employer’s site for each job with more than one attempt.');
  if (lock.state === 'stale' && writer.ok) actions.push('Make sure the earlier run is closed, then say “set up Tapjob” to clear its lock.');
  if (lock.state === 'active') actions.push(`${AGAIN} when the run has finished.`);
  if (free && needing.length) actions.push('Say “finish the rest” to answer once and continue the jobs that need you.');
  if (able && toCheck) actions.push(`Check your email or the employer’s site for the uncertain ${plural(toCheck, 'application')} and say what you find.`);
  if (!needsView && needing.length) actions.push('Say “show what needs me” to see each job that needs you.');
  if (free && ready) actions.push(`Say “apply to all” to continue with the ${ready} ${plural(ready, 'job')} not yet sent.`);
  if (!writer.ok) actions.push('Continue applications on the machine that is set up as the writer.');
  if (able && profile.setupComplete && (!store.jobs.length || (covered && !needing.length && !ready))) actions.push('Say “find jobs” to look for new openings.');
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

export function statusScreen(input) {
  const now = input?.now ?? new Date().toISOString();
  if (!input?.tabs) return lacking(input, now, undefined, missingInput(['tabs']));
  const timeZone = savedZone(input.tabs);
  if (!input.binding) return blocked(now, 'Tapjob is not set up on this machine, so no Sheet is bound', ['Say “set up Tapjob” to bind your Sheet.', `${AGAIN} after that.`], timeZone);
  try {
    const { profile } = loadStore(input, { tabs: ['Profile'] });
    if (profile.mailbox) {
      const account = checkAccount(profile.mailbox, input.accounts ?? []);
      if (account.missing) return lacking(input, now, timeZone, account);
      if (!account.ok) return refused(now, { about: 'account', refusal: account }, timeZone);
    }
    const sheet = profile.mailbox ? checkSheet(input.binding, input.file, profile.mailbox) : checkSheetFile(input.binding, input.file);
    if (sheet.missing) return lacking(input, now, timeZone, sheet);
    if (!sheet.ok) return refused(now, { about: 'sheet', refusal: sheet }, timeZone);
    if (profile.profileId && input.binding.profileId !== profile.profileId) return blocked(now, 'This machine is bound to another profile', FIX_SHEET, timeZone);
    if (!profile.mailbox && !profile.setupComplete) return setupScreen(now, timeZone);
    let store;
    try {
      store = loadStore(input, { tabs: TABS_READ });
    } catch (error) {
      if (!profile.setupComplete && ['HEADERS', 'INCOMPLETE_READ', 'CHANGED_READ'].includes(error.code)) return setupScreen(now, timeZone);
      throw error;
    }
    return screen(store, input, now);
  } catch (error) {
    if (!(error instanceof TapjobError)) throw error;
    if (error.missing) return lacking(input, now, timeZone, { ok: false, reason: error.message, missing: error.missing });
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
  const result = statusScreen(input);
  process.stdout.write(result.text);
  process.exitCode = result.blocked ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

// One approved batch: "apply to all", what to do next, blocked sites, parking,
// answers, verification mail and the closing screen. Nothing here touches a
// form or sends anything; preparing and acting stay in prepare/ and submit/.
//
// Every step but `report` needs the run that holds the lock and takes a fresh
// read (see ../../shared/steps.md).
import { ANSWERS, historyCovered, openHistory, samePosting, settleHistory, standing, stopsRetry } from '../../shared/lib/history.mjs';
import { BLOCKER_NAMES, checkTransition, closedItems, closedUnsent, currentAttempt, DISPATCHED, displayState, HANDOFF_WAITS, LABELS, NEVER_DISPATCHED, RESOLVED_NEGATIVE, SENT } from '../../shared/lib/states.mjs';
import { retryOf } from '../../shared/lib/store.mjs';
import { digestOf, uuidFrom } from '../../shared/lib/digest.mjs';
import { checkPermission, DECLINE, LEAVE_BLANK, severalOf, takesSeveral } from '../../shared/lib/answers.mjs';
import { ABOUT_OTHERS, optionFor, topicChoices, topicField, UNNAMED } from '../../shared/lib/demographics.mjs';
import { isOpen, judge, needed, openQuestions } from '../../shared/lib/questions.mjs';
import { SENSITIVE } from '../../shared/lib/manifest.mjs';
import { BLOCKERS } from '../../shared/lib/schema.mjs';
import { isTime, isUuid } from '../../shared/lib/values.mjs';
import { openRun, openSheet, beat, refuse } from '../../shared/lib/context.mjs';
import { conflicts, madeAt, unfinished } from '../../shared/lib/evidence.mjs';
import { readProof } from '../../shared/lib/proof.mjs';
import { external, renderScreen, screenTime } from '../../shared/lib/render.mjs';
import { groupQuestions } from '../prepare/prepare.mjs';
import { site as siteOfHost } from '../../shared/lib/employers.mjs';
import { mailSearches } from '../../shared/lib/mail-search.mjs';
import { localDay } from '../submit/lib/mail.mjs';
import { covers, hostOf, siteBlocks } from './sites.mjs';

const MODES = ['away', 'here'];
// Between two visits to a site when no other site is waiting.
const SPACE_SECONDS = 90;
// How long a verification message stays usable.
const FRESH_MS = 15 * 60000;
const oneLine = (text, limit = 300) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

const siteOf = (row, job) => hostOf(row.destination || job.url);
const originOf = (address) => {
  try {
    const { protocol, origin } = new URL(address);
    return ['http:', 'https:'].includes(protocol) ? origin : '';
  } catch {
    return '';
  }
};
// Exactly one From address, read as find reads an alert's: its domain, or ''.
function senderOf(from) {
  const text = String(from ?? '').trim();
  const address = /[<>]/.test(text) ? /^[^<>@]*<([^<>]*)>$/.exec(text)?.[1] : text;
  return /^[^\s@<>",;]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(address ?? '')?.[1]?.toLowerCase() ?? '';
}

// The site a person or a worker names, or '' when it is none.
const namedSite = (site) => {
  const name = hostOf(site) || oneLine(site, 200).toLowerCase();
  return /^[a-z0-9.\-[\]]+(:\d+)?$/.test(name) && name.includes('.') ? name : '';
};

const jobOf = (store, row) => store.jobs.find((job) => job.jobId === row.jobId);
const batchOf = (store, batchId) => store.profile[`batch/${batchId}`];

// Sets one Profile value, adding the row when the key is new.
function setProfile(context, key, value) {
  const cells = { value: JSON.stringify(value), updatedAt: context.now };
  return context.store.profileRows.some((row) => row.key === key)
    ? { updates: context.update('Profile', key, cells), appends: [] }
    : { updates: [], appends: [context.append('Profile', { key, scope: '', source: 'tapjob', ...cells })] };
}

function approvedRow(batchId, job, now) {
  return {
    applicationId: uuidFrom(`${batchId} ${job.jobId}`), jobId: job.jobId, batchId, runId: null, attemptId: null, channel: '', destination: '',
    state: 'queued', blockers: [], answerIds: [], nextAction: '', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null,
    evidence: [{ at: now, kind: 'approved', detail: 'Approved with “apply to all”', title: job.title, url: job.url }],
    replyState: '', updatedAt: now,
  };
}
const roleOf = (job) => digestOf([job.title, job.url]).slice(0, 16);
// A Sheet cell holds 50,000 characters, and the offer and the batch are one cell each.
const RECORD_LIMIT = 45000;
// A list has one batch, and one more for each time jobs left out of it follow.
const batchesOf = (profile, listId) => Object.entries(profile).filter(([key, value]) => key.startsWith('batch/') && value.listId === listId).map(([key, value]) => ({ ...value, batchId: key.slice('batch/'.length) }));
const newBatchId = (profile, listId) => {
  const { length } = batchesOf(profile, listId);
  return uuidFrom(`batch of ${listId}${length ? ` ${length + 1}` : ''}`);
};

const lastDate = (job) => job.history.map((h) => h.date).sort().at(-1) ?? '';
const roleNames = (jobs) => jobs.slice(0, 3).map((job) => [external(job.title, 60) || 'an unnamed role', external(lastDate(job), 10)].filter(Boolean).join(', ')).join('; ') + (jobs.length > 3 ? ` and ${jobs.length - 3} more` : '');

// Why earlier applications or another role at its employer keep this job back, or
// null. `why` says what the person can decide, and `ask` lists the earlier
// applications that `history` takes their answer about.
function barred(store, job, now) {
  const rowsOf = ({ jobId }) => store.applications.filter((row) => row.jobId === jobId);
  const { past, prior, taken } = standing(store, store.jobs, job, { now, ignore: rowsOf(job).map((row) => row.applicationId) });
  const ask = (jobs) => jobs.map((one) => ({ jobId: one.jobId, employer: one.employer, role: one.title, date: lastDate(one) }));
  if (past.length) {
    const same = past.some((one) => one === job || samePosting(one, job));
    return { why: `You may have applied ${same ? 'to this' : 'at this employer'} before: ${roleNames(past)}. Say whether you did.`, ask: ask(past) };
  }
  if (prior) return { why: 'Already applied to, or an earlier attempt is unsettled.' };
  if (!taken.reserved) return null;
  const others = store.jobs.filter((one) => taken.by.includes(one.jobId));
  const told = others.filter(openHistory);
  const open = others.filter((one) => told.includes(one) || rowsOf(one).some((row) => DISPATCHED.includes(row.state)));
  if (open.length) return { why: `Open at this employer: ${roleNames(open)}. You apply to one role at each employer at a time. Say if it has ended.`, ...(told.length && { ask: ask(told) }) };
  const names = others.map((one) => (one.listId === job.listId ? `number ${one.number}` : external(one.title, 60)));
  return { why: `Also picked at this employer: ${names.join(', ')}. Say which one to keep.` };
}

const picked = (job) => job.selected && !job.dismissed && job.listId !== null;
const placeOf = (job) => ({ jobId: job.jobId, number: job.number, employer: job.employer });

// The jobs on a list that can be approved now, and why the others cannot.
function queue(store, listId, now) {
  const chosen = [];
  const left = [];
  const own = new Set(batchesOf(store.profile, listId).map((batch) => batch.batchId));
  const listed = store.jobs.filter((job) => job.listId === listId && picked(job)).sort((a, b) => a.number - b.number);
  for (const job of listed) {
    const rows = store.applications.filter((row) => row.jobId === job.jobId);
    if (rows.some((row) => own.has(row.batchId))) continue;
    const no = job.verification !== 'verified' ? { why: 'Not verified as open.' }
      : rows.length ? { why: 'Already in an earlier batch.' } : barred(store, job, now);
    if (no) left.push({ ...placeOf(job), ...no });
    else chosen.push(job);
  }
  return { chosen, left };
}

const nothing = (profile, listId, left) => {
  const batch = batchesOf(profile, listId).at(-1);
  return batch ? refuse('That list is already approved.', { batchId: batch.batchId, left }) : refuse('Nothing on that list can be applied to.', { left });
};

// The checks `offer` and `approve` share.
function openList(input, env, needs = ['listId']) {
  const context = openRun(input, env, { needs });
  if (!context.ok) return context;
  const { profile } = context;
  if (!isUuid(input.listId)) return refuse('Say which list.');
  const saving = batchesOf(profile, input.listId).find((batch) => !batch.ready && !batch.cancelledAt);
  if (saving) return refuse('That list is already approved.', { batchId: saving.batchId });
  if (!historyCovered(profile)) return refuse('Your earlier applications are not confirmed yet, so nothing can be approved.');
  return context;
}

// input adds { listId }. Lists every job "apply to all" would cover and records
// it: `approve` takes nothing else.
export function offer(input, env) {
  const context = openList(input, env);
  if (!context.ok) return context;
  const { store, profile, now } = context;
  const { chosen, left } = queue(store, input.listId, now);
  if (!chosen.length) return nothing(profile, input.listId, left);
  const record = { at: now, jobs: chosen.map((job) => [job.jobId, roleOf(job)]) };
  if (JSON.stringify(record).length > RECORD_LIMIT) return refuse('That list is too long for one batch. Ask them to remove some and say which run first.');
  const saved = setProfile(context, `offer/${input.listId}`, record);

  const tables = [{ headers: ['#', 'Job'], rows: chosen.map((job) => [String(job.number), [job.employer, job.title].map((v) => external(v, 60)).join(' · ')]) }];
  const items = [`Jobs to apply to · ${chosen.length}`, ...left.map((job) => `Not included · ${job.number} ${external(job.employer, 40)} · ${job.why}`)];
  const screen = renderScreen({
    skill: 'Apply', time: screenTime(now, profile.timeZone), items, tables,
    actions: ['Answer “Away” or “Here” to apply to all of these.', 'Say “remove 4, 9” to drop jobs by number first.'],
  });
  return { ok: true, count: chosen.length, left, screen, appends: saved.appends, updates: [...saved.updates, ...beat(context)] };
}

// input adds { listId, mode }. Approves what the last `offer` listed, and no more.
export function approve(input, env) {
  const context = openList(input, env, ['listId', 'mode']);
  if (!context.ok) return context;
  const { store, profile, now } = context;
  const { listId, mode } = input;
  if (!MODES.includes(mode)) return refuse('Say Away or Here.');
  const offered = profile[`offer/${listId}`];
  if (!offered) return refuse('That list was not shown yet. Run `offer` and show it first.');
  const batchId = newBatchId(profile, listId);
  const roles = new Map(offered.jobs);
  const open = queue(store, listId, now);
  const chosen = open.chosen.filter((job) => roles.get(job.jobId) === roleOf(job));
  const left = [
    ...open.left,
    ...open.chosen.filter((job) => !chosen.includes(job))
      .map((job) => ({ ...placeOf(job), why: 'Added or changed after the list was shown. It waits for the next batch.' })),
  ].sort((a, b) => a.number - b.number);
  if (!chosen.length) return nothing(profile, listId, left);

  // The batch goes first: a row without its batch would make the Sheet unreadable.
  const record = { listId, mode, approvedAt: now, scope: { jobs: chosen.map((job) => [job.jobId, roleOf(job)]) }, count: chosen.length, ready: false };
  const made = setProfile(context, `batch/${batchId}`, record);
  return {
    ok: true, batchId, count: chosen.length, left,
    appends: [...made.appends, ...chosen.map((job) => context.append('Applications', approvedRow(batchId, job, now)))],
    updates: [...made.updates, ...beat(context)],
  };
}

// Run after saving `approve`, and again until `ready` is true. It finishes a
// save that was cut short and never widens the batch.
export function ready(input, env) {
  const context = openRun(input, env, { needs: ['batchId'] });
  if (!context.ok) return context;
  const { store, now } = context;
  const { batchId } = input;
  const batch = batchOf(store, batchId);
  if (!batch) return refuse('There is no such batch.');
  if (batch.cancelledAt) return refuse('That batch was cancelled.');
  if (batch.ready) return { ok: true, ready: true, appends: [], updates: beat(context) };
  const scope = batch.scope?.jobs;
  if (!Array.isArray(scope)) return refuse('The batch does not say which jobs were approved.');

  const rows = store.applications.filter((row) => row.batchId === batchId && retryOf(row) === null);
  if (rows.some((row) => !scope.some(([jobId]) => jobId === row.jobId)) || new Set(rows.map((row) => row.jobId)).size !== rows.length) {
    return refuse('The batch holds rows that were not approved. Ask whoever set up Tapjob to look at the Sheet.');
  }
  const missing = [];
  const dropped = [];
  const kept = [];
  for (const entry of scope) {
    const [jobId, role] = entry;
    const row = rows.find((r) => r.jobId === jobId);
    const job = store.jobs.find((j) => j.jobId === jobId);
    if (row) {
      const approval = row.evidence.find((e) => e.kind === 'approved');
      if (!approval || roleOf(approval) !== role) return refuse('A row does not record the role that was approved.');
    } else if (!job || roleOf(job) !== role) {
      dropped.push(jobId);
      continue;
    } else missing.push(job);
    kept.push(entry);
  }
  if (!kept.length) return refuse('None of the approved roles can be recorded any more. Cancel the batch.', { dropped });
  if (missing.length || dropped.length) {
    const changed = dropped.length ? context.update('Profile', `batch/${batchId}`, { value: JSON.stringify({ ...batch, scope: { jobs: kept }, count: kept.length }), updatedAt: now }) : [];
    return { ok: true, ready: false, dropped, appends: missing.map((job) => context.append('Applications', approvedRow(batchId, job, now))), updates: [...changed, ...beat(context)] };
  }
  const value = JSON.stringify({ ...batch, count: kept.length, ready: true });
  return { ok: true, ready: true, appends: [], updates: [...context.update('Profile', `batch/${batchId}`, { value, updatedAt: now }), ...beat(context)] };
}

// input adds { resolutions: [{ jobId, outcome, date? }] }: what the person said
// about the applications in `ask`. `jobs` lists the approved or ticked jobs this
// changes, and whether each can go ahead.
export function history(input, env) {
  const context = openRun(input, env, { needs: ['resolutions'] });
  if (!context.ok) return context;
  const { store, now } = context;
  const given = Array.isArray(input.resolutions) ? input.resolutions : [];
  const found = new Map(store.jobs.filter((job) => job.history.length).map((job) => [job.jobId, job]));
  if (!given.length || new Set(given.map((one) => one?.jobId)).size !== given.length || !given.every((one) => found.has(one?.jobId))) return refuse('Give each earlier application in `ask` once, by its `jobId`.');
  if (!given.every((one) => ANSWERS.includes(one.outcome))) return refuse(`\`outcome\` takes only these: ${ANSWERS.join(', ')}.`);
  const settled = new Map(given.map((one) => [one.jobId, settleHistory(found.get(one.jobId).history, one, now)]));
  const then = { ...store, jobs: store.jobs.map((job) => (settled.has(job.jobId) ? { ...job, history: settled.get(job.jobId) } : job)) };
  const jobs = then.jobs.filter(picked).flatMap((job) => {
    const { row } = currentAttempt(store.applications.filter((one) => one.jobId === job.jobId));
    if (row && ![...NEVER_DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state)) return [];
    const [was, is] = [barred(store, store.jobs.find((one) => one.jobId === job.jobId), now), barred(then, job, now)];
    if (JSON.stringify(was) === JSON.stringify(is)) return [];
    return [{ ...placeOf(job), listId: job.listId, ...(row && { applicationId: row.applicationId }), ready: !is, ...is }];
  });
  return { ok: true, jobs, updates: [...[...settled].flatMap(([jobId, entries]) => context.update('Jobs', jobId, { history: entries })), ...beat(context)] };
}

export function cancel(input, env) {
  const context = openRun(input, env, { needs: ['batchId'] });
  if (!context.ok) return context;
  const batch = batchOf(context.store, input.batchId);
  if (!batch) return refuse('There is no such batch.');
  const value = JSON.stringify({ ...batch, cancelledAt: batch.cancelledAt ?? context.now });
  return { ok: true, updates: [...context.update('Profile', `batch/${input.batchId}`, { value, updatedAt: context.now }), ...beat(context)] };
}

const live = (store, row) => {
  const batch = batchOf(store, row.batchId);
  const job = jobOf(store, row);
  return batch.ready && !batch.cancelledAt && job.selected && !job.dismissed && job.verification === 'verified'
    && currentAttempt(store.applications.filter((r) => r.jobId === row.jobId)).row === row;
};

// input adds { mode, batchId? }. Hands out one job, or says how long to wait.
// applicationId or answerId: hand out this job, or the ones that waited on this
// answer, first. continues: the run before a short stop in the same sitting, so
// what it visited does not come back. retrySite: a blocked site the person asked
// to try again.
export function next(input, env) {
  const context = openRun(input, env, { needs: ['mode'] });
  if (!context.ok) return context;
  const { store, profile, now, owner } = context;
  const { mode, batchId } = input;
  if (!MODES.includes(mode)) return refuse('Say Away or Here.');
  if (input.continues !== undefined && (input.continues === owner.runId || !profile[`run/${input.continues}`])) {
    return refuse('`continues` takes the `runId` of the run before a short stop, and there is no such run. Leave it out if this is not that.');
  }
  if (unfinished(context).length || conflicts(store.applications).length) {
    return refuse('An earlier attempt is not settled. Check its result first.', { reconcile: true });
  }

  const key = `run/${owner.runId}`;
  const run = { startedAt: profile.lock.start, blockedSites: [], visited: {}, marks: {}, ...profile[key] };
  const before = isUuid(input.continues) && input.continues !== run.continues ? profile[`run/${input.continues}`] : null;
  if (before) {
    Object.assign(run, { continues: input.continues, visited: { ...before.visited, ...run.visited }, marks: { ...before.marks, ...run.marks } });
    if (!run.lastAt && before.lastAt) Object.assign(run, { lastSite: before.lastSite, lastAt: before.lastAt });
  }
  if (input.retrySite) {
    const site = namedSite(input.retrySite);
    if (!site) return refuse('Name the site to try again in `retrySite`.');
    run.retried = { ...run.retried, [site]: now };
  }
  let lifted = false;
  // Handed out before the site stopped it, so it counts as not handed out yet.
  const again = (row) => {
    const { [row.applicationId]: was, ...marks } = run.marks;
    if (was) Object.assign(run, { marks });
    lifted ||= Boolean(was);
  };
  const sites = siteBlocks({ ...profile, [key]: run }, { now, runId: owner.runId });
  const today = localDay(now, profile.timeZone);
  const started = Date.parse(profile.lock.start);
  const updates = [];
  const waiting = [];
  const retry = [];
  let blocked = 0;
  const park = (row, changes) => {
    if (row.state !== 'parked' && !checkTransition(row, 'parked', changes).ok) return;
    updates.push(...context.update('Applications', row.applicationId, { ...changes, updatedAt: now, state: 'parked' }));
  };

  for (const original of store.applications) {
    if ((batchId && original.batchId !== batchId) || !live(store, original)) continue;
    let row = original;
    const job = jobOf(store, row);
    const site = siteOf(row, job);
    const earlier = Date.parse(row.updatedAt) < started;
    if (RESOLVED_NEGATIVE.includes(row.state)) {
      if (!stopsRetry(store, row, now)) retry.push(row.applicationId);
      continue;
    }
    if (!['queued', 'prepared', 'parked'].includes(row.state) || row.attemptId) continue;
    if (sites.blocked(site)) {
      blocked += 1;
      if (row.state !== 'parked') park(row, { blockers: ['siteBlock'], nextAction: 'Try this site again after a day, or when the person asks.' });
      continue;
    }
    // A blocked site rests for a day, or until the person asks, and an email
    // limit lasts for the day it was reached. Runs come and go meanwhile. Lifting
    // one leaves `updatedAt`, so the row stays a leftover to revisit.
    const over = {
      siteBlock: sites.rested(site, row.updatedAt),
      mailLimit: localDay(row.updatedAt, profile.timeZone) < today,
    };
    const blockers = row.blockers.filter((b) => !over[b]);
    if (row.state === 'parked' && blockers.length < row.blockers.length) {
      const state = blockers.length ? 'parked' : 'queued';
      updates.push(...context.update('Applications', row.applicationId, { blockers, ...(blockers.length ? {} : { nextAction: '' }), state }));
      row = { ...row, blockers, state };
      again(row);
      if (state === 'queued') waiting.push({ row, job, site });
    } else if (row.state !== 'parked') waiting.push({ row, job, site });
    else if (input.retrySite && covers(namedSite(input.retrySite), site)) again(row);
    if (row.state !== 'parked' || mode !== 'here' || row.blockers.some((b) => b in over)) continue;
    // A leftover is looked at once. So is a job whenever what it waited for is
    // there, or has changed so that it must be asked anew. One with an open
    // demographic question would only stop on it again, also when it is asked for,
    // unless the form was not read there last: it may no longer ask.
    const stands = judge(store, row);
    const asking = stands.open.some(({ answer, unseen }) => !unseen && answer.scope.field.startsWith('demographics.'));
    const changed = stands.due && run.marks[row.applicationId] !== stands.mark;
    const wanted = row.applicationId === input.applicationId || (earlier && !run.visited[row.applicationId]);
    if (changed || (wanted && !asking)) waiting.push({ row, job, site, mark: stands.mark });
  }

  const first = (w) => w.row.applicationId === input.applicationId || w.row.answerIds.includes(input.answerId);
  waiting.sort((a, b) => (a.job.number ?? 0) - (b.job.number ?? 0));
  const notDue = input.applicationId && !waiting.some((w) => w.row.applicationId === input.applicationId);
  const answer = { ok: true, retry, blocked, remaining: waiting.length, ...(notDue && { notDue: input.applicationId }) };
  // Without a job to hand out, only what was asked for is worth a row.
  const kept = before || lifted || input.retrySite ? setProfile(context, key, run) : { updates: [], appends: [] };
  const rest = () => ({ updates: [...updates, ...kept.updates, ...beat(context)], appends: kept.appends });
  if (!waiting.length) return { ...answer, done: true, ...rest() };

  const due = waiting.some(first) ? waiting.filter(first) : waiting;
  let pick = due.find((w) => w.site !== run.lastSite);
  if (!pick) {
    const wait = SPACE_SECONDS - (Date.parse(now) - Date.parse(run.lastAt)) / 1000;
    if (wait > 0) return { ...answer, waitSeconds: Math.ceil(wait), ...rest() };
    [pick] = due;
  }
  const { row, job, site, mark } = pick;
  const visited = row.state === 'parked' ? { ...run.visited, [row.applicationId]: now } : run.visited;
  const marks = mark ? { ...run.marks, [row.applicationId]: mark } : run.marks;
  const saved = setProfile(context, key, { ...run, visited, marks, lastSite: site, lastAt: now });
  return {
    ...answer,
    job: {
      applicationId: row.applicationId, jobId: row.jobId, batchId: row.batchId, employer: job.employer, employerKey: job.employerKey,
      title: job.title, url: job.url, channel: row.channel, destination: row.destination, state: row.state, blockers: row.blockers, answerIds: row.answerIds,
    },
    updates: [...updates, ...saved.updates, ...beat(context)], appends: saved.appends,
  };
}

// input adds { site }: a host or address that is blocked or rate limited.
export function block(input, env) {
  const context = openRun(input, env, { needs: ['site'] });
  if (!context.ok) return context;
  const site = namedSite(input.site);
  if (!site) return refuse('Name the site that is blocked.');
  const key = `run/${context.owner.runId}`;
  const run = { startedAt: context.profile.lock.start, ...context.profile[key] };
  const saved = setProfile(context, key, {
    ...run, blockedSites: [...new Set([...(run.blockedSites ?? []), site])], blockedAt: { ...run.blockedAt, [site]: context.now },
  });
  return { ok: true, updates: [...saved.updates, ...beat(context)], appends: saved.appends };
}

// input adds { applicationIds, blocker, nextAction, answerIds? }. For jobs that
// were never acted on: a timeout, a new account in Away, terms left unread. The
// blocker `closed` says that the posting closed: nobody has anything left to do, so
// it goes on the job, and no screen asks about it.
export function park(input, env) {
  const context = openRun(input, env, { needs: ['applicationIds', 'blocker', 'nextAction'] });
  if (!context.ok) return context;
  const { store, root, now } = context;
  const closed = [input.blocker].flat().includes('closed');
  const blockers = [input.blocker].flat().map((b) => (b === 'closed' ? 'capability' : b));
  const nextAction = closed ? 'The posting closed. Nothing is left to do.' : oneLine(input.nextAction);
  const answerIds = input.answerIds ?? [];
  if (!blockers.length || !blockers.every((b) => BLOCKERS.includes(b))) return refuse(`\`blocker\` takes only these: ${[...BLOCKERS, 'closed'].join(', ')}.`);
  if (!nextAction) return refuse('Say in `nextAction` what is needed.');
  if (!Array.isArray(input.applicationIds) || !input.applicationIds.length) return refuse('Say which applications.');
  if (!Array.isArray(answerIds) || !answerIds.every((id) => store.answers.some((a) => a.answerId === id))) return refuse('A linked question is not in the Sheet.');
  const updates = [];
  for (const id of input.applicationIds) {
    const row = store.applications.find((r) => r.applicationId === id);
    const proof = row && readProof(root, id);
    if (!row || !NEVER_DISPATCHED.includes(row.state) || row.state === 'aborted' || row.attemptId || proof.open || proof.mayHaveActed) {
      return refuse('Only a job that was never acted on can be parked. Settle that attempt instead.', { reconcile: true });
    }
    const all = BLOCKERS.filter((b) => row.blockers.includes(b) || blockers.includes(b));
    const linked = [...new Set([...row.answerIds, ...answerIds])];
    if (closed) updates.push(...context.update('Jobs', row.jobId, { verification: 'closed' }));
    // What its form asked stays as preparing noted it.
    updates.push(...context.update('Applications', id, { blockers: all, answerIds: linked, nextAction, updatedAt: now, state: 'parked' }));
  }
  return { ok: true, updates: [...updates, ...beat(context)] };
}

// input adds { answerId, value, replace?, reuse? }: the person's own answer. With
// `reuse`, one asked for a single application serves every form from now on, and
// `retired` lists the choices to leave its topic blank that it replaces.
export function answer(input, env) {
  const context = openRun(input, env, { needs: ['answerId', 'value'] });
  if (!context.ok) return context;
  const { store, now } = context;
  const found = store.answers.find((a) => a.answerId === input.answerId);
  if (!found) return refuse('There is no such question.');
  if (SENSITIVE.test(found.question)) return refuse('That is for you to type on the site. It is never saved.');
  const open = openQuestions(store).find((one) => one.answer === found);
  if (found.value !== '' && !open && input.replace !== true) return refuse('That question already has an answer. Change it only if the person asks.');
  let value = typeof input.value === 'string' ? input.value.trim() : '';
  // The write keeps it literal, so a phone number may start with "+".
  if (!value || value.length > 4000) return refuse('The answer is empty or too long.');
  const allowed = [LEAVE_BLANK, DECLINE, ...found.choices].map((c) => c.toLowerCase());
  if (found.choices.length && !allowed.includes(value.toLowerCase())) {
    const several = takesSeveral(found.scope.field) && severalOf(found.choices, value);
    if (!several) return refuse(takesSeveral(found.scope.field) ? 'Give one or more of the choices as they are written, separated by ";".' : 'The answer is not one of the choices.', { choices: found.choices });
    value = several.join('; ');
  }

  const demographic = found.scope.field.startsWith('demographics.');
  // Asked for one application only, also where its last answer was given for all.
  const own = (found.scope.reuse !== 'application' && open?.insists) || found.scope;
  const once = demographic && own.reuse === 'application';
  if (open?.insists && [LEAVE_BLANK, DECLINE].includes(value.toLowerCase())) return refuse('This form does not allow leaving it blank. Take one of its options, or let the person finish it by hand or skip the job.', { choices: found.choices });
  if (input.reuse === true && found.scope.field.startsWith(ABOUT_OTHERS)) return refuse('That is about somebody else, so its answer serves this application only.');
  if (input.reuse === true && (!once || found.question.includes(UNNAMED))) return refuse(once ? 'The form gives no question for this, so its answer cannot serve another one.' : 'Only an answer asked for one application needs that.');
  if (demographic && found.choices.length && ![LEAVE_BLANK, DECLINE].includes(value.toLowerCase())) {
    value = optionFor(found.choices, value);
    if (!value) return refuse('Two choices differ only in capitals. Give one exactly as it is written.', { choices: found.choices });
  }

  // What this changes, for every job that waits. Given for every form, it takes
  // the place of what they chose for this topic before.
  const scope = input.reuse === true ? { field: topicField(found.scope.field), jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } : own;
  const retired = input.reuse === true ? topicChoices(store.answers, scope.field).filter((a) => a !== found) : [];
  const unanswered = { source: '', answeredAt: null, value: '' };
  const then = { ...store, answers: store.answers.map((a) => (a === found ? { ...a, scope, value, answeredAt: now } : retired.includes(a) ? { ...a, ...unanswered } : a)) };
  const parked = store.applications.filter((row) => row.state === 'parked' && live(store, row));
  const jobs = parked.map((row) => [row, judge(store, row), judge(then, row)]).filter(([, before, after]) => before.mark !== after.mark).map(([row, , after]) => ({
    applicationId: row.applicationId, jobId: row.jobId, employer: jobOf(store, row).employer, blockers: row.blockers,
    stillWaiting: after.open.map((one) => one.answer.answerId),
  }));
  const isAsked = (all) => {
    const asked = new Set(openQuestions(all, parked).map((one) => one.answer.answerId));
    const linked = new Set(parked.flatMap((row) => row.answerIds));
    return all.answers.filter((a) => asked.has(a.answerId) || (!linked.has(a.answerId) && isOpen(all.answers, a))).map((a) => a.answerId);
  };
  const left = isAsked(then);
  const settled = demographic ? isAsked(store).filter((id) => id !== found.answerId && !left.includes(id)) : [];
  // The value goes last: a save cut short leaves the question open.
  return { ok: true, jobs, settled, ...(retired.length && { retired: retired.map((a) => ({ answerId: a.answerId, question: a.question, value: a.value })) }), updates: [...retired.flatMap((a) => context.update('Answers', a.answerId, unanswered)), ...context.update('Answers', found.answerId, { ...(scope !== found.scope && { scope }), source: 'person', ownWording: false, answeredAt: now, value }), ...beat(context)] };
}

// Whether the sender's domain belongs to the site's: the same organization, and
// one of the two above the other.
const related = (sender, host) => siteOfHost(sender) === siteOfHost(host) && (sender === host || sender.endsWith(`.${host}`) || host.endsWith(`.${sender}`));

function opens(link, page) {
  try {
    const url = new URL(link);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.protocol !== page.protocol || !(url.protocol === 'https:' || local)) return false;
    return url.host === page.host || (!local && url.port === page.port && url.hostname.endsWith(`.${page.hostname}`));
  } catch {
    return false;
  }
}

// input adds { applicationId, pageUrl, requestedAt, jurisdiction? }, and once
// the mail was read message: { account, from, receivedAt, links?, hasCode? }. Without it
// the answer is the one search to make for it. Nothing from the
// message is saved or repeated: the answer only says which link to open.
export function verify(input, env) {
  const context = openRun(input, env, { needs: ['applicationId', 'pageUrl', 'requestedAt'] });
  if (!context.ok) return context;
  const { store, profile, now } = context;
  const { message, pageUrl, requestedAt } = input;
  const row = store.applications.find((r) => r.applicationId === input.applicationId);
  if (!row || !live(store, row)) return refuse('That application is not part of a running batch.');
  const job = jobOf(store, row);
  const permission = checkPermission(profile, 'emailVerification', { now, jurisdiction: input.jurisdiction, recipient: job.employerKey });
  if (!permission.allowed) return refuse(`Email verification is ${permission.reason}.`);
  if (originOf(pageUrl) === '' || originOf(pageUrl) !== originOf(row.destination || job.url)) return refuse('The page is not the site of this job. Let the person finish it.');
  if (!isTime(requestedAt)) return refuse('Say when the message was asked for.');
  const [search] = mailSearches([{ urls: [pageUrl], since: requestedAt }]).queries;
  if (!search) return refuse('Anybody can write from this site’s address, so its mail is not looked for. Let the person finish it.');
  if (!message) return { ok: true, search };
  if (message.account !== profile.mailbox) return refuse('The message is not from the set-up account.');
  const received = isTime(message.receivedAt) ? Date.parse(message.receivedAt) : NaN;
  if (!(received >= Date.parse(requestedAt) && received <= Date.parse(now) && Date.parse(now) - received <= FRESH_MS)) {
    return refuse('The message is not a fresh answer to this request.');
  }
  const page = new URL(pageUrl);
  const sender = senderOf(message.from);
  if (!sender || !related(sender, page.hostname.toLowerCase())) return refuse('The sender is not this site. Let the person check the message.');
  // A code wins: whatever else such a message links to stays closed.
  if (message.hasCode === true) return { ok: true, enterCode: true };
  const links = Array.isArray(message.links) ? message.links : [];
  if (!links.length) return refuse('There is no code or link to use.');
  const usable = links.flatMap((link, i) => (opens(link, page) ? [i] : []));
  if (new Set(usable.map((i) => links[i])).size !== 1) return refuse('There is not exactly one link to this site. Let the person check the message.');
  return { ok: true, open: usable[0] };
}

// About how many minutes each takes the person.
const MINUTES = { question: 1, signIn: 2, registration: 5, captcha: 1, terms: 2, history: 2, consent: 1, siteBlock: 0, mailLimit: 0, capability: 5 };
const NEEDS = Object.fromEntries(Object.entries(MINUTES).map(([blocker, minutes]) => [blocker, [BLOCKER_NAMES[blocker], minutes]]));

// Jobs that wait for an answer about earlier applications: stopped ones, and those
// ticked on an approved list that it was approved without.
function earlierOf(store, rows, batchId, now) {
  const stopped = rows.filter((row) => (row.state === 'parked' && row.blockers.includes('history')) || (RESOLVED_NEGATIVE.includes(row.state) && stopsRetry(store, row, now)))
    .map((row) => [jobOf(store, row), { applicationId: row.applicationId, why: row.nextAction }]);
  const lists = Object.entries(store.profile).filter(([key, one]) => key.startsWith('batch/') && one.ready && !one.cancelledAt && (!batchId || key === `batch/${batchId}`)).map(([, one]) => one.listId);
  const left = store.jobs.filter((job) => picked(job) && job.verification === 'verified' && lists.includes(job.listId) && !store.applications.some((row) => row.jobId === job.jobId) && barred(store, job, now)).map((job) => [job, {}]);
  return [...stopped, ...left].map(([job, extra]) => ({ ...placeOf(job), listId: job.listId, ...extra, ...barred(store, job, now) }));
}

// input adds { mode?, batchId? }. Read-only: no lock is needed.
export function report(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { store, profile, now } = context;
  const rows = store.applications.filter((row) => !input.batchId || row.batchId === input.batchId);
  const entries = [...Map.groupBy(rows, (row) => row.jobId).values()].map((attempts) => {
    const { row } = currentAttempt(attempts);
    const job = jobOf(store, row);
    const cancelled = batchOf(store, row.batchId).cancelledAt && NEVER_DISPATCHED.includes(row.state);
    return { row, job, label: cancelled ? 'Skipped' : displayState(row, job).label };
  });
  const items = LABELS.flatMap(({ symbol, label }) => {
    const count = entries.filter((e) => e.label === label).length;
    return count ? [`${symbol} ${label} · ${count}`] : [];
  });

  items.push(...closedItems(entries.filter((e) => closedUnsent(e.row, e.job)).map((e) => e.job)));

  // Only jobs the person can still be asked about.
  const asking = rows.filter((row) => batchOf(store, row.batchId) && live(store, row));
  const questions = groupQuestions({ ...store, applications: asking });
  // Only an attempt made on this machine, with its record, is tried again.
  const retryLabel = (row) => (!RESOLVED_NEGATIVE.includes(row.state) ? undefined
    : madeAt(row, readProof(context.root, row.applicationId), context.owner.deviceId) === 'here' ? 'Ready to try again' : 'Apply by hand, then say so');
  const groups = new Map();
  const handoffs = [];
  let minutes = questions.length * NEEDS.question[1];
  for (const { row, job, label } of entries.filter((e) => e.label === 'Needs you')) {
    const names = needed(store, row, 'Ready to try again', now).map((one) => (NEEDS[one] ? NEEDS[one][0] : one));
    for (const name of names.length ? names : [retryLabel(row) ?? label]) {
      groups.set(name, [...(groups.get(name) ?? []), job]);
    }
    const stops = names.includes(BLOCKER_NAMES.history) && !row.blockers.includes('history') ? ['history'] : [];
    minutes += [...stops, ...row.blockers].filter((b) => b !== 'question').reduce((sum, b) => sum + NEEDS[b][1], 0);
    const steps = row.blockers.filter((b) => ['signIn', 'registration', 'terms', 'captcha'].includes(b));
    if (steps.length) handoffs.push({ applicationId: row.applicationId, employer: job.employer, site: siteOf(row, job), steps });
  }
  // A form that is ready but needs them to send it counts as prepared, and is
  // still theirs to finish.
  for (const { row, job } of entries.filter((e) => e.label === 'Prepared' && e.row.nextAction === HANDOFF_WAITS)) {
    const [name, time] = NEEDS.captcha;
    groups.set(name, [...(groups.get(name) ?? []), job]);
    minutes += time;
    handoffs.push({ applicationId: row.applicationId, employer: job.employer, site: siteOf(row, job), steps: ['captcha'] });
  }
  const earlier = earlierOf(store, asking, input.batchId, now);
  for (const one of earlier.filter((job) => !job.applicationId)) {
    const [name, time] = NEEDS.history;
    groups.set(name, [...(groups.get(name) ?? []), one]);
    minutes += time;
  }
  handoffs.sort((a, b) => a.site.localeCompare(b.site));
  const needing = groups.size;
  const unsure = entries.filter((e) => e.label === 'Uncertain').length;
  if (needing) items.push(`Estimated time with you · about ${Math.max(1, minutes)} ${minutes > 1 ? 'minutes' : 'minute'}`);
  if (entries.some((e) => SENT.includes(e.row.state) && e.row.state !== 'confirmed')) items.push('A sent application without a receipt is not proof either way');
  if (!entries.length) items.push('No approved batch yet');

  const tables = [{
    headers: ['What needs you', 'Jobs waiting'],
    rows: [...groups].sort(([a], [b]) => Number(b.startsWith('Question:')) - Number(a.startsWith('Question:')))
      .map(([name, jobs]) => [`${name} · ${[...new Set(jobs.map((j) => external(j.employer, 40)))].join(', ')}`, String(jobs.length)]),
  }];
  const actions = [];
  if (needing) actions.push('Say “finish the rest” to answer once and continue with you here.', 'Say “show what needs me” to review the outstanding jobs.');
  if (unsure) actions.push('Say “check my receipts” for the uncertain ones. They will not be sent again.');
  if (actions.length < 2) actions.push('Say “find jobs” to look for new openings.');
  if (actions.length < 2) actions.push('Say “what’s my status?” at any time.');

  const where = { away: ['Away'], here: ['Here'] }[input.mode] ?? [];
  return { ok: true, screen: renderScreen({ skill: 'Apply', context: where, time: screenTime(now, profile.timeZone), items, tables, actions: actions.slice(0, 4) }), questions, earlier, handoffs };
}

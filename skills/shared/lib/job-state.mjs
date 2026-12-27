// Where each job stands and what comes next, decided here only: the report, the
// status and "show what needs me" all show this. It reads the Sheet and nothing else.
import { hasOpenSiteWarning, historyCovered, isSettledEmptyPark, isUnsettledEmptyPark, oneRoleRule, openHistory, priorAttempt, RULED_OUT, samePosting, standing, toldApplied, UNCONFIRMED, withoutStops } from './history.mjs';
import { describeHistoryQuestion, describeSiteWarnings, lastRealDate } from './history-events.mjs';
import { judge, needed } from './questions.mjs';
import { BLOCKERS, HISTORY_STOPS, OWN_STOPS } from './schema.mjs';
import { external } from './render.mjs';
import { BLOCKER_NAMES, closedUnsent, currentAttempt, DISPATCHED, displayState, HANDOFF_WAITS, LABELS, NEVER_DISPATCHED, RESOLVED_NEGATIVE } from './states.mjs';

const plural = (n, one) => (n === 1 ? one : `${one}s`);

// About how many minutes each takes the person. Questions are counted once for all
// the jobs that wait for them.
const MINUTES = { question: 0, signIn: 2, registration: 5, captcha: 1, terms: 2, history: 2, consent: 1, siteBlock: 0, mailLimit: 0, capability: 5, historyRule: 2, historyCoverage: 2 };
const HELD = { history: [BLOCKER_NAMES.history, 2], choose: ['Choose one role', 1], open: ['Already open at this employer', 1] };
const minutesOf = (blockers) => blockers.reduce((sum, b) => sum + MINUTES[b], 0);

const rowsOf = (store, { jobId }) => store.applications.filter((row) => row.jobId === jobId);
const cancelled = (store, row) => Boolean(store.profile[`batch/${row.batchId}`]?.cancelledAt);
export const picked = (job) => job.selected && !job.dismissed && job.listId !== null;
export const batchesOf = (profile, listId) => Object.entries(profile).filter(([key, value]) => key.startsWith('batch/') && value.listId === listId).map(([key, value]) => ({ ...value, batchId: key.slice('batch/'.length) }));

export const said = ({ why, ask }) => ({ why, ...(ask && { ask }) });
export const placeOf = (job) => ({ jobId: job.jobId, number: job.number, employer: job.employer });

// The jobs on a list that can be approved now, and why the others cannot.
export function queue(store, listId, now) {
  const chosen = [];
  const left = [];
  const own = new Set(batchesOf(store.profile, listId).map((batch) => batch.batchId));
  const listed = store.jobs.filter((job) => job.listId === listId && picked(job)).sort((a, b) => a.number - b.number);
  for (const job of listed) {
    const rows = store.applications.filter((row) => row.jobId === job.jobId);
    if (rows.some((row) => own.has(row.batchId))) continue;
    const no = job.verification !== 'verified' ? { why: 'Not verified as open.' }
      : rows.length ? { why: 'Already in an earlier batch.' } : barred(store, job, now);
    if (no) left.push({ ...placeOf(job), ...said(no) });
    else chosen.push(job);
  }
  return { chosen, left };
}

const lastDate = (job) => job.history.map((h) => h.date).sort().at(-1) ?? '';
const roleNames = (jobs) => jobs.slice(0, 3).map((job) => [external(job.title, 60) || 'an unnamed role', external(lastDate(job), 10)].filter(Boolean).join(', ')).join('; ') + (jobs.length > 3 ? ` and ${jobs.length - 3} more` : '');
const v2JobLabel = (job, q) => {
  const date = q?.date ?? lastRealDate(job);
  const base = [external(job.employer, 60) || 'an unnamed employer', external(job.title, 60) || 'an unnamed role', external(date, 10)].filter(Boolean).join(', ');
  const warnings = describeSiteWarnings(q?.siteWarnings);
  return warnings ? `${base} (${warnings})` : base;
};
const v2RoleNames = (jobs, items = []) => jobs.slice(0, 3).map((job) => v2JobLabel(job, items.find((item) => item.jobId === job.jobId))).join('; ') + (jobs.length > 3 ? ` and ${jobs.length - 3} more` : '');

// Another record of the same posting that goes ahead in place of this one.
function twinOf(store, job) {
  if (rowsOf(store, job).length) return undefined;
  const at = store.jobs.indexOf(job);
  return store.jobs.find((one, i) => {
    if (one === job) return false;
    const rows = rowsOf(store, one);
    const goes = picked(one) && one.verification === 'verified';
    const first = rows.length ? rows.some((row) => DISPATCHED.includes(row.state) || (goes && !cancelled(store, row)))
      : goes && ((one.number ?? 0) - (job.number ?? 0) || i - at) < 0;
    return first && samePosting(one, job);
  });
}

// What earlier applications, another role at its employer or the same posting on
// record twice say against a job, or null. `why` says what the person can decide,
// and `ask` lists the earlier applications that `history` takes their answer about.
export function barred(store, job, now) {
  const isV2 = store.profile?.schemaVersion === 2;
  const { past: known, prior, taken } = standing(store, store.jobs, job, { now, ignore: rowsOf(store, job).map((row) => row.applicationId) });
  const unsettledEmpty = isV2
    ? store.jobs.filter((one) => (one.jobId === job.jobId || samePosting(one, job))
      && store.applications.some((app) => app.jobId === one.jobId && isUnsettledEmptyPark(app)))
    : [];
  const past = [...new Set([...toldApplied(store, job), ...unsettledEmpty, ...known])];
  const ask = (jobs) => (isV2
    ? jobs.map((one) => describeHistoryQuestion(store, one, { now }))
    : jobs.map((one) => ({ jobId: one.jobId, employer: one.employer, role: one.title, date: lastDate(one) })));
  if (isV2) {
    // Version 2: ask about every not-whole job on this posting or employer first,
    // even when another entry (such as a confirmed ending) would otherwise rule it out.
    const broken = store.jobs.filter((one) => store.historyIntegrity?.get(one.jobId)?.whole === false
      && (one.jobId === job.jobId || samePosting(one, job) || (job.employerKey && one.employerKey === job.employerKey)));
    if (broken.length) {
      const ordered = [...broken, ...past.filter((one) => !broken.includes(one))];
      const items = ask(ordered);
      const summary = broken.slice(0, 3).map((one) => {
        const q = items.find((item) => item.jobId === one.jobId);
        const date = q?.date ?? lastRealDate(one);
        const label = [external(one.employer, 60) || 'an unnamed employer', external(one.title, 60) || 'an unnamed role', external(date, 10)].filter(Boolean).join(', ');
        const warnings = describeSiteWarnings(q?.siteWarnings);
        return `${label} (${[q.issue, warnings].filter(Boolean).join('; ')})`;
      }).join('; ') + (broken.length > 3 ? ` and ${broken.length - 3} more` : '');
      return { kind: 'history', why: `History records need review: ${summary}. Say what happened.`, ask: items };
    }
  }
  if (prior?.reason === 'applied') return { kind: 'applied', why: 'Already applied to this posting.' };
  if (past.length) {
    const same = past.some((one) => one === job || samePosting(one, job));
    const items = ask(past);
    const names = isV2 ? v2RoleNames(past, items) : roleNames(past);
    return { kind: 'history', why: `You may have applied ${same ? 'to this' : 'at this employer'} before: ${names}. Say whether you did.`, ask: items };
  }
  const twin = twinOf(store, job);
  if (twin) return { kind: 'twin', why: `The same posting as ${twin.listId === job.listId ? `number ${twin.number}` : `${external(twin.employer, 60)}, ${external(twin.title, 60)}`}, so it is applied to once.` };
  if (prior) return { kind: 'twin', why: 'An earlier attempt at this posting is not settled.' };
  if (!taken.reserved) return null;
  // Where more than one is allowed, only an attempt that is not settled is in the way.
  const rule = store.profile.onePerEmployer === false || store.profile.search?.employerExceptions?.includes(job.employerKey) ? '' : `${oneRoleRule(store)}. `;
  const others = store.jobs.filter((one) => taken.by.includes(one.jobId));
  const told = others.filter(openHistory);
  const open = others.filter((one) => told.includes(one) || rowsOf(store, one).some((row) => DISPATCHED.includes(row.state)));
  if (open.length) {
    const items = told.length ? ask(told) : undefined;
    return { kind: told.length ? 'history' : 'open', open: true, why: `Open at this employer: ${isV2 ? v2RoleNames(open, items ?? []) : roleNames(open)}. ${rule}Say if it has ended.`, ...(items && { ask: items }) };
  }
  const names = others.map((one) => (one.listId === job.listId ? `number ${one.number}` : external(one.title, 60)));
  return { kind: 'choose', why: `Also picked at this employer: ${names.join(', ')}. ${rule}Say which one to keep.` };
}

// Shared release decision for a parked application row when a history stop is lifted
// or history settles. Returns null when no cell other than `updatedAt` would change;
// otherwise returns the exact `{ blockers, state?, nextAction? }` fields to write.
export function parkedReleaseChanges(storeAfter, origRow, { now, wasLifted = false, blockersAfterLift, isBarred, covered, pickedJob } = {}) {
  if (!origRow) return null;
  const currentBlockers = blockersAfterLift ?? origRow.blockers;
  if (origRow.state !== 'parked') {
    if (!wasLifted) return null;
    return JSON.stringify(currentBlockers) !== JSON.stringify(origRow.blockers)
      ? { blockers: currentBlockers }
      : null;
  }
  const hasHistoryStop = origRow.blockers.some((b) => HISTORY_STOPS.includes(b));
  if (!wasLifted && !hasHistoryStop) return null;
  const job = storeAfter.jobs.find((j) => j.jobId === origRow.jobId);
  const isPicked = pickedJob !== undefined ? pickedJob : (!job || picked(job));
  if (!isPicked) {
    if (!wasLifted) return null;
    const nextState = currentBlockers.length ? 'parked' : 'queued';
    const nextAction = currentBlockers.length ? origRow.nextAction : '';
    if (
      JSON.stringify(currentBlockers) === JSON.stringify(origRow.blockers)
      && nextState === origRow.state
      && nextAction === origRow.nextAction
    ) return null;
    return {
      blockers: currentBlockers,
      ...(!currentBlockers.length && { nextAction: '', state: 'queued' }),
    };
  }
  const is = isBarred !== undefined ? isBarred : (job ? barred(storeAfter, job, now) : null);
  const cov = covered !== undefined ? covered : historyCovered(storeAfter.profile);
  const still = is ? 'historyRule' : cov ? null : 'historyCoverage';
  const nextBlockers = BLOCKERS.filter((b) => (OWN_STOPS.includes(b)
    ? Boolean(still) && (currentBlockers.includes(b) || (b === still && wasLifted))
    : currentBlockers.includes(b)));
  if (!wasLifted && nextBlockers.length >= origRow.blockers.length) return null;
  const nextState = nextBlockers.length ? 'parked' : 'queued';
  const setOwnNote = wasLifted && nextBlockers.length > 0 && nextBlockers.every((b) => OWN_STOPS.includes(b));
  const nextAction = !nextBlockers.length ? '' : setOwnNote ? (is ? RULED_OUT : UNCONFIRMED) : origRow.nextAction;
  if (
    JSON.stringify(nextBlockers) === JSON.stringify(origRow.blockers)
    && nextState === origRow.state
    && nextAction === origRow.nextAction
  ) return null;
  return {
    blockers: nextBlockers,
    ...(!nextBlockers.length
      ? { nextAction: '', state: 'queued' }
      : setOwnNote
        ? { nextAction }
        : {}),
  };
}

// Release cell order matching version 1 master: blockers, updatedAt, nextAction, state.
export function orderedReleaseUpdate(changes, now) {
  const { blockers, nextAction, state } = changes;
  return {
    ...(blockers !== undefined && { blockers }),
    updatedAt: now,
    ...(nextAction !== undefined && { nextAction }),
    ...(state !== undefined && { state }),
  };
}

// Shared pending site-warning releases for `notApplied` answers across `batch.history`,
// `find.plan`, and `find.verify`: combines planner `warningDenials` with half-done
// parked rows where `historyDenied` (for this mark) already landed, emitting a row
// only when `evidence` or a cell other than `updatedAt` (from `parkedReleaseChanges`)
// would actually change.
export function pendingWarningReleases(storeBefore, storeAfter, { jobId, outcome, mark, now, warningDenials = [], covered } = {}) {
  const applications = storeBefore?.applications ?? [];
  const releases = [];
  const handledIds = new Set();
  for (const d of warningDenials) {
    const app = applications.find((a) => a.applicationId === d.applicationId);
    if (!app) continue;
    handledIds.add(app.applicationId);
    const wasLifted = Boolean(d.writeBlocker) || (app.state === 'parked' && !app.blockers.length);
    const releaseChanges = parkedReleaseChanges(storeAfter, app, {
      now,
      wasLifted,
      blockersAfterLift: d.blockers,
      covered,
    });
    if (!d.writeEvidence && !releaseChanges) continue;
    releases.push({
      applicationId: app.applicationId,
      writeEvidence: Boolean(d.writeEvidence),
      evidence: d.evidence,
      releaseChanges,
      blockers: releaseChanges?.blockers ?? d.blockers,
    });
  }
  if (outcome === 'notApplied') {
    for (const app of applications) {
      if (app.jobId !== jobId || app.state !== 'parked' || handledIds.has(app.applicationId)) continue;
      const sameMarkDenied = app.evidence.some((e) => e.kind === 'historyDenied' && e.mark === mark);
      const settledEmpty = isSettledEmptyPark(app);
      const unsettledEmpty = isUnsettledEmptyPark(app);
      if (!sameMarkDenied && !settledEmpty && !unsettledEmpty) continue;
      let nextEvidence = app.evidence;
      let writeEvidence = false;
      let storeForRelease = storeAfter;
      if (unsettledEmpty) {
        nextEvidence = [...app.evidence, { at: now, kind: 'historyDenied', mark, date: String(now).slice(0, 10), warnings: [] }];
        writeEvidence = true;
        storeForRelease = {
          ...storeAfter,
          applications: storeAfter.applications.map((a) => (a.applicationId === app.applicationId ? { ...a, evidence: nextEvidence } : a)),
        };
      }
      const releaseChanges = parkedReleaseChanges(storeForRelease, app, {
        now,
        wasLifted: true,
        blockersAfterLift: app.blockers.filter((b) => b !== 'history'),
        covered,
      });
      if (!writeEvidence && !releaseChanges) continue;
      releases.push({
        applicationId: app.applicationId,
        writeEvidence,
        evidence: nextEvidence,
        releaseChanges,
        blockers: releaseChanges?.blockers ?? app.blockers.filter((b) => b !== 'history'),
      });
    }
  }
  return releases;
}

// `label` is one of LABELS, or null for a job that is only saved. `done` says why
// nothing is left to do although nothing was sent. `needs` names what the person has
// to do, `next` says it in words and `minutes` how long it takes, without questions.
// `held` is what `barred` says and `waits` whether a stopped job waits for its history.
// `here` says whether an attempt was made on this machine and can be tried again.
export function jobState(store, job, { now, here }) {
  const { row, conflict } = currentAttempt(rowsOf(store, job));
  const is = (label, more) => ({ job, row, conflict, label, done: null, needs: [], minutes: 0, next: '', held: null, waits: false, ...more });
  const label = row && displayState(row, job).label;
  const tried = row && RESOLVED_NEGATIVE.includes(row.state);
  if (row && !tried && !NEVER_DISPATCHED.includes(row.state)) return is(label);
  if (!row && job.listId === null) return is(null);
  if (job.dismissed) return is(row || job.number !== null ? 'Skipped' : null);
  const brokenSamePosting = store.profile?.schemaVersion === 2
    && store.jobs.some((one) => (one.jobId === job.jobId || samePosting(one, job)) && store.historyIntegrity?.get(one.jobId)?.whole === false);
  if (!brokenSamePosting && priorAttempt(store, job)?.reason === 'applied') return is('Skipped', { done: 'applied' });
  if (row ? closedUnsent(row, job) : job.verification === 'closed') return is('Skipped', { done: 'closed' });
  if (row && (cancelled(store, row) || !job.selected)) return is('Skipped');
  if (!row && !(job.selected && job.verification === 'verified')) return is(null);

  const isV2 = store.profile?.schemaVersion === 2;
  const isStop = (b) => HISTORY_STOPS.includes(b);
  const hasV2Warning = isV2 && Boolean(row) && (hasOpenSiteWarning(row, { version: 2 }) || isUnsettledEmptyPark(row));
  const hasV2SettledEmpty = isV2 && Boolean(row) && isSettledEmptyPark(row);
  const hasV2Broken = isV2 && store.historyIntegrity?.get(job.jobId)?.whole === false;
  const held = !row || tried || row.blockers.some(isStop) || hasV2Warning || hasV2SettledEmpty || hasV2Broken ? barred(store, job, now) : null;
  if (held?.kind === 'twin') return is('Skipped', { done: 'twin' });
  const [word, time] = HELD[held?.kind ?? 'history'];
  if (!row) return held ? is('Needs you', { needs: [word], minutes: time, next: held.why, held }) : is('Queued');
  // What stopped it for its history may be over, such as another role unticked since.
  const stopped = held || !historyCovered(store.profile);
  const others = row.blockers.filter((b) => !isStop(b));
  if (tried) {
    const names = [...(stopped ? [word] : []), ...others.map((b) => BLOCKER_NAMES[b])];
    return is(label, {
      needs: names.length ? names : [here(row) ? 'Ready to try again' : 'Apply by hand, then say so'],
      minutes: (stopped ? time : 0) + minutesOf(others), next: held?.why ?? external(row.nextAction), held, waits: Boolean(stopped),
    });
  }
  if (row.state === 'parked') {
    const waits = (row.blockers.some(isStop) || hasV2Warning || hasV2SettledEmpty || hasV2Broken) && Boolean(stopped);
    const ready = 'Answered, ready to continue';
    const baseNeeds = needed(store, row, ready).filter((one) => !isStop(one) || waits).map((one) => (isStop(one) ? word : BLOCKER_NAMES[one] ?? one));
    const needs = [...new Set([...(waits && !row.blockers.some(isStop) ? [word] : []), ...baseNeeds])];
    if (!needs.length && (row.blockers.some(isStop) || hasV2SettledEmpty)) return is(label, { needs: [ready] });
    // A question says its own next step.
    const note = external(waits && !held ? row.nextAction : withoutStops(row.nextAction));
    // What the site said goes before the question about it, while nothing else is noted.
    const why = held && row.blockers.join() === 'history' && note ? `${note.replace(/[.\s]*$/, '.')} ${held.why}` : held?.why;
    const next = why ?? (needs.length && row.blockers.join() === 'question' ? '' : note);
    return is(label, { needs: needs.length ? needs : ['Check the last attempt'], minutes: (waits ? time : 0) + minutesOf(others), next, held, waits });
  }
  if ((hasV2Warning || hasV2Broken) && held) {
    const extra = row.state === 'prepared' && row.nextAction === HANDOFF_WAITS ? [BLOCKER_NAMES.captcha] : [];
    return is('Needs you', { needs: [word, ...extra], minutes: time + (extra.length ? MINUTES.captcha : 0), next: held.why, held, waits: true });
  }
  // Ready, and still theirs to send.
  if (row.state === 'prepared' && row.nextAction === HANDOFF_WAITS) return is(label, { needs: [BLOCKER_NAMES.captcha], minutes: MINUTES.captcha, next: external(row.nextAction) });
  return is(label);
}

// Every job with something to say, and how many are only saved on a list.
export function jobStates(store, jobs, options) {
  const all = jobs.map((job) => jobState(store, job, options));
  return { entries: all.filter((e) => e.label), aside: all.filter((e) => !e.label && e.job.listId !== null && !e.job.dismissed).length };
}

const some = (names) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));
const employers = (entries) => some([...new Set(entries.map((e) => external(e.job.employer, 40)))]);
const DONE = { closed: 'Posting closed before applying', applied: 'Already applied before', twin: 'Same posting listed twice' };
export const doneItems = (entries) => Object.entries(DONE).flatMap(([done, words]) => {
  const found = entries.filter((e) => e.done === done);
  return found.length ? [`${words} · ${employers(found)}`] : [];
});
export const countItems = ({ entries, aside }) => [
  ...LABELS.flatMap(({ symbol, label }) => {
    const { length } = entries.filter((e) => e.label === label);
    return length ? [`${symbol} ${label} · ${length}`] : [];
  }),
  ...(aside ? [`Saved, not queued · ${aside}`] : []),
];

export function needsTable(entries) {
  const groups = Map.groupBy(entries.flatMap((e) => [...new Set(e.needs)].map((name) => [name, e])), ([name]) => name);
  const question = (name) => Number(name.startsWith('Question:'));
  return {
    headers: ['What needs you', 'Jobs waiting'],
    rows: [...groups].sort(([a], [b]) => question(b) - question(a)).map(([name, found]) => [`${name} · ${employers(found.map(([, e]) => e))}`, String(found.length)]),
  };
}

// Open questions of jobs that nobody goes on with ask nothing.
export const askedBy = (store, entries) => new Set(entries.filter((e) => e.row?.state === 'parked' && (e.needs.length || e.label === 'Skipped'))
  .flatMap((e) => [...e.row.answerIds, ...judge(store, e.row).open.map((one) => one.answer.answerId)]));

// What the person can say next, as every screen says it.
export function nextSteps(entries) {
  const count = (label) => entries.filter((e) => e.label === label && !e.needs.length).length;
  const ready = count('Queued') + count('Prepared');
  const needing = entries.some((e) => e.needs.length);
  const unsure = count('Uncertain');
  return {
    rest: needing ? ['Say “finish the rest” to answer once and continue the jobs that need you.'] : [],
    receipts: unsure ? [`Say “check my receipts” for the uncertain ${plural(unsure, 'application')}. Nothing is sent again.`] : [],
    needs: needing ? ['Say “show what needs me” to see each job that needs you.'] : [],
    ready: ready ? [`Say “apply to all” to continue with the ${ready} ${plural(ready, 'job')} not yet sent.`] : [],
    find: needing || ready ? [] : ['Say “find jobs” to look for new openings.'],
  };
}

// One approved batch: "apply to all", what to do next, blocked sites, parking,
// answers, verification mail and the closing screen. Nothing here touches a
// form or sends anything; preparing and acting stay in prepare/ and submit/.
//
// Every step but `report` needs the run that holds the lock and takes a fresh
// read (see ../../shared/steps.md).
import { ANSWERS, appendSiteWarning, hasOpenSiteWarning, historyCovered, onlyMailGap, RULED_OUT, rulesOut, settleHistory, stopsRetry, TOLD, toldApplied, UNCONFIRMED } from '../../shared/lib/history.mjs';
import { createHistoryIndex, describeHistoryQuestion, describeSiteWarnings, NOT_KEPT, notWholeJobs, planHistoryChange, plannedSavesOf, v2HistoryQuestions } from '../../shared/lib/history-events.mjs';
import { planReadableUpdates } from '../../shared/lib/readable-status.mjs';
import { barred, batchesOf, countItems, doneItems, jobStates, needsTable, nextSteps, orderedReleaseUpdate, parkedReleaseChanges, pendingWarningReleases, picked, placeOf, queue, said } from '../../shared/lib/job-state.mjs';
import { checkTransition, currentAttempt, DISPATCHED, NEVER_DISPATCHED, RESOLVED_NEGATIVE, SENT } from '../../shared/lib/states.mjs';
import { retryOf } from '../../shared/lib/store.mjs';
import { digestOf, uuidFrom } from '../../shared/lib/digest.mjs';
import { checkPermission, DECLINE, LEAVE_BLANK, severalOf, takesSeveral } from '../../shared/lib/answers.mjs';
import { ABOUT_OTHERS, optionFor, topicChoices, topicField, UNNAMED } from '../../shared/lib/demographics.mjs';
import { isOpen, judge, openQuestions } from '../../shared/lib/questions.mjs';
import { SENSITIVE } from '../../shared/lib/manifest.mjs';
import { APPLICATION_HISTORY_TAB, BLOCKERS, HISTORY_STOPS, OWN_STOPS, PARKED_BY_AGENT } from '../../shared/lib/schema.mjs';
import { isTime, isUuid } from '../../shared/lib/values.mjs';
import { openRun, openSheet, beat, lacks, mailRun, problem, refuse } from '../../shared/lib/context.mjs';
import { conflicts, madeAt, MANUAL_CONFIRMATION_PENDING, pendingManualConfirmations, unfinished } from '../../shared/lib/evidence.mjs';
import { readProof, readUsed } from '../../shared/lib/proof.mjs';
import { heldByMail, mailFirst, onlyTheyKnow, refuseForMail } from '../../shared/lib/late-mail.mjs';
import { external, fileLink, renderScreen, screenTime } from '../../shared/lib/render.mjs';
import { groupQuestions } from '../prepare/prepare.mjs';
import { site as siteOfHost } from '../../shared/lib/employers.mjs';
import { inMailbox, mailSearches } from '../../shared/lib/mail-search.mjs';
import { mailboxFirst, NOT_SHOWN, ownMailbox, withAccount } from '../../shared/lib/mailbox.mjs';
import { close } from '../submit/lib/attempt.mjs';
import { localDay } from '../submit/lib/mail.mjs';
import { covers, hostOf, siteBlocks } from './sites.mjs';
import { readCriteria } from '../../tapjob-find/scripts/leads.mjs';

const MODES = ['away', 'here'];
// Between two visits to a site when no other site is waiting.
const SPACE_SECONDS = 90;
// How long a verification message stays usable.
const FRESH_MS = 15 * 60000;
const EVIDENCE_CELL_LIMIT = 50000;
const oneLine = (text, limit = 300) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const withBefore = (before) => (before.length ? { before } : {});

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
const newBatchId = (profile, listId) => {
  const { length } = batchesOf(profile, listId);
  return uuidFrom(`batch of ${listId}${length ? ` ${length + 1}` : ''}`);
};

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
  if (!historyCovered(profile)) {
    const gaps = Array.isArray(profile.historyCoverage?.gaps) ? profile.historyCoverage.gaps : [];
    const onlyMail = onlyMailGap(profile) && v2HistoryQuestions(context.store).length === 0;
    const named = gaps.length ? ` (${gaps.join('; ')})` : '';
    const next = onlyMail
      ? 'Finish the history check with `tapjob-find` first and do not ask the person to approve anything yet.'
      : 'Confirm them with `tapjob-find` first, so nothing can be approved yet.';
    return refuse(`Your earlier applications are not confirmed yet${named}. ${next}`, {
      gaps,
      ...(onlyMail && { finish: 'historyCheck' }),
    });
  }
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
  const readable = planReadableUpdates(store, store, context.update);

  const rows = chosen.map((job) => {
    const { number, employer, title, location, payMin, payMax, currency, period, basis, fit, reason } = job;
    const fitNote = [fit, external(reason, 150)].filter(Boolean).join(' · ');
    const range = [...new Set([payMin, payMax].filter(Number.isFinite))].join('–');
    const pay = [range, currency, period && `per ${period}`, basis].filter(Boolean).join(' ');
    return [String(number), [employer, title].map((v) => external(v, 60)).join(' · '), external(location, 80) || 'Unstated', range ? external(pay, 80) : 'Unstated', fitNote];
  });
  const tables = [{ headers: ['#', 'Job', 'Posted location', 'Posted pay', 'Fit'], rows }];
  const floor = readCriteria(profile.search).criteria?.payFloor;
  const items = [
    `Jobs to apply to · ${chosen.length}`,
    `Saved time zone · ${external(profile.timeZone, 80)}`,
    ...(floor ? [`Saved pay floor · ${external([floor.amount, floor.currency, `per ${floor.period}`, floor.basis].filter(Boolean).join(' '), 80)}`] : []),
    'Before Submit · Many sites get your details as they are filled in and your résumé as it is attached. Files go as late as the form allows. Some forms ask more only once they have the file, so a job may still wait for you after that.',
    ...left.map((job) => `Not included · ${job.number} ${external(job.employer, 40)} · ${job.why}`),
  ];
  const screen = renderScreen({
    skill: 'Apply', time: screenTime(now, profile.timeZone), items, tables,
    actions: ['Answer “Away” or “Here” to apply to all of these.', 'Say “remove 4, 9” to drop jobs by number first.'],
  });
  return { ok: true, count: chosen.length, left, screen, ...withBefore(readable.before), appends: saved.appends, updates: [...saved.updates, ...readable.after, ...beat(context)] };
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
  // Each offer serves one approval, and none from before a cancel.
  const last = batchesOf(profile, listId).flatMap((batch) => [batch.approvedAt, batch.cancelledAt]).filter(Boolean).map(Date.parse);
  if (last.some((at) => at >= Date.parse(offered.at))) return refuse('That list was not shown since it was last approved or cancelled. Run `offer` and show it first.');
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
  const newRows = chosen.map((job) => approvedRow(batchId, job, now));
  const appends = [...made.appends, ...newRows.map((row) => context.append('Applications', row))];
  const afterStore = context.version === 2 ? context.simulate({ appends, updates: made.updates }) : store;
  const readable = planReadableUpdates(store, afterStore, context.update);
  return {
    ok: true, batchId, count: chosen.length, left,
    ...withBefore(readable.before),
    appends,
    updates: [...made.updates, ...readable.after, ...beat(context)],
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
  const readable = planReadableUpdates(store, store, context.update);
  if (batch.ready) return { ok: true, ready: true, ...withBefore(readable.before), appends: [], updates: [...readable.after, ...beat(context)] };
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
    return { ok: true, ready: false, dropped, ...withBefore(readable.before), appends: missing.map((job) => context.append('Applications', approvedRow(batchId, job, now))), updates: [...changed, ...readable.after, ...beat(context)] };
  }
  const value = JSON.stringify({ ...batch, count: kept.length, ready: true });
  return { ok: true, ready: true, ...withBefore(readable.before), appends: [], updates: [...context.update('Profile', `batch/${batchId}`, { value, updatedAt: now }), ...readable.after, ...beat(context)] };
}

const SAID_BEFORE = 'Not ticked: you said you applied to it before';
const SAID_OPEN = 'Not ticked: you said your application at this employer is still open';
const without = (reason, part) => reason.split(' · ').filter((one) => one && one !== part).join(' · ');

// input adds { resolutions: [{ jobId, outcome, date?, mark? }] }: what the person said
// about the applications in `ask`. `jobs` lists the approved or ticked jobs this
// changes, and whether each can go ahead. One that their answer rules out loses its
// tick, so nobody is asked again, and one that waited for an ending gets it back.
// A stop because the employer's site or the person said they applied is lifted by
// `notApplied` about that very job, and by nothing else.
export function history(input, env) {
  const context = openRun(input, env, { needs: ['resolutions'] });
  if (!context.ok) return context;
  const { store, now } = context;
  const isV2 = store.profile.schemaVersion === 2;
  const given = Array.isArray(input.resolutions) ? input.resolutions : [];

  const hasHistoryRecord = (jobId) => (store.applicationHistory ?? []).some((r) => r.jobId === jobId)
    || store.applications.some((a) => a.jobId === jobId && a.evidence.some((e) => e.kind === 'historyDenied' || e.kind === 'historyWarning'));
  const byId = new Map(store.jobs.map((job) => [job.jobId, job]));
  const eligible = (job) => job.history.length > 0
    || toldApplied(store, job).includes(job)
    || (isV2 && (store.historyIntegrity?.get(job.jobId)?.whole === false || hasHistoryRecord(job.jobId)));
  if (
    !given.length
    || new Set(given.map((one) => one?.jobId)).size !== given.length
    || !given.every((one) => byId.has(one?.jobId) && eligible(byId.get(one.jobId)))
  ) {
    return refuse('Give each earlier application in `ask` once, by its `jobId`.');
  }
  if (!given.every((one) => ANSWERS.includes(one.outcome))) return refuse(`\`outcome\` takes only these: ${ANSWERS.join(', ')}.`);
  if (isV2) {
    const missingMark = given.filter((one) => typeof one.mark !== 'string' || !one.mark.trim());
    if (missingMark.length) {
      const ask = missingMark.map((one) => describeHistoryQuestion(store, byId.get(one.jobId), { now, includeEntries: true }));
      return refuse('Each version 2 history answer needs the mark from the question. Show the current records in `ask` and send the answer again with its `mark`.', { code: 'STALE_MARK', ask });
    }
  }

  const settledIds = new Set(given.map((one) => one.jobId));
  const beforeHistoryRows = [];
  const appendsHistory = [];
  const pendingEventJobIds = new Set();
  const baseUpdates = [];
  const liftedApps = new Map();

  if (isV2) {
    const sheetIndex = createHistoryIndex(store);
    const pendingAnswers = [];
    for (const one of given) {
      const job = byId.get(one.jobId);
      const planned = planHistoryChange(store, job, { kind: 'answer', outcome: one.outcome, date: one.date, mark: one.mark }, { now, sheetIndex });
      if (!planned.ok && planned.code === 'UNCOPIED_OLD_HISTORY') {
        const copy = planHistoryChange(store, job, { kind: 'oldCell' }, { now, sheetIndex });
        if (!copy.ok) return refuse(copy.reason, { ...(copy.code && { code: copy.code }) });
        const { first, rest } = plannedSavesOf(copy);
        if (!first) {
          return refuse(planned.reason, { code: planned.code, appends: [], updates: [...beat(context)] });
        }
        const copyList = first.historyRows !== undefined && first.historyRows !== job.historyRows
          ? context.update('Jobs', job.jobId, { historyRows: first.historyRows })
          : [];
        const copyAppends = first.rows.map((row) => context.append(APPLICATION_HISTORY_TAB, row));
        const nextStore = context.simulate({ before: copyList, appends: copyAppends });
        const pendingApplied = new Set(first.rows.filter((r) => r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT).map((r) => r.jobId));
        const readable = planReadableUpdates(store, nextStore, context.update, {
          pendingEventJobIds: new Set(first.rows.length ? [job.jobId] : []),
          pendingAppliedJobIds: pendingApplied,
        });
        const reason = rest.length
          ? `${planned.reason} Save these changes, read the Sheet again, and repeat this step to finish copying.`
          : `${planned.reason} Save these changes, read the Sheet again, and repeat this step.`;
        return refuse(reason, {
          code: planned.code,
          ...withBefore([...readable.before, ...copyList]),
          appends: copyAppends,
          updates: [...readable.after, ...beat(context)],
        });
      }
      if (!planned.ok && planned.code === 'STALE_MARK') {
        const ask = [describeHistoryQuestion(store, job, { now, includeEntries: true })];
        return refuse(planned.reason, { code: 'STALE_MARK', ask });
      }
      if (!planned.ok) return refuse(planned.reason, { ...(planned.code && { code: planned.code }) });
      const { first } = plannedSavesOf(planned);
      if (first) {
        if (first.historyRows !== undefined && first.historyRows !== job.historyRows) {
          beforeHistoryRows.push(...context.update('Jobs', job.jobId, { historyRows: first.historyRows }));
        }
        if (first.rows.length) {
          appendsHistory.push(...first.rows);
          sheetIndex.register(first.rows);
          pendingEventJobIds.add(job.jobId);
        }
        pendingAnswers.push({ jobId: one.jobId, outcome: one.outcome, mark: one.mark, warningDenials: first.warningDenials ?? [] });
      }
    }

    const evidencePreview = pendingAnswers.flatMap((a) => a.warningDenials.filter((d) => d.writeEvidence).flatMap((d) => context.update('Applications', d.applicationId, { evidence: d.evidence })));
    const blockerOnlyPreview = pendingAnswers.flatMap((a) => a.warningDenials.filter((d) => d.writeBlocker).flatMap((d) => context.update('Applications', d.applicationId, { blockers: d.blockers })));
    const afterHistory = context.simulate({
      before: beforeHistoryRows,
      appends: appendsHistory.map((row) => context.append(APPLICATION_HISTORY_TAB, row)),
      updates: [...evidencePreview, ...blockerOnlyPreview],
    });
    const coveredBefore = historyCovered(store.profile);
    for (const ans of pendingAnswers) {
      for (const rel of pendingWarningReleases(store, afterHistory, { ...ans, now, covered: coveredBefore })) {
        if (rel.writeEvidence) baseUpdates.push(...context.update('Applications', rel.applicationId, { evidence: rel.evidence }));
        if (rel.releaseChanges && !liftedApps.has(rel.applicationId)) {
          liftedApps.set(rel.applicationId, { blockers: rel.blockers });
        }
      }
    }
  } else {
    const settled = new Map(given.map((one) => [one.jobId, settleHistory(byId.get(one.jobId).history, one, now)]));
    const denied = new Set(given.filter((one) => one.outcome === 'notApplied').map((one) => one.jobId));
    baseUpdates.push(...[...settled].flatMap(([jobId, entries]) => context.update('Jobs', jobId, { history: entries })));
    for (const row of store.applications) {
      if (denied.has(row.jobId) && row.blockers.includes('history')) {
        liftedApps.set(row.applicationId, { blockers: row.blockers.filter((b) => b !== 'history') });
      }
    }
  }

  const appHistAppends = appendsHistory.map((row) => context.append(APPLICATION_HISTORY_TAB, row));
  const blockerPreview = [...liftedApps].flatMap(([id, { blockers }]) => context.update('Applications', id, { blockers }));
  const then = context.simulate({ before: beforeHistoryRows, appends: appHistAppends, updates: [...baseUpdates, ...blockerPreview] });

  // Decide every release, untick, and re-tick from the state before (store) and the
  // real-loader result after history changes (then), shared identically across v1 and v2.
  const origAppById = new Map(store.applications.map((row) => [row.applicationId, row]));
  const origJobById = new Map(store.jobs.map((job) => [job.jobId, job]));
  const covered = historyCovered(store.profile);
  const release = (origRow, changes) => context.update('Applications', origRow.applicationId, orderedReleaseUpdate(changes, now));
  const rowOf = (job) => currentAttempt(then.applications.filter((one) => one.jobId === job.jobId)).row;
  const unsent = then.jobs.filter((job) => !rowOf(job) || [...NEVER_DISPATCHED, ...RESOLVED_NEGATIVE].includes(rowOf(job).state));
  const back = unsent.filter((job) => !job.selected && !job.dismissed && job.verification === 'verified' && job.reason.split(' · ').includes(SAID_OPEN) && [undefined, 'choose'].includes(barred(then, job, now)?.kind));
  for (const job of back) Object.assign(job, { selected: true, reason: without(job.reason, SAID_OPEN) });
  const after = unsent.filter(picked).map((job) => [job, barred(then, job, now)]);
  const jobs = [];
  const updates = [...baseUpdates];
  for (const [job, is] of after) {
    const row = rowOf(job);
    const origRow = row ? origAppById.get(row.applicationId) : undefined;
    const over = is?.kind === 'applied' ? SAID_BEFORE : is?.open && (is.ask ?? []).every((one) => settledIds.has(one.jobId)) ? SAID_OPEN : null;
    const before = origJobById.get(job.jobId);
    const was = before.selected ? barred(store, before, now) : undefined;
    const asked = was?.ask?.some((one) => settledIds.has(one.jobId));
    if (over && asked) Object.assign(job, { selected: false, reason: [without(job.reason, over), over].filter(Boolean).join(' · ') });
    const wasLifted = Boolean(origRow && liftedApps.has(origRow.applicationId));
    const blockersAfterLift = wasLifted ? liftedApps.get(origRow.applicationId).blockers : origRow?.blockers;
    const releaseChanges = origRow ? parkedReleaseChanges(then, origRow, { now, wasLifted, blockersAfterLift, isBarred: is, covered, pickedJob: true }) : null;
    if (origRow?.state === 'parked' && releaseChanges) {
      liftedApps.delete(origRow.applicationId);
      updates.push(...release(origRow, releaseChanges));
    } else if (!asked && JSON.stringify(was) === JSON.stringify(is)) continue;
    const { why = '', ask } = is ?? {};
    const told = over && asked ? { why: over === SAID_OPEN ? why.replace('Say if it has ended.', 'It waits until that has ended.') : why } : is ? said({ why, ask }) : !covered && { why: UNCONFIRMED };
    jobs.push({ ...placeOf(job), listId: job.listId, ...(origRow && { applicationId: origRow.applicationId }), ready: !is && covered, ...told });
  }
  for (const job of then.jobs) {
    const before = origJobById.get(job.jobId);
    if (before.selected !== job.selected) updates.push(...context.update('Jobs', job.jobId, { selected: job.selected, reason: job.reason }));
  }
  // Jobs that nobody goes on with now may be ticked again later.
  for (const [appId, { blockers }] of liftedApps) {
    const origRow = origAppById.get(appId);
    const changes = parkedReleaseChanges(then, origRow, { now, wasLifted: true, blockersAfterLift: blockers, pickedJob: false });
    if (changes) updates.push(...release(origRow, changes));
  }

  if (!isV2) return { ok: true, jobs, updates: [...updates, ...beat(context)] };

  const finalStore = context.simulate({ before: beforeHistoryRows, appends: appHistAppends, updates });
  const pendingAppliedJobIds = new Set(appendsHistory.filter((r) => r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT).map((r) => r.jobId));
  const readable = planReadableUpdates(store, finalStore, context.update, { pendingEventJobIds, pendingAppliedJobIds });
  const before = [...readable.before, ...beforeHistoryRows];
  return {
    ok: true, jobs,
    ...withBefore(before),
    ...(appHistAppends.length && { appends: appHistAppends }),
    updates: [...updates, ...readable.after, ...beat(context)],
  };
}

export function cancel(input, env) {
  const context = openRun(input, env, { needs: ['batchId'] });
  if (!context.ok) return context;
  const batch = batchOf(context.store, input.batchId);
  if (!batch) return refuse('There is no such batch.');
  const value = JSON.stringify({ ...batch, cancelledAt: batch.cancelledAt ?? context.now });
  const readable = planReadableUpdates(context.store, context.store, context.update);
  return { ok: true, ...withBefore(readable.before), updates: [...context.update('Profile', `batch/${input.batchId}`, { value, updatedAt: context.now }), ...readable.after, ...beat(context)] };
}

const live = (store, row) => {
  const batch = batchOf(store, row.batchId);
  const job = jobOf(store, row);
  return batch.ready && !batch.cancelledAt && job.selected && !job.dismissed && job.verification === 'verified'
    && currentAttempt(store.applications.filter((r) => r.jobId === row.jobId)).row === row;
};

// Version 2 history gate before `next` hands a job out: the same history check
// that `prepare` makes for a new application, with the same exclusions and wording.
function v2NextHistoryStop(store, row, job, now) {
  if (toldApplied(store, job).length) {
    return { blockers: [hasOpenSiteWarning(row, { version: 2 }) ? 'history' : 'historyRule'], reason: TOLD };
  }
  if (!stopsRetry(store, row, now, [row.applicationId])) return null;
  const covered = historyCovered(store.profile);
  const ruled = rulesOut(store, row, now, [row.applicationId]);
  const blockers = [...(!covered ? ['historyCoverage'] : []), ...(covered || ruled ? ['historyRule'] : [])];
  const reasons = [...(!covered ? [UNCONFIRMED] : []), ...(covered || ruled ? [RULED_OUT] : [])];
  return { blockers, reason: reasons.join('. ') };
}

// input adds { mode, batchId? }. Hands out one job, or says how long to wait.
// applicationId or answerId: hand out this job, or the ones that waited on this
// answer, first. continues: the run before a short stop in the same sitting, so
// what it visited does not come back. retrySite: a blocked site the person asked
// to try again. closes: the attempt whose result was just saved. It is closed first,
// by the same checks as `close`, and without that nothing is handed out.
export function next(input, env) {
  if (input.closes !== undefined) {
    // Nothing is closed for a call that could not hand out a job anyway.
    const gap = lacks(input, ['closes', 'mode']);
    if (gap) return problem(input, { versions: env?.versions }) ?? gap;
    if (!MODES.includes(input.mode)) return refuse('Say Away or Here.');
    const closed = close({ ...input, applicationId: input.closes }, env);
    if (!closed.ok && !closed.closed) return closed;
    if (closed.late) return refuse('This attempt is closed. Its run was quiet for too long: stop it and start another.');
  }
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
  let waiting = [];
  const retry = [];
  let blocked = 0;
  const afterApps = new Map();
  const park = (row, changes) => {
    if (row.state !== 'parked' && !checkTransition(row, 'parked', changes).ok) return;
    afterApps.set(row.applicationId, { ...row, ...changes, updatedAt: now, state: 'parked' });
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
    const isV2 = store.profile.schemaVersion === 2;
    const openWarning = isV2 && hasOpenSiteWarning(row, { version: 2 });
    const historyStop = isV2 ? v2NextHistoryStop(store, row, job, now) : null;
    if (historyStop && row.state !== 'parked') {
      const nextBlockers = BLOCKERS.filter((b) => row.blockers.includes(b) || historyStop.blockers.includes(b));
      park(row, { blockers: nextBlockers, nextAction: historyStop.blockers.includes('history') ? (row.nextAction || historyStop.reason) : historyStop.reason });
      continue;
    }
    if (sites.blocked(site)) {
      blocked += 1;
      if (row.state !== 'parked') park(row, { blockers: ['siteBlock'], nextAction: 'Try this site again after a day, or when the person asks.' });
      continue;
    }
    // A blocked site rests for a day, or until the person asks, and an email
    // limit lasts for the day it was reached. Runs come and go meanwhile. What our
    // own rules stopped goes on once they no longer do, whatever happened since. Lifting
    // one leaves `updatedAt`, so the row stays a leftover to revisit.
    const goes = row.blockers.some((b) => OWN_STOPS.includes(b)) && !stopsRetry(store, row, now);
    const over = {
      siteBlock: sites.rested(site, row.updatedAt),
      mailLimit: localDay(row.updatedAt, profile.timeZone) < today,
      historyRule: goes, historyCoverage: goes,
    };
    const blockers = row.blockers.filter((b) => !over[b]);
    if (row.state === 'parked' && blockers.length < row.blockers.length) {
      if (!blockers.length && historyStop) {
        park(row, { blockers: historyStop.blockers, nextAction: historyStop.blockers.includes('history') ? (row.nextAction || historyStop.reason) : historyStop.reason });
        continue;
      }
      const state = blockers.length ? 'parked' : 'queued';
      updates.push(...context.update('Applications', row.applicationId, { blockers, ...(blockers.length ? {} : { nextAction: '' }), state }));
      row = { ...row, blockers, state };
      afterApps.set(row.applicationId, row);
      again(row);
      if (state === 'queued' && !openWarning) waiting.push({ row, job, site });
    } else if (row.state !== 'parked') waiting.push({ row, job, site });
    else if (input.retrySite && covers(namedSite(input.retrySite), site)) again(row);
    if (row.state !== 'parked' || mode !== 'here' || openWarning || row.blockers.some((b) => b in over || b === 'history')) continue;
    // A leftover is looked at once. So is a job whenever what it waited for is
    // there, or has changed so that it must be asked anew. One with an open
    // demographic question would only stop on it again, also when it is asked for,
    // unless the form was not read there last: it may no longer ask.
    const stands = judge(store, row);
    const asking = stands.open.some(({ answer, unseen }) => !unseen && answer.scope.field.startsWith('demographics.'));
    const changed = stands.due && run.marks[row.applicationId] !== stands.mark;
    const wanted = row.applicationId === input.applicationId || (earlier && !run.visited[row.applicationId]);
    if (changed || (wanted && !asking)) {
      if (historyStop) {
        const nextBlockers = BLOCKERS.filter((b) => row.blockers.includes(b) || historyStop.blockers.includes(b));
        const nextAction = nextBlockers.every((b) => HISTORY_STOPS.includes(b)) ? historyStop.reason : (row.nextAction || historyStop.reason);
        park(row, { blockers: nextBlockers, nextAction });
        continue;
      }
      waiting.push({ row, job, site, mark: stands.mark });
    }
  }

  const first = (w) => w.row.applicationId === input.applicationId || w.row.answerIds.includes(input.answerId);
  waiting.sort((a, b) => (a.job.number ?? 0) - (b.job.number ?? 0));
  // A job is held while mail may still say that its employer has an application. When
  // only the person can tell, the rest goes on.
  const late = new Map(waiting.map((w) => [w, mailFirst(context, [w.job])]));
  const held = [...new Set([...late.values()].flat())];
  waiting = waiting.filter((w) => !late.get(w).length);
  if (held.length && !waiting.length && !onlyTheyKnow(context, held)) return refuseForMail(context, held);
  const notDue = input.applicationId && !waiting.some((w) => w.row.applicationId === input.applicationId);
  const answer = { ok: true, retry, blocked, remaining: waiting.length, ...(notDue && { notDue: input.applicationId }), ...heldByMail(context, held) };
  const afterStore = context.version === 2 ? context.simulate({ updates }) : store;
  const readable = planReadableUpdates(store, afterStore, context.update);
  // Without a job to hand out, only what was asked for is worth a row.
  const kept = before || lifted || input.retrySite ? setProfile(context, key, run) : { updates: [], appends: [] };
  const rest = () => ({ ...withBefore(readable.before), updates: [...updates, ...readable.after, ...kept.updates, ...beat(context)], appends: kept.appends });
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
    ...withBefore(readable.before),
    updates: [...updates, ...readable.after, ...saved.updates, ...beat(context)], appends: saved.appends,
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
  const readable = planReadableUpdates(context.store, context.store, context.update);
  return { ok: true, ...withBefore(readable.before), updates: [...saved.updates, ...readable.after, ...beat(context)], appends: saved.appends };
}

// input adds { applicationIds, blocker, nextAction, answerIds? }. For jobs that
// were never acted on: a timeout, a new account in Away, terms left unread. The
// blocker `closed` says that the posting closed. That goes on the job, and its
// application waits as it is, in case the posting turns out to be open.
export function park(input, env) {
  const context = openRun(input, env, { needs: ['applicationIds', 'blocker', 'nextAction'] });
  if (!context.ok) return context;
  const { store, root, now } = context;
  if (pendingManualConfirmations(store).length) return refuse(MANUAL_CONFIRMATION_PENDING, { reconcile: true });
  const blockers = [input.blocker].flat();
  const closed = blockers.includes('closed');
  if (closed && blockers.length > 1) return refuse('`closed` goes alone: a posting that closed waits for nothing.');
  const nextAction = oneLine(input.nextAction);
  const answerIds = input.answerIds ?? [];
  if (!blockers.length || !(closed || blockers.every((b) => PARKED_BY_AGENT.includes(b)))) return refuse(`\`blocker\` takes only these: ${[...PARKED_BY_AGENT, 'closed'].join(', ')}.`);
  if (!nextAction) return refuse('Say in `nextAction` what is needed.');
  if (!Array.isArray(input.applicationIds) || !input.applicationIds.length) return refuse('Say which applications.');
  if (!Array.isArray(answerIds) || !answerIds.every((id) => store.answers.some((a) => a.answerId === id))) return refuse('A linked question is not in the Sheet.');
  const isV2 = store.profile.schemaVersion === 2;
  const updates = [];
  const afterApps = new Map();
  const afterJobs = new Map();
  for (const id of input.applicationIds) {
    const row = store.applications.find((r) => r.applicationId === id);
    const proof = row && readProof(root, id);
    if (!row || !NEVER_DISPATCHED.includes(row.state) || row.state === 'aborted' || row.attemptId || proof.open || proof.mayHaveActed) {
      return refuse('Only a job that was never acted on can be parked. Settle that attempt instead.', { reconcile: true });
    }
    if (closed) {
      if (currentAttempt(store.applications.filter((r) => r.jobId === row.jobId)).row !== row) return refuse('That is not the current attempt at this job. Name the one `next` gave you.');
      updates.push(...context.update('Jobs', row.jobId, { verification: 'closed', checkedAt: now }));
      const job = store.jobs.find((j) => j.jobId === row.jobId);
      if (job) afterJobs.set(job.jobId, { ...job, verification: 'closed', checkedAt: now });
      continue;
    }
    const all = BLOCKERS.filter((b) => row.blockers.includes(b) || blockers.includes(b));
    const linked = [...new Set([...row.answerIds, ...answerIds])];
    const baseRow = afterApps.get(id) ?? row;
    let evidenceUpdate = {};
    let nextEvidence = baseRow.evidence;
    if (isV2 && blockers.includes('history')) {
      nextEvidence = appendSiteWarning(baseRow, { at: now, detail: nextAction });
      if (JSON.stringify(nextEvidence).length > EVIDENCE_CELL_LIMIT) {
        return refuse(`The evidence record for job ${row.jobId} exceeds ${EVIDENCE_CELL_LIMIT} characters.`);
      }
      if (nextEvidence !== baseRow.evidence) evidenceUpdate = { evidence: nextEvidence };
    }
    // What its form asked stays as preparing noted it.
    updates.push(...context.update('Applications', id, { ...evidenceUpdate, blockers: all, answerIds: linked, nextAction, updatedAt: now, state: 'parked' }));
    afterApps.set(id, { ...baseRow, evidence: nextEvidence, blockers: all, answerIds: linked, nextAction, updatedAt: now, state: 'parked' });
  }
  const afterStore = isV2 ? context.simulate({ updates }) : store;
  const readable = planReadableUpdates(store, afterStore, context.update);
  return { ok: true, ...withBefore(readable.before), updates: [...updates, ...readable.after, ...beat(context)] };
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
  const readable = planReadableUpdates(store, then, context.update);
  // The value goes last: a save cut short leaves the question open.
  return {
    ok: true, jobs, settled,
    ...(retired.length && { retired: retired.map((a) => ({ answerId: a.answerId, question: a.question, value: a.value })) }),
    ...withBefore(readable.before),
    updates: [...retired.flatMap((a) => context.update('Answers', a.answerId, unanswered)), ...context.update('Answers', found.answerId, { ...(scope !== found.scope && { scope }), source: 'person', ownWording: false, answeredAt: now, value }), ...readable.after, ...beat(context)],
  };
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
  const { pageUrl, requestedAt } = input;
  const run = mailRun(context);
  const row = store.applications.find((r) => r.applicationId === input.applicationId);
  if (!row || !live(store, row)) return refuse('That application is not part of a running batch.');
  const job = jobOf(store, row);
  const permission = checkPermission(profile, 'emailVerification', { now, jurisdiction: input.jurisdiction, recipient: job.employerKey });
  if (!permission.allowed) return refuse(`Email verification is ${permission.reason}.`);
  if (originOf(pageUrl) === '' || originOf(pageUrl) !== originOf(row.destination || job.url)) return refuse('The page is not the site of this job. Let the person finish it.');
  if (!isTime(requestedAt)) return refuse('Say when the message was asked for.');
  const [search] = mailSearches([{ urls: [pageUrl], since: requestedAt }]).queries;
  if (!search) return refuse('Anybody can write from this site’s address, so its mail is not looked for. Let the person finish it.');
  if (!input.message) return { ok: true, ...mailboxFirst(run), search: inMailbox(search, profile.mailbox, context.session) };
  const { messages: [message], unnamed } = withAccount(run, [input.message]);
  if (message.account !== profile.mailbox) return refuse('The message is not from the set-up account.');
  if (unnamed || (context.session && input.mailbox)) {
    const mailbox = ownMailbox(run, input.mailbox);
    if (mailbox.missing) return mailbox;
    if (unnamed && !mailbox.own) return refuse(NOT_SHOWN);
  }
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

// What of the person's saved answers went out on forms since the last batch was approved:
// each question a form asked in other words, or with an option chosen for it, once for all
// jobs with the same answer. It comes from what preparing left on this machine, so it does
// not rest on the agent having said it.
const MOST = 25;
function answersUsed({ store, profile, root }, batchId) {
  const batches = Object.entries(profile).filter(([key]) => key.startsWith('batch/')).map(([key, { approvedAt }]) => ({ id: key.slice('batch/'.length), at: Date.parse(approvedAt) }));
  const last = batches.sort((a, b) => b.at - a.at)[0];
  const rows = store.applications.filter((row) => [...DISPATCHED, 'prepared'].includes(row.state)
    && (batchId ? row.batchId === batchId : row.batchId === last?.id || Date.parse(row.attemptedAt ?? row.updatedAt) >= last?.at));
  const groups = new Map();
  const files = [];
  let same = 0;
  let unknown = 0;
  for (const row of rows) {
    const { employer } = jobOf(store, row);
    const found = readUsed(root, row.applicationId);
    if (!found) { unknown += 1; continue; }
    if (found.file) files.push(fileLink(employer, found.file));
    for (const one of found.used) {
      if (one.same === true) { same += 1; continue; }
      const key = JSON.stringify([one.question.toLowerCase().replace(/[\s*:?.]+/g, ' ').trim(), one.answer]);
      if (!groups.has(key)) groups.set(key, { ...one, employers: new Set() });
      groups.get(key).employers.add(employer);
    }
  }
  const all = [...groups.values()].sort((a, b) => b.employers.size - a.employers.size);
  const named = (employers) => [...employers].slice(0, 3).map((name) => external(name, 40)).join(', ') + (employers.size > 3 ? ` and ${employers.size - 3} more` : '');
  const items = [
    ...(same ? [`Saved answers used for the very same question · ${same}`] : []),
    ...(files.length ? [`Every answer, by job · ${files.slice(0, MOST).join(' · ')}${files.length > MOST ? ` · ${files.length - MOST} more in the proof folder` : ''}`] : []),
    ...(unknown ? [`Applications without a record of their answers on this machine · ${unknown}`] : []),
  ];
  const cells = all.slice(0, MOST).map(({ question, answer, employers }) => [`${external(question, 120)} → ${external(answer, 80)}`, named(employers)]);
  return { items, table: { headers: ['Your saved answers on forms', 'Jobs'], rows: [...cells, ...(all.length > MOST ? [[`${all.length - MOST} more in the files above`, '']] : [])] } };
}

// input adds { mode?, batchId? }. Read-only: no lock is needed.
export function report(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { store, profile, now } = context;
  const batches = Object.entries(profile).filter(([key]) => key.startsWith('batch/') && (!input.batchId || key === `batch/${input.batchId}`));
  const lists = batches.map(([, one]) => one.listId);
  // Its jobs, and those on its list that it was approved without.
  const jobs = store.jobs.filter((job) => {
    const rows = store.applications.filter((row) => row.jobId === job.jobId);
    return rows.length ? rows.some((row) => !input.batchId || row.batchId === input.batchId) : lists.includes(job.listId);
  });
  // Only an attempt made on this machine, with its record, is tried again.
  const here = (row) => madeAt(row, readProof(context.root, row.applicationId), context.owner.deviceId) === 'here';
  const states = jobStates(store, jobs, { now, here });
  const { entries } = states;
  const pendingBatches = new Set(entries.filter(({ row, label }) => row && ['Queued', 'Prepared', 'Needs you', 'Uncertain'].includes(label)).map(({ row }) => row.batchId));
  const activeBatches = batches.filter(([key, batch]) => !batch.cancelledAt && (!batch.ready || pendingBatches.has(key.slice('batch/'.length))))
    .map(([key, { listId, mode, ready }]) => ({ batchId: key.slice('batch/'.length), listId, mode, ready }));
  const needing = entries.filter((e) => e.needs.length);
  const items = [...countItems(states), ...doneItems(entries)];

  // Only jobs the person can still be asked about.
  const asking = store.applications.filter((row) => jobs.some((job) => job.jobId === row.jobId) && live(store, row));
  const questions = groupQuestions({ ...store, applications: asking });
  const minutes = questions.length + needing.reduce((sum, e) => sum + e.minutes, 0);
  const stepsOf = ({ row, label }) => (label === 'Prepared' ? ['captcha'] : row.blockers.filter((b) => ['signIn', 'registration', 'terms', 'captcha'].includes(b)));
  const handoffs = needing.filter((e) => e.row && stepsOf(e).length)
    .map((e) => ({ applicationId: e.row.applicationId, employer: e.job.employer, site: siteOf(e.row, e.job), steps: stepsOf(e) }));
  const earlier = needing.filter((e) => e.held || e.waits)
    .map(({ job, row, next, held }) => ({ ...placeOf(job), listId: job.listId, ...(row && { applicationId: row.applicationId }), why: next, ...(held?.ask && { ask: held.ask }) }));
  if (profile.schemaVersion === 2) {
    const askedIds = new Set(earlier.flatMap((item) => (item.ask ?? []).map((a) => a.jobId)));
    const brokenFirst = notWholeJobs(store).filter((job) => !askedIds.has(job.jobId)).map((job) => {
      const q = describeHistoryQuestion(store, job, { now });
      const label = [external(q.employer, 60), external(q.role, 60), external(q.date, 10)].filter(Boolean).join(', ');
      const warnings = describeSiteWarnings(q.siteWarnings);
      const detail = [q.issue, warnings].filter(Boolean).join('; ');
      return { ...placeOf(job), listId: job.listId, why: `History records need review: ${label} (${detail}). Say what happened.`, ask: [q] };
    });
    if (brokenFirst.length) {
      earlier.unshift(...brokenFirst);
      items.push(`History records need review · ${brokenFirst.length} ${brokenFirst.length === 1 ? 'job' : 'jobs'}`);
    }
  }
  handoffs.sort((a, b) => a.site.localeCompare(b.site));
  if (needing.length) items.push(`Estimated time with you · about ${Math.max(1, minutes)} ${minutes > 1 ? 'minutes' : 'minute'}`);
  if (entries.some((e) => SENT.includes(e.row?.state) && e.row.state !== 'confirmed')) items.push('A sent application without a receipt is not proof either way');
  if (!batches.length) items.push('No approved batch yet');
  const used = answersUsed(context, input.batchId);
  items.push(...used.items);

  const { rest, receipts, needs, ready: more, find } = nextSteps(entries);
  const actions = [...rest, ...receipts, ...needs, ...more, ...find];
  if (actions.length < 2) actions.push('Say “what’s my status?” at any time.');

  const where = { away: ['Away'], here: ['Here'] }[input.mode] ?? [];
  return { ok: true, screen: renderScreen({ skill: 'Apply', context: where, time: screenTime(now, profile.timeZone), items, tables: [needsTable(entries), used.table], actions: actions.slice(0, 4) }), activeBatches, questions, earlier, handoffs };
}

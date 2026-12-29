// Acting once on a prepared application. The order is fixed:
//
//   begin     every check, then the exclusive claim
//   record    checks again from a fresh read, saves the pending attempt here and
//             answers with the Sheet's `submitting` row
//   dispatch  reads both saves back, checks a last time and grants the one action
//   (act)     exactly once, by the worker
//   finish    records what was observed and answers with the result to save
//   close     reads the result back and closes the claim
//   abort     instead of dispatch, when a check failed in this same run
//
// Each step takes a fresh read of the Sheet (see context.mjs) and refuses with
// { ok: false, reason }. A refusal or an error always means: do not act. One for
// a missing input names it in `missing`, and changes nothing.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { validateManifest } from '../../../shared/lib/manifest.mjs';
import { checkTransition, currentAttempt, NEVER_DISPATCHED, RESOLVED_NEGATIVE } from '../../../shared/lib/states.mjs';
import { samePosting } from '../../../shared/lib/history.mjs';
import { retryOf } from '../../../shared/lib/store.mjs';
import { digestOf, sha256 } from '../../../shared/lib/digest.mjs';
import { isObject, isUuid } from '../../../shared/lib/values.mjs';
import { openRun, beat, holdsHere, lacks, problem, readsFor, refuse } from '../../../shared/lib/context.mjs';
import { conflicts, disputed, madeAt, MANUAL_CONFIRMATION_PENDING, pendingManualConfirmations, reopened, unexplained } from '../../../shared/lib/evidence.mjs';
import { mailFirst, refuseForMail } from '../../../shared/lib/late-mail.mjs';
import { DAMAGED, claim, closeClaim, contained, currentManifest, decide, readProof, savedManifest, scanProof, writeConfirmation, writeOutcome, writePending } from '../../../shared/lib/proof.mjs';
import { knownUploads, saveUploads, uploadSeen, withReading } from '../../../shared/lib/resume-upload.mjs';
import { givenFiles } from '../../../shared/lib/uploads.mjs';
import { DAILY_MAIL_LIMIT, checkMailReady, checkMessage, checkSent, isAddress, localDay, mailUsed, nextDay } from './mail.mjs';
import { checkPage, hostOf } from './page.mjs';
import { siteBlocks } from '../../lib/sites.mjs';
import { planReadableUpdates } from '../../../shared/lib/readable-status.mjs';

const withBefore = (before) => (before.length ? { before } : {});

const RECONCILE = 'An earlier attempt is not finished. Check its result first.';
// What every step up to `dispatch` adds.
const TRANSPORT = ['transport', 'transport.name', 'transport.singleAction', 'transport.automaticRetries'];
const needsOf = (input) => (input.manifest === undefined ? ['applicationId', ...TRANSPORT] : ['manifest', 'manifest.applicationId', ...TRANSPORT]);
const UNPREPARED = 'No preparation of this application is on this computer. Prepare it again.';
const ACTIONS = { web: ['submit', 'enter', 'upload', 'handoff'], email: ['send'] };
const oneLine = (text, limit = 200) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

// The manifest as preparation left it, for a step that only names the application.
const prepared = (input) => (input?.manifest === undefined ? { ...input, manifest: savedManifest(input?.root, input?.applicationId) } : input);

const find = (context, applicationId) => context.store.applications.find((row) => row.applicationId === applicationId);

// Only the résumé file setup saved and this application's own letter, reached
// without a link, may be attached. Any other path gets no digest, so
// validateManifest refuses it like a missing file.
function fileDigests({ root, binding }, manifest) {
  const digests = {};
  const letter = `proof/${manifest?.applicationId}/letter.pdf`;
  for (const { kind, path } of Array.isArray(manifest?.attachments) ? manifest.attachments.filter(isObject) : []) {
    const chosen = kind === 'resume' && path === binding.resumeFile && isAbsolute(path);
    const written = kind === 'letter' && path === letter && isUuid(manifest.applicationId) && contained(root, manifest.applicationId);
    if (!chosen && !written) continue;
    try {
      digests[path] = sha256(readFileSync(resolve(root, path)));
    } catch {
      // Unavailable: validateManifest reports it.
    }
  }
  return digests;
}

// The refusal that also parks the job, so the rest of the batch can go on.
function park(context, row, blocker, reason, nextAction) {
  const changes = { state: 'parked', blockers: [blocker], nextAction, updatedAt: context.now };
  if (!checkTransition(row, 'parked', { blockers: changes.blockers, nextAction }).ok) return refuse(reason);
  const afterStore = { ...context.store, applications: context.store.applications.map((a) => (a.applicationId === row.applicationId ? { ...a, ...changes } : a)) };
  const readable = planReadableUpdates(context.store, afterStore, context.update);
  return refuse(reason, { parked: true, ...withBefore(readable.before), updates: [...context.update('Applications', row.applicationId, changes), ...readable.after, ...beat(context)] });
}

// Proof on this machine that the Sheet contradicts, for this posting or employer.
function contradicts(context, proof, job) {
  const row = find(context, proof.applicationId);
  if (!proof.mayHaveActed || !NEVER_DISPATCHED.includes(row.state)) return false;
  const other = context.store.jobs.find((j) => j.jobId === row.jobId);
  return other.jobId === job.jobId || other.employerKey === job.employerKey || samePosting(other, job);
}

// Every check that must hold before the claim, after it, and right before
// acting. claimed: this attempt's own claim already exists.
function eligible(context, input, { claimed = false } = {}) {
  const { manifest, transport } = input;
  const { store, profile, root, now } = context;
  if (pendingManualConfirmations(store).length) return refuse(MANUAL_CONFIRMATION_PENDING, { reconcile: true });
  const { errors } = validateManifest(manifest, { store, now, fileDigests: fileDigests(context, manifest) });
  const row = find(context, manifest?.applicationId);
  // Once claimed, the row says `submitting`; its identity is checked separately.
  const blocking = errors.filter((e) => !(claimed && e.code === 'STATE' && row?.state === 'submitting'));
  if (blocking.length) return refuse(blocking.map((e) => e.message).join(' '), { codes: blocking.map((e) => e.code), prepareAgain: true });
  if (!currentManifest(root, manifest)) return refuse('This is not the last preparation of this application on this computer. Prepare it again.', { prepareAgain: true });
  const job = store.jobs.find((j) => j.jobId === row.jobId);
  // Named before anything below may park the job.
  const gap = row.channel === 'email' ? lacks(input, ['posting', 'posting.url', 'posting.asksForEmail', 'posting.recipient']) : null;
  if (gap) return gap;

  let elsewhere = false;
  for (let id = retryOf(row); id; id = retryOf(find(context, id))) {
    const earlier = find(context, id);
    if (!RESOLVED_NEGATIVE.includes(earlier.state) || reopened(earlier)) return refuse('The earlier attempt on this job is not resolved.', { reconcile: true });
    elsewhere ||= madeAt(earlier, readProof(root, id), context.owner.deviceId) !== 'here';
  }
  const attempts = store.applications.filter((a) => a.jobId === row.jobId);
  if (currentAttempt(attempts).row.applicationId !== row.applicationId) return refuse('Another attempt speaks for this job.');
  if (conflicts(store.applications).length) return refuse('Two attempts for one job may both have gone out. Check that job first.', { reconcile: true });
  if (store.applications.some((a) => a.state === 'submitting' && a.applicationId !== row.applicationId)) return refuse(RECONCILE, { reconcile: true });

  const proofs = scanProof(root);
  const others = proofs.filter((proof) => proof.applicationId !== row.applicationId);
  if (others.some((proof) => proof.open || unexplained(find(context, proof.applicationId), proof) || disputed(find(context, proof.applicationId), proof))) return refuse(RECONCILE, { reconcile: true });
  if (others.some((proof) => contradicts(context, proof, job))) return refuse('Proof on this machine does not match the Sheet. Check it first.', { reconcile: true });
  if (!claimed && (row.attemptId || row.attemptedAt)) return refuse(RECONCILE, { reconcile: true });
  const own = proofs.find((proof) => proof.applicationId === row.applicationId);
  if (!claimed && own) return refuse(own.open ? RECONCILE : 'This application was already claimed once.', { reconcile: own.open });

  if (elsewhere) {
    const reason = 'The earlier attempt was made on another computer, or its record on this one is missing.';
    return claimed ? refuse(reason) : park(context, row, 'capability', reason, 'Apply by hand on the employer’s site, then tell Tapjob.');
  }
  const late = mailFirst(context, [job]);
  if (late.length) return refuseForMail(context, late);
  // What preparing says about the form is checked against what readings showed.
  if (manifest.resumeUpload === false && uploadSeen(knownUploads(root, store.applications, row.applicationId))) {
    return refuse('This form, or that of an earlier attempt, had an upload that is or may be for the résumé. Prepare this application again.', { prepareAgain: true });
  }

  if (transport.singleAction !== true || transport.automaticRetries !== false) {
    const reason = 'There is no safe way to press Submit or Send exactly once here.';
    return claimed ? refuse(reason) : park(context, row, 'capability', reason, 'Finish this application by hand.');
  }
  if (row.channel === 'web') {
    const host = hostOf(row.destination);
    if (!host) return refuse('The destination is not a web address.');
    if (siteBlocks(profile, { now, runId: context.owner.runId }).blocked(host)) {
      const reason = 'This site is blocked for now.';
      return claimed ? refuse(reason) : park(context, row, 'siteBlock', reason, 'Try this site again after a day, or when the person asks.');
    }
    return { ok: true, row, job };
  }

  const ready = checkMailReady(root, { account: profile.mailbox, deviceId: context.owner.deviceId, path: transport.name, session: context.session });
  if (!ready.ok) return claimed ? ready : park(context, row, 'capability', ready.reason, 'Email applications are not available yet.');
  const { posting } = input;
  if (!isAddress(row.destination)) return refuse('The recipient is not one plain address.');
  if (posting.asksForEmail !== true || posting.url !== job.url || posting.recipient !== row.destination) return refuse('The posting does not ask for email to this recipient.');
  const day = localDay(now, profile.timeZone);
  if (mailUsed({ store, proofs, day, except: row.applicationId }) >= DAILY_MAIL_LIMIT) {
    const reason = `${DAILY_MAIL_LIMIT} application emails are already counted today.`;
    return claimed ? refuse(reason) : park(context, row, 'mailLimit', reason, `Send on ${nextDay(day)} or later.`);
  }
  return { ok: true, row, job, mailDay: day };
}

export function begin(given, env) {
  const input = prepared(given);
  const context = openRun(input, env, { needs: needsOf(input), full: true });
  if (!context.ok) return context;
  if (!input.manifest) return refuse(UNPREPARED, { prepareAgain: true });
  if (!isUuid(input.manifest.applicationId)) return refuse('`manifest.applicationId` is not the ID of an application.');
  const checked = eligible(context, input);
  if (!checked.ok) return checked;
  const { applicationId } = checked.row;
  const { deviceId, runId } = context.owner;
  const begun = { attemptId: randomUUID(), applicationId, runId, deviceId, manifest: digestOf(input.manifest), at: context.now };
  if (!claim(context.root, applicationId, begun)) return refuse(RECONCILE, { reconcile: true });
  const readable = planReadableUpdates(context.store, context.store, context.update);
  return { ok: true, applicationId, attemptId: begun.attemptId, ...withBefore(readable.before), updates: [...readable.after, ...beat(context)] };
}

// This run's own claim, with nothing decided yet.
function ownClaim(input, env, applicationId, needs = ['applicationId']) {
  const gap = lacks(input, ['root', 'runId', ...readsFor(input, env), ...needs]);
  if (gap) {
    // Over a real problem the step stops by itself when it opens the Sheet. What
    // `finish` saw is kept here first.
    const found = problem(input, { versions: env?.versions });
    if (!found) return gap;
    if (lacks(input, ['root', 'runId', ...needs])) return found;
  }
  if (!isUuid(applicationId)) return refuse(`\`${needs.includes('manifest') ? 'manifest.' : ''}applicationId\` is not the ID of an application.`);
  const proof = readProof(input.root, applicationId);
  if (!proof.begun || proof.begun === DAMAGED || proof.pending === DAMAGED) return refuse('This application has no readable claim.');
  if (proof.begun.runId !== input.runId) return refuse('Another run claimed this application.');
  if (proof.closed) return refuse('This attempt is already closed.', { closed: true });
  return { ok: true, proof };
}

function undecided(input, env, needs = []) {
  const mine = ownClaim(input, env, input.manifest ? input.manifest.applicationId : input.applicationId, [...needsOf(input), ...needs]);
  if (!mine.ok) return mine;
  if (!input.manifest) return refuse(UNPREPARED);
  if (mine.proof.decision) return refuse('This attempt was already decided. Never act on it again.');
  if (mine.proof.begun.manifest !== digestOf(input.manifest)) return refuse('This is not the manifest that was claimed.');
  return mine;
}

export function record(given, env) {
  const input = prepared(given);
  const mine = undecided(input, env);
  if (!mine.ok) return mine;
  const { begun, pending: earlier } = mine.proof;
  if (earlier) return refuse('This attempt was already saved once.');
  const context = openRun(input, env, { after: begun.at });
  if (!context.ok) return context;
  const checked = eligible(context, input, { claimed: true });
  if (!checked.ok) return checked;
  const { row, mailDay = null } = checked;
  if (row.state !== 'prepared' || row.attemptId) return refuse('The application is no longer prepared.');

  const { attemptId, runId, deviceId } = begun;
  const pending = { attemptId, applicationId: row.applicationId, runId, deviceId, account: context.profile.mailbox, destination: row.destination, channel: row.channel, mailDay, at: context.now };
  const identity = { attemptId, runId, proofDevice: deviceId, proofPath: `proof/${row.applicationId}/`, attemptedAt: context.now, mailDay };
  const allowed = checkTransition(row, 'submitting', identity);
  if (!allowed.ok) return allowed;
  if (!writePending(context.root, row.applicationId, pending) || digestOf(readProof(context.root, row.applicationId).pending) !== digestOf(pending)) return refuse('The attempt could not be saved on this machine.');
  const afterStore = {
    ...context.store,
    applications: context.store.applications.map((a) => (a.applicationId === row.applicationId ? { ...a, ...identity, nextAction: '', updatedAt: context.now, state: 'submitting' } : a)),
  };
  const readable = planReadableUpdates(context.store, afterStore, context.update);
  // Before Submit, `submitting` stays last, and rising readable texts go ahead of it.
  return {
    ok: true,
    ...withBefore(readable.before),
    updates: [...readable.after, ...beat(context), ...context.update('Applications', row.applicationId, { ...identity, nextAction: '', updatedAt: context.now, state: 'submitting' })],
  };
}

// A save cut short may have left the entry behind already.
const withEvidence = (row, entry) => (row.evidence.some((e) => digestOf(e) === digestOf(entry)) ? row.evidence : [...row.evidence, entry]);

const matchesPending = (row, pending) => row.attemptId === pending.attemptId && row.runId === pending.runId && row.proofDevice === pending.deviceId
  && row.destination === pending.destination && row.channel === pending.channel && row.attemptedAt === pending.at && row.mailDay === pending.mailDay;

export function dispatch(given, env) {
  const input = prepared(given);
  const mine = undecided(input, env, ['action']);
  if (!mine.ok) return mine;
  const { pending } = mine.proof;
  if (!pending) return refuse('The attempt was not saved on this machine.');
  const gap = lacks(input, pending.channel === 'email' ? ['message'] : ['page', 'page.captcha']);
  if (gap) return gap;
  const context = openRun(input, env, { after: pending.at });
  if (!context.ok) return context;
  const { manifest, action } = input;
  const row = find(context, pending.applicationId);
  if (row?.state !== 'submitting' || !matchesPending(row, pending)) return refuse('The Sheet does not show this attempt.');
  const checked = eligible(context, input, { claimed: true });
  if (!checked.ok) return checked;
  if (!ACTIONS[row.channel].includes(action)) return refuse('Name the one action about to be taken.');
  // Solving a challenge may send the form, so only the person finishes one.
  if (row.channel === 'web' && input.page?.captcha !== false && action !== 'handoff') return refuse('A challenge may be on this form. The only action is `handoff`, to the person.');
  if (row.channel === 'email' && checked.mailDay !== pending.mailDay) return refuse('The day changed since this email was counted.');
  const shown = row.channel === 'email' ? checkMessage(input.message, manifest) : checkPage(input.page, manifest, { given: givenFiles(context.root, row.applicationId), now: context.now });
  if (shown.prepareAgain) {
    // The next preparation, also of a retry, must not forget this reading.
    const known = knownUploads(context.root, context.store.applications, row.applicationId);
    saveUploads(context.root, row.applicationId, withReading(known, input.page.fields), context.now);
  }
  if (!shown.ok) return shown;
  if (!decide(context.root, row.applicationId, { kind: 'dispatch', attemptId: pending.attemptId, action, at: context.now })) return refuse('This attempt was already decided. Never act on it again.');
  return { ok: true, act: action, once: true, attemptId: pending.attemptId };
}

// What each outcome must say. One that says less is asked for again, because the
// first one recorded stays.
const OUTCOMES = { nativeSuccess: ['acknowledgement'], validationRejection: ['message', 'fields'], sentMessage: ['messageId', 'from', 'to', 'sentAt'], unknown: [] };
function incomplete(input) {
  const gap = lacks(input, ['outcome', 'outcome.kind']);
  if (gap) return gap;
  const { kind } = input.outcome;
  if (!Object.hasOwn(OUTCOMES, kind)) return refuse(`\`outcome.kind\` takes only these: ${Object.keys(OUTCOMES).join(', ')}.`);
  // An empty list says nothing either.
  const outcome = Object.fromEntries(Object.entries(input.outcome).map(([key, value]) => [key, Array.isArray(value) && !value.some((v) => oneLine(v)) ? null : value]));
  return lacks({ outcome }, OUTCOMES[kind].map((name) => `outcome.${name}`));
}

// What was observed, reduced to a state and its evidence. Anything short of
// explicit evidence is uncertain.
function judge(outcome, pending, now) {
  const web = pending.channel === 'web';
  const result = (state, kind, detail, more) => ({ state, attemptId: pending.attemptId, at: now, evidence: { at: now, kind, detail, ...more } });
  const said = oneLine(outcome?.acknowledgement);
  if (outcome?.kind === 'nativeSuccess' && web && said) return result('submitted', 'nativeSuccess', `${hostOf(pending.destination)} acknowledged this application`);
  if (outcome?.kind === 'validationRejection' && web && oneLine(outcome.message) && Array.isArray(outcome.fields) && outcome.fields.length && outcome.fields.every((f) => oneLine(f))) {
    return result('rejected', 'validationRejection', `The form refused: ${oneLine(outcome.fields.join(', '))}`);
  }
  if (outcome?.kind === 'sentMessage' && !web && checkSent(outcome, pending)) return result('emailed', 'sentMessage', `Sent to ${pending.destination}`, { messageId: outcome.messageId });
  return result('uncertain', 'interrupted', oneLine(outcome?.detail) || 'No explicit result was observed');
}

// Opens the Sheet for a step that writes proof here as well as cells there. After
// a takeover the proof belongs to the run that took over, which has read it or
// will: nothing may be added to it. `mine` is this run's claim, or why not.
function openLate(input, env, mine, advice) {
  if (!mine.ok && !mine.closed) return mine;
  const context = openRun(input, env, { late: true });
  const held = context.ok || context.held || (!context.lost && holdsHere(input, env));
  if (!held) return refuse(`${context.reason} Another run took over or this one was ended, so nothing was saved. ${advice}`, { lost: true });
  if (!mine.ok) return mine;
  if (context.ok || context.again) return context;
  // With what it lacks added, this same step goes on.
  return context.missing ? { ...context, held } : { ...context, held, reconcile: true };
}

export function finish(input, env) {
  const { applicationId, outcome } = input;
  const mine = ownClaim(input, env, applicationId);
  if (!mine.ok && !mine.closed) return mine;
  const { proof } = mine;
  const gap = !proof || proof.outcome ? null : incomplete(input);
  if (gap) return gap;
  if (proof && (proof.decision?.kind !== 'dispatch' || !proof.pending)) return refuse('No action was granted for this application.');
  // The person may answer about a form they were handed after any time.
  const context = openLate(input, env, mine, 'Tell the person what you saw. `tapjob-track` settles it in the run that goes on, by a receipt or by asking them.');
  if (!context.ok && !context.held) return context;
  // Both locks are this run's. What was seen is kept on this machine first,
  // whatever happens to the save in the Sheet.
  if (!proof.outcome) {
    writeOutcome(input.root, applicationId, judge(outcome, proof.pending, env.now));
    const shown = outcome?.acknowledgement ?? outcome?.message ?? (outcome?.messageId && `Sent message ${outcome.messageId}`);
    if (shown) writeConfirmation(input.root, applicationId, shown);
  }
  const saved = readProof(input.root, applicationId).outcome;
  if (saved === DAMAGED) return refuse('The result could not be saved on this machine.', { reconcile: true });
  if (!context.ok) return context;
  const row = find(context, applicationId);
  const { late } = context;
  if (row?.state === saved.state && row.attemptId === saved.attemptId) {
    const readable = planReadableUpdates(context.store, context.store, context.update);
    return { ok: true, state: saved.state, late, ...withBefore(readable.before), updates: [...readable.after, ...beat(context)] };
  }
  if (row?.state !== 'submitting' || !matchesPending(row, proof.pending)) return refuse('The Sheet no longer shows this attempt.', { reconcile: true });
  const allowed = checkTransition(row, saved.state, { evidence: [saved.evidence] });
  if (!allowed.ok) return { ...allowed, reconcile: true };
  const nextAction = { rejected: 'Correct the fields the form refused.', uncertain: 'Waiting for a receipt.' }[saved.state] ?? '';
  const changes = { evidence: withEvidence(row, saved.evidence), nextAction, updatedAt: context.now, state: saved.state };
  const afterStore = { ...context.store, applications: context.store.applications.map((a) => (a.applicationId === applicationId ? { ...a, ...changes } : a)) };
  const readable = planReadableUpdates(context.store, afterStore, context.update);
  return { ok: true, state: saved.state, late, ...withBefore(readable.before), updates: [...context.update('Applications', applicationId, changes), ...readable.after, ...beat(context)] };
}

export function abort(input, env) {
  const { applicationId, root } = input;
  const mine = ownClaim(input, env, applicationId);
  const context = openLate(input, env, mine, 'Do not act. The run that goes on settles this attempt with `tapjob-track`.');
  if (!context.ok && !context.held) return context;
  const { begun, pending } = mine.proof;
  const reason = oneLine(input.reason) || 'A last check failed';
  // Deciding first makes a later dispatch impossible, whatever happens next.
  if (!decide(root, applicationId, { kind: 'abort', attemptId: begun.attemptId, reason, at: env.now }) && readProof(root, applicationId).decision.kind !== 'abort') {
    return refuse('The action was already granted, so this attempt cannot be aborted.', { reconcile: true });
  }
  writeOutcome(root, applicationId, { state: 'aborted', attemptId: begun.attemptId, at: env.now, evidence: { at: env.now, kind: 'preDispatchAbort', detail: reason } });
  const { outcome } = readProof(root, applicationId);
  if (outcome.state !== 'aborted') return refuse('The result could not be saved on this machine.', { reconcile: true });
  const { evidence } = outcome;
  if (!context.ok) return context;
  const row = find(context, applicationId);
  if (row?.state === 'aborted' && row.attemptId === begun.attemptId) {
    const readable = planReadableUpdates(context.store, context.store, context.update);
    return { ok: true, ...withBefore(readable.before), updates: [...readable.after, ...beat(context)] };
  }

  // Nothing was dispatched, so an email's place in the day is free again.
  const changes = { mailDay: null, nextAction: `Prepare again: ${evidence.detail}`, updatedAt: context.now };
  let claimed = row;
  if (row?.state === 'prepared' && (!row.attemptId || row.attemptId === begun.attemptId)) {
    // Not saved as submitting yet: record the claim and its abort together.
    const identity = { attemptId: begun.attemptId, runId: begun.runId, proofDevice: begun.deviceId, proofPath: `proof/${applicationId}/`, attemptedAt: pending?.at ?? begun.at };
    const mailDay = row.channel === 'email' ? localDay(env.now, context.profile.timeZone) : null;
    const allowed = checkTransition({ ...row, blockers: [] }, 'submitting', { ...identity, mailDay });
    if (!allowed.ok) return { ...allowed, reconcile: true };
    claimed = { ...row, ...identity, state: 'submitting' };
    Object.assign(changes, identity);
  } else if (row?.state !== 'submitting' || !pending || !matchesPending(row, pending)) {
    return refuse('The Sheet does not show this attempt as expected.', { reconcile: true });
  }
  const allowed = checkTransition(claimed, 'aborted', { runId: input.runId, evidence: [evidence] });
  if (!allowed.ok) return { ...allowed, reconcile: true };
  const finalChanges = { ...changes, evidence: withEvidence(row, evidence), state: 'aborted' };
  const afterStore = { ...context.store, applications: context.store.applications.map((a) => (a.applicationId === applicationId ? { ...a, ...finalChanges } : a)) };
  const readable = planReadableUpdates(context.store, afterStore, context.update);
  return { ok: true, ...withBefore(readable.before), updates: [...context.update('Applications', applicationId, finalChanges), ...readable.after, ...beat(context)] };
}

export function close(input, env) {
  const { applicationId, root } = input;
  const mine = ownClaim(input, env, applicationId);
  if (!mine.ok) return mine;
  const { outcome } = mine.proof;
  if (!outcome || outcome === DAMAGED) return refuse('This attempt has no result to close.');
  const context = openRun(input, env, { after: outcome.at, late: true });
  if (!context.ok) return context;
  const row = find(context, applicationId);
  if (row?.state !== outcome.state || row.attemptId !== outcome.attemptId || !row.evidence.some((e) => e.kind === outcome.evidence.kind && e.at === outcome.evidence.at)) {
    return refuse('The Sheet does not show the result yet.', { reconcile: true });
  }
  closeClaim(root, applicationId, { state: row.state, at: context.now });
  return { ok: true, state: row.state, late: context.late };
}

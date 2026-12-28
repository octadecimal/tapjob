// Settling what earlier attempts left open. Nothing here acts on an employer's
// site or sends mail, and nothing here ever makes an attempt repeatable except
// the person's own finding that it did not go through.
import { ACCEPTED, checkTransition, covers, currentAttempt, manualConfirmation, namedAttempts, NEVER_DISPATCHED, parkedForManualCompletion, RESOLVED_NEGATIVE } from '../../shared/lib/states.mjs';
import { external } from '../../shared/lib/render.mjs';
import { digestOf, uuidFrom } from '../../shared/lib/digest.mjs';
import { isTime } from '../../shared/lib/values.mjs';
import { openRun, beat, lacks, mailRun, misused, refuse } from '../../shared/lib/context.mjs';
import { missingInput } from '../../shared/lib/schema.mjs';
import { closeClaim, contained, LINKED, readProof, scanProof, writeBothShown, writeShown } from '../../shared/lib/proof.mjs';
import { answered, attemptOf, conflictDigest, conflicts, disputed, madeAt, notedAt, pendingManualConfirmations, shownDispute, unexplained, usable } from '../../shared/lib/evidence.mjs';
import { CHECK_AFTER_HOURS, attemptedAt, canConfirmManual, dueForCheck, matchMessage, validMessage } from './receipts.mjs';
import { trackScreen } from './screen.mjs';
import { aboutAttempt, waitingForMail } from './searches.mjs';
import { NOT_ABOUT, confirmLook, forgetSearch, heldByMail, lastSearch, mailFirst, mayHaveAnswer, noteLook, noteSearch, openMail } from '../../shared/lib/late-mail.mjs';
import { mailSearches } from '../../shared/lib/mail-search.mjs';
import { NOT_SHOWN, ownMailbox, withAccount } from '../../shared/lib/mailbox.mjs';
import { planReadableUpdates } from '../../shared/lib/readable-status.mjs';

const withBefore = (before) => (before.length ? { before } : {});

const HOUR = 3600000;
const HOW_COMPLETE = '`complete` is true or false: true only when every page of every search was read and `unchecked` was empty.';
const FINDINGS = ['notSubmitted', 'inPortal', 'sentTwice', 'noConfirmation', 'about', 'notAbout'];
const NO_WORDS = 'It needs the person’s own words that it did or did not go through.';
const oneLine = (text, limit = 200) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

// Rows are changed in memory, one checked transition at a time, then saved once.
function draft(row) {
  const entry = { row: { ...row }, added: [], cells: {} };
  entry.move = (state, { evidence, ...cells } = {}) => {
    const added = evidence ? [evidence] : [];
    if (!checkTransition(entry.row, state, { ...cells, evidence: added }).ok) return false;
    entry.set({ ...cells, state });
    // A save cut short may have left this entry behind already.
    const fresh = added.filter((e) => !entry.row.evidence.some((old) => digestOf(old) === digestOf(e)));
    entry.added.push(...fresh);
    entry.row.evidence = [...entry.row.evidence, ...fresh];
    return true;
  };
  // Evidence that does not change the state.
  entry.note = (evidence) => {
    entry.added.push(evidence);
    entry.row.evidence = [...entry.row.evidence, evidence];
    entry.set({ state: entry.row.state });
  };
  // An acceptance changes nothing else about the attempt.
  entry.accept = (evidence) => {
    entry.note(evidence);
    entry.set({ nextAction: entry.row.nextAction });
  };
  entry.set = (cells) => {
    Object.assign(entry.row, cells);
    Object.assign(entry.cells, cells);
  };
  return entry;
}

// Finishes a save that was cut short after its evidence and before its state.
function finishSave(entry, now) {
  const { row } = entry;
  const last = row.evidence.at(-1);
  const manual = row.state === 'parked' && manualConfirmation(row);
  if (manual) {
    entry.move('confirmed', { evidence: manual, blockers: [], nextAction: '' });
    return;
  }
  if (last?.kind === 'contrary') entry.move('uncertain', { evidence: last });
  if (last?.kind !== 'portalRecord' || row.state === 'confirmed') return;
  const before = row.evidence.at(-2);
  if (RESOLVED_NEGATIVE.includes(row.state)) entry.move('uncertain', { evidence: before?.kind === 'contrary' ? before : { at: now, kind: 'contrary', detail: 'The person found it on the employer’s site after all' } });
  entry.move('confirmed', { evidence: last, nextAction: '' });
}

const DISPUTE = { kind: 'contrary', detail: 'Proof on this machine does not match the recorded result' };

// Turns a row that this machine's proof disputes uncertain, and notes why once.
function noteDispute(entry, proof, now) {
  const { row } = entry;
  if (!disputed(row, proof)) return;
  const evidence = { at: now, ...DISPUTE };
  if (row.state !== 'uncertain') entry.move('uncertain', { evidence });
  else if (notedAt(row) < 0) entry.note(evidence);
  // Noted earlier, by a save that was complete.
  else if (!entry.cells.state) return;
  entry.set({ nextAction: 'Records on this machine say something else. Look on the employer’s site.' });
}

// Brings one row in line with the proof on this machine. Doubt is uncertain.
// Answers false when only a person can sort it out.
function settle(entry, proof, now) {
  const { row } = entry;
  const uncertain = (kind, detail, cells = {}) => entry.move('uncertain', { ...cells, evidence: { at: now, kind, detail } });
  if (row.state === 'submitting') {
    const outcome = usable(proof?.outcome);
    const pending = usable(proof?.pending);
    const proven = outcome && pending && proof.decision?.kind === 'dispatch' && outcome.attemptId === row.attemptId
      && pending.attemptId === row.attemptId && pending.destination === row.destination && ['submitted', 'emailed', 'rejected'].includes(outcome.state);
    if (proven && entry.move(outcome.state, { evidence: outcome.evidence })) return true;
    return uncertain('interrupted', 'The attempt stopped without a recorded result');
  }
  const attemptId = proof && attemptOf(proof);
  if (['queued', 'parked', 'prepared'].includes(row.state)) {
    // An attempt ID on a row that never got to submitting is half a save.
    if (!proof && !row.attemptId) return true;
    const { blockers } = row;
    // Every step is a permitted one; blockers stay recorded beside the state.
    row.blockers = [];
    if (row.state !== 'prepared' && !entry.move('prepared')) return false;
    const pending = usable(proof?.pending);
    const begun = usable(proof?.begun);
    const moved = uncertain('interrupted', 'A claim was found without a recorded result', {
      proofDevice: begun?.deviceId ?? row.proofDevice, proofPath: begun ? `proof/${row.applicationId}/` : row.proofPath, attemptId: attemptId ?? row.attemptId, runId: begun?.runId ?? row.runId, attemptedAt: pending?.at ?? begun?.at ?? row.attemptedAt ?? now, mailDay: pending?.mailDay ?? row.mailDay,
    });
    row.blockers = blockers;
    return moved;
  }
  // Anything else that differs is a dispute, see noteDispute.
  return !proof || !unexplained(row, proof);
}

const SHOWS = { receipt: 'confirmed', delivery: 'delivered', contrary: 'uncertain' };

// What a matched message changes. A message already in the evidence changes
// nothing, unless a save was cut short right after it. twice: this job has more
// than one attempt that may have gone out.
function applyMessage(entry, { kind, messageId, receivedAt, from }, { twice, now }) {
  const { row } = entry;
  const known = row.evidence.find((e) => e.messageId === messageId);
  if (known) {
    if (known === row.evidence.at(-1) && row.state !== SHOWS[known.kind]) entry.move(SHOWS[known.kind], { evidence: known });
    return;
  }
  // A delivery notice says nothing once the message came back, unless it is later.
  const cameBack = row.evidence.some((e) => e.kind === 'contrary' && e.messageId && Date.parse(receivedAt) <= Date.parse(e.receivedAt));
  if (kind === 'delivery' && cameBack) return;
  const note = (as, detail) => ({ at: now, kind: as, detail: from ? `${detail} from ${from}` : detail, messageId, receivedAt });
  const contrary = () => entry.move('uncertain', { evidence: note('contrary', `Mail (${kind})`), nextAction: 'Mail suggests an earlier attempt did go through. Check it.' });
  if (kind === 'bounce') {
    if (['emailed', 'delivered'].includes(row.state)) entry.move('uncertain', { evidence: note('contrary', 'The email came back'), nextAction: 'The email came back. Check the address.' });
    // Accepting both must not rest on an email that came back.
    else if (row.state === 'uncertain' && twice) {
      entry.note(note('contrary', 'The email came back'));
      entry.set({ nextAction: 'The email came back. Check the address.' });
    }
  } else if (['receipt', 'delivery', 'rejection', 'interview'].includes(kind)) {
    if (RESOLVED_NEGATIVE.includes(row.state)) contrary();
    else if (kind === 'receipt') {
      const manual = row.state === 'parked';
      entry.move('confirmed', { evidence: { ...note('receipt', 'Receipt'), ...(manual && { manual: true }) }, nextAction: '', ...(manual && { blockers: [] }) });
    }
    else if (kind === 'delivery') entry.move('delivered', { evidence: note('delivery', 'Delivery notice'), nextAction: '' });
  }
}

const attemptsFor = (entries, jobId) => currentAttempt([...entries.values()].map((entry) => entry.row).filter((row) => row.jobId === jobId));

// Whether the person was shown a job's attempts as they are now. `before` is how
// they were read, so anything this call adds is shown first. One attempt needs
// no showing.
function shownBoth(before, now, root) {
  if (before.length < 2 && now.length < 2) return true;
  const digest = conflictDigest(now);
  return digest === conflictDigest(before) && now.every((row) => usable(readProof(root, row.applicationId).bothShown)?.digest === digest);
}
const SHOW_FIRST = 'Show the person this job under “Check first”, let them look, then record what they say.';

// Finishes accepting two attempts when the save stopped before the last of them.
function finishAcceptances(entries) {
  for (const jobId of new Set([...entries.values()].map((entry) => entry.row.jobId))) {
    const { conflict, sent } = attemptsFor(entries, jobId);
    const saved = conflict && sent.flatMap((row) => row.evidence).find((e) => covers(e, sent));
    if (!saved) continue;
    for (const row of sent) if (!row.evidence.some((e) => covers(e, sent))) entries.get(row.applicationId).accept(saved);
  }
}

// finding: { applicationId, finding: "sentTwice", statement }, for a job whose
// attempts both went out. It only ends that conflict: no state changes, and
// nothing becomes repeatable. Answers why it was not recorded, or null.
function acceptBoth(entries, { applicationId, statement }, { shown, root, now }) {
  const said = oneLine(statement);
  if (!said) return NO_WORDS;
  const entry = entries.get(applicationId);
  if (!entry) return 'There is no such application.';
  const { conflict, sent } = attemptsFor(entries, entry.row.jobId);
  if (!conflict || !sent.includes(entry.row)) return 'This is not one of two attempts waiting to be accepted.';
  const proofs = sent.map((row) => readProof(root, row.applicationId));
  if (sent.some((row, i) => proofs[i].open || disputed(row, proofs[i]))) return 'The record of one of these attempts on this machine is not settled. Settle that first.';
  if (!shown) return SHOW_FIRST;
  const evidence = { at: now, kind: ACCEPTED, detail: `The person looked and accepts both attempts: ${said}`, attempts: namedAttempts(sent) };
  for (const row of sent) entries.get(row.applicationId).accept(evidence);
  return null;
}

// Whether all mail since this attempt was searched, within the last hour.
const searchedFor = (row, search, now) => search?.complete === true && isTime(search.from) && isTime(search.through)
  && Date.parse(search.from) <= attemptedAt(row) && Date.parse(search.through) >= attemptedAt(row) && Date.parse(search.through) <= Date.parse(now) && Date.parse(now) - Date.parse(search.through) <= HOUR;

// The same, and since its result was recorded.
const searchedAfter = (row, search, now) => searchedFor(row, search, now) && Date.parse(search.through) >= Date.parse(row.updatedAt);

// finding: { applicationId, finding: "notSubmitted" | "inPortal" | "noConfirmation",
// statement }, after the person looked, or "about" | "notAbout" with the messageId of
// mail that may be about it. `noMail` is their word that no confirmation came, for where a
// search proves nothing. Answers why it was not recorded, or null.
function applyFinding(entry, { finding, statement, messageId, noMail }, { mail, search, blind, searchable, saysSent, proof, twice, shown, manual, deviceId, now }) {
  const said = oneLine(statement);
  if (!FINDINGS.includes(finding) || !said) return NO_WORDS;
  if (!entry) return 'There is no such application.';
  const { row } = entry;
  if (finding === 'inPortal') {
    if (row.state === 'parked' && !manual) return 'The original manual application could not be identified safely.';
    if (RESOLVED_NEGATIVE.includes(row.state)) entry.move('uncertain', { evidence: { at: now, kind: 'contrary', detail: 'The person found it on the employer’s site after all' } });
    const moved = entry.move('confirmed', { evidence: { at: now, kind: 'portalRecord', detail: `The person saw it on the employer’s site: ${said}`, ...(manual && { manual: true }) }, nextAction: '', ...(manual && { blockers: [] }) });
    return moved ? null : 'This application is not waiting for a check.';
  }
  // Their word where mail could not be searched. It changes no state.
  if (finding === 'noConfirmation') {
    if (!mayHaveAnswer(row)) return 'This application is not one that is known not to have gone through.';
    if (saysSent) return 'Mail from the employer says it did go through.';
    if (mail().length) return 'A message may be about this one. Ask the person about that message first.';
    if (search?.complete === true && searchable && !blind) return searchedAfter(row, search, now) ? 'Mail was searched for this one, and that search counts.' : 'That search does not cover this attempt. Search mail again.';
    if (typeof search?.complete !== 'boolean') return 'Search mail first. Their word counts only where it cannot be searched.';
    entry.note({ at: now, kind: 'personNoConfirmation', detail: said });
    return null;
  }
  // Only about a message that was saved before, so that they were asked.
  if (['about', 'notAbout'].includes(finding)) {
    const reply = mayHaveAnswer(row) && mail().find((one) => one.messageId === messageId && !one.isNew);
    if (!reply) return 'There is no open question about that message for this application.';
    if (finding === 'notAbout') entry.note({ at: now, kind: NOT_ABOUT, detail: said, replyId: reply.replyId });
    else entry.move('uncertain', { evidence: { at: now, kind: 'contrary', detail: `The person says mail (${reply.kind}) is about this one: ${said}`, messageId, receivedAt: reply.receivedAt }, nextAction: 'Mail suggests an earlier attempt did go through. Check it.' });
    return null;
  }
  if (row.state !== 'uncertain') return 'This application is not waiting for a check.';
  if (twice) return 'The person accepted that both attempts on this job may have gone out.';
  // Ending one of two attempts ends their conflict, so it needs the same look.
  if (!shown) return SHOW_FIRST;
  if (!dueForCheck(row, now)) return `A receipt can still arrive. Check again ${CHECK_AFTER_HOURS} hours after the attempt.`;
  if (!searchedFor(row, search, now)) return 'Mail has not been checked completely since the attempt.';
  if (blind && !oneLine(noMail)) return 'The mail search found nothing, and nothing showed that it was made in the person’s own mailbox. Ask them whether a confirmation came, and add what they say as `noMail` beside `statement`.';
    if (saysSent) return 'Mail from the employer says it did go through.';
  if (disputed(row, proof) && !shownDispute(row, proof)) return 'Records on this machine say something else. Ask the person to look once more, then record it.';
  const next = madeAt(row, proof, deviceId) === 'here' ? 'It can be tried again.' : 'This computer cannot repeat it, so apply by hand on the employer’s site.';
  entry.move('failed', { evidence: { at: now, kind: 'personNotSubmitted', detail: blind ? `${said} About their mail: ${oneLine(noMail)}` : said }, nextAction: `Known not to have gone through. ${next}` });
  return null;
}

// input adds { messages?, search?: { complete, from, through }, findings?, mailbox? },
// `mailbox` only in Claude Code (see ownMailbox).
export function reconcile(input, env) {
  forgetSearch(input, env);
  const context = openRun(input, env);
  if (!context.ok) return context;
  const { store, profile, root, now } = context;
  // Asked for here, where it is known, and not only once `reconciled` needs it.
  if ((input.search || input.messages?.length) && typeof input.search?.complete !== 'boolean') return missingInput([input.search ? 'search.complete' : 'search'], HOW_COMPLETE);
  // Mail that was searched to the end has an answer, even an empty one.
  const gap = input.search?.complete === true ? lacks(input, ['messages']) : null;
  if (gap) return gap;
  const { findings = [], search } = input;
  if (!Array.isArray(input.messages ?? [])) return misused('A message is incomplete. Read it again.');
  const { messages, unnamed } = withAccount(mailRun(context), input.messages ?? []);
  if (!messages.every(validMessage)) return misused('A message is incomplete. Read it again.');
  if (messages.some((m) => m.account !== profile.mailbox)) return refuse('A message comes from another account.');
  if (!Array.isArray(findings)) return misused('The findings could not be read.');

  // Finding nothing counts only in a mailbox shown to be theirs.
  const empty = search?.complete === true && !messages.length && waitingForMail(context).length > 0;
  const mailbox = empty || unnamed || (context.session && input.mailbox) ? ownMailbox(mailRun(context), input.mailbox) : { own: true };
  if (mailbox.missing) return mailbox;
  if (unnamed && !mailbox.own) return refuse(NOT_SHOWN);
  const blind = empty && !mailbox.own;

  const proofs = scanProof(root);
  const entries = new Map(store.applications.map((row) => [row.applicationId, draft(row)]));
  const stuck = proofs.filter((proof) => !entries.has(proof.applicationId)).map((proof) => proof.applicationId);
  for (const [id, entry] of entries) {
    const proof = proofs.find((p) => p.applicationId === id) ?? null;
    finishSave(entry, now);
    if (!settle(entry, proof, now)) stuck.push(id);
    noteDispute(entry, proof, now);
  }
  finishAcceptances(entries);

  const currentRows = () => [...entries.values()].map((entry) => entry.row);
  const canConfirm = (row, applications) => canConfirmManual(row, { ...store, applications }, now);
  const apply = (applicationId, message, saved = false) => {
    const entry = entries.get(applicationId);
    if (entry.row.state === 'parked' && !(saved ? parkedForManualCompletion(entry.row) : canConfirm(entry.row, currentRows()))) return;
    applyMessage(entry, message, { twice: attemptsFor(entries, entry.row.jobId).sent.length > 1, now });
  };
  // Replies saved by a run that stopped before it updated the application.
  for (const reply of store.replies) {
    if (reply.match === 'matched' && reply.applicationId) apply(reply.applicationId, reply, true);
  }
  const seen = new Set(store.replies.map((reply) => reply.messageId));
  const added = [];
  for (const message of [...messages].sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))) {
    if (seen.has(message.messageId)) continue;
    seen.add(message.messageId);
    const rows = currentRows();
    const manual = message.kind === 'receipt' ? rows.filter((row) => canConfirm(row, rows)).map((row) => row.applicationId) : [];
    const found = matchMessage(message, rows, store.jobs, manual);
    if (found.match === 'unmatched') continue;
    const from = external(message.from.split('@').at(-1).replace(/[^a-z0-9.-]/gi, ''), 80);
    added.push({
      replyId: uuidFrom(`reply ${message.messageId}`), applicationId: found.applicationId ?? null, messageId: message.messageId, kind: message.kind,
      receivedAt: message.receivedAt, match: found.match, evidence: found.candidates.map((applicationId) => ({ at: now, kind: 'candidate', detail: 'Could be this application', applicationId, from })),
    });
    if (found.applicationId) apply(found.applicationId, { ...message, from });
  }

  const replies = [...store.replies, ...added];
  const searchable = ({ row }) => mailSearches([aboutAttempt(row, store)]).unchecked.length === 0;
  // Mail nobody could tell was about this one, and what they said is.
  const mailFor = ({ row }) => openMail(replies, [...entries.values()].map((entry) => entry.row), row).map((reply) => ({ ...reply, isNew: added.includes(reply) }));
  const saidAbout = ({ row }) => replies.some((reply) => reply.match === 'ambiguous' && row.evidence.some((e) => e.kind === 'contrary' && e.messageId === reply.messageId));
  const looked = {};
  const refused = [];
  // Accepting goes first: it needs the attempts exactly as they were shown.
  const isAcceptance = (item) => item?.finding === 'sentTwice';
  // Compared once, so that several findings from one look can go together.
  const shown = new Map([...Map.groupBy(store.applications, (row) => row.jobId)].map(([jobId, rows]) => (
    [jobId, shownBoth(currentAttempt(rows).sent, attemptsFor(entries, jobId).sent, root)]
  )));
  for (const item of [...findings.filter(isAcceptance), ...findings.filter((other) => !isAcceptance(other))]) {
    const entry = entries.get(item?.applicationId);
    const pair = entry && attemptsFor(entries, entry.row.jobId);
    const reason = isAcceptance(item) ? acceptBoth(entries, item, { shown: shown.get(entry?.row.jobId), root, now }) : applyFinding(entry, item ?? {}, {
      search, blind, searchable: Boolean(entry) && searchable(entry), saysSent: answered(replies, item?.applicationId) || (Boolean(entry) && saidAbout(entry)), mail: () => mailFor(entry), proof: proofs.find((p) => p.applicationId === item?.applicationId),
      twice: Boolean(pair) && pair.sent.length > 1 && !pair.conflict, shown: shown.get(entry?.row.jobId),
      manual: entry && canConfirm(entry.row, currentRows()),
      deviceId: context.owner.deviceId, now,
    });
    if (reason) refused.push({ applicationId: item?.applicationId, reason });
    else if (item.finding === 'noConfirmation') looked[item.applicationId] = 'person';
  }

  const updates = [];
  const changed = [];
  for (const [id, { cells, added: evidence }] of entries) {
    if (!Object.keys(cells).length) continue;
    const { state, ...rest } = cells;
    const before = store.applications.find((row) => row.applicationId === id);
    if (state === 'uncertain') rest.nextAction ??= 'Waiting for a receipt.';
    // The state goes last, so a save cut short is found again.
    const recorded = { evidence: [...before.evidence, ...evidence] };
    updates.push(...context.update('Applications', id, before.state === 'parked' && state === 'confirmed'
      ? { ...recorded, ...rest, updatedAt: now, state } : { ...rest, ...recorded, updatedAt: now, state }));
    changed.push({ applicationId: id, from: before.state, to: state });
  }
  for (const [id, entry] of entries) {
    if (mayHaveAnswer(entry.row) && searchedAfter(entry.row, search, now) && searchable(entry) && !blind) looked[id] ??= 'mail';
  }
  const afterStore = { ...store, applications: [...entries.values()].map((e) => e.row), replies };
  const readable = planReadableUpdates(store, afterStore, context.update);
  noteSearch(context, search);
  noteLook(context, { ids: looked, failed: search?.complete === false || blind, states: Object.fromEntries(changed.map(({ applicationId, to }) => [applicationId, to])), replies: added.map((one) => one.replyId) });
  return {
    ok: true,
    ...withBefore(readable.before),
    updates: [...updates, ...readable.after, ...beat(context)],
    appends: added.map((record) => context.append('Replies', record)),
    changed, refused, needsPerson: stuck,
  };
}

// After saving: reads the Sheet back, closes the claims it settles and reports.
// Proof that disputes the Sheet, open or closed, is shown and stops everything
// else. An open claim stays open until the dispute is settled.
export function reconciled(input, env) {
  const context = openRun(input, env);
  if (!context.ok) return context;
  // Left out, it is what `reconcile` was told of the same search.
  const known = lastSearch(context);
  const isSame = known && ['from', 'through'].every((key) => [undefined, known[key]].includes(input.search?.[key]));
  const search = { ...input.search, complete: input.search?.complete === undefined && isSame ? known.complete : input.search?.complete };
  if (typeof search.complete !== 'boolean') return missingInput([input.search ? 'search.complete' : 'search'], HOW_COMPLETE);
  const { store, root, now } = context;
  const stuck = [];
  const settled = [];
  const disputes = [];
  const unsaved = () => misused('The Sheet does not show the results yet. Save them, then read it again.');
  for (const proof of scanProof(root)) {
    const row = store.applications.find((a) => a.applicationId === proof.applicationId);
    if (unexplained(row, proof)) stuck.push(proof.applicationId);
    else if (row.state === 'submitting' || (NEVER_DISPATCHED.includes(row.state) && row.state !== 'aborted')) return unsaved();
    else if (disputed(row, proof)) {
      if (row.state !== 'uncertain' || notedAt(row) < 0) return unsaved();
      disputes.push(row);
    } else if (proof.open) settled.push([proof.applicationId, row.state]);
  }
  if (store.applications.some((row) => row.state === 'submitting') || pendingManualConfirmations(store).length) return unsaved();
  const twice = conflicts(store.applications);
  const pairs = twice.map((jobId) => currentAttempt(store.applications.filter((row) => row.jobId === jobId)).sent);
  if ([...disputes, ...pairs.flat()].some((row) => !contained(root, row.applicationId))) return refuse(LINKED);
  for (const [id, state] of settled) closeClaim(root, id, { state, at: now });
  const first = [
    ...twice.map((jobId) => ({ jobId, why: 'Two attempts may both have gone out' })),
    ...disputes.map(({ jobId }) => ({ jobId, why: 'The record on this machine says something else' })),
  ];
  // Made before it is marked as shown, so a failure here leaves no such mark.
  const screen = trackScreen(context, { search, stuck: stuck.length, first });
  for (const row of disputes) writeShown(root, row.applicationId, { at: row.evidence[notedAt(row)].at });
  for (const sent of pairs) for (const { applicationId } of sent) writeBothShown(root, applicationId, { digest: conflictDigest(sent), at: now });
  confirmLook(context);
  const late = mailFirst(context);
  return { ok: true, needsPerson: [...stuck, ...disputes.map((row) => row.applicationId)], ...heldByMail(context, late), screen };
}

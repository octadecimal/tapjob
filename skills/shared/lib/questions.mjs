// What a parked job still waits for, worked out from the saved answers as they
// are now, and always for that one job: its country, employer, application and
// form. `resolveDemographic`, which preparing uses, decides. Nothing here is
// saved, so no answer given, corrected or withdrawn can leave it out of date.
//
// The Sheet has no column for what a form asked, so parking keeps that, and only
// that, in one `waiting` entry of the application's `evidence`:
//   { at, kind: 'waiting', detail, jurisdiction, asks: [ask] }
// An ask is one thing the form could not get. Its demographic fields are all there,
// with `met` where an answer was found, because that answer may be withdrawn:
//   { answerId }                       a question of its own
//   { answerId, field, required, met?, boxes?, question?, choices? }
//                                      a demographic field. The wording is left
//                                      out where the Answers row has the same
//   { answerId, still: 'unticked' }    the answer does not tick a required box
//   { answerId, still: 'blank' }       the answer is to leave a required field blank
//   { answerIds, still: 'disagree' }   other answers that disagree
import { DECLINE, LEAVE_BLANK, usable } from './answers.mjs';
import { questionFor, resolveDemographic, topicField } from './demographics.mjs';
import { digestOf } from './digest.mjs';
import { external } from './render.mjs';

const WAITING = 'waiting';
const demographic = (a) => a.scope.field.startsWith('demographics.');
// The standing choice from setup. Blank, it says to ask; it is no question itself.
const standing = (a) => a.scope.field === 'demographics';
const noted = (row) => row.evidence.findLast((e) => e.kind === WAITING);
const ticks = (value) => /^(yes|true)$/i.test(value.trim());

// The evidence of an application with what it waits for now, or with nothing.
export function withWaiting(evidence, { at, jurisdiction, asks }) {
  const rest = evidence.filter((e) => e.kind !== WAITING);
  return asks ? [...rest, { at, kind: WAITING, detail: 'What the form asked', jurisdiction: jurisdiction || '', asks }] : rest;
}

// A saved question as an ask, without the form it was asked for.
const askOf = (a) => ({ answerId: a.answerId, ...(demographic(a) && { field: topicField(a.scope.field), required: false }) });

// How one ask stands: `open` with its question, `held` while the person must act
// in another way, `anew` when preparing has to ask it in new words, or `over`.
function stand(answers, row, employerKey, jurisdiction, ask) {
  const find = (id) => answers.find((a) => a.answerId === id);
  const saved = find(ask.answerId);
  if (ask.still === 'disagree') {
    const said = ask.answerIds.map(find).filter((a) => a && usable(a)).map((a) => a.value.trim().toLowerCase());
    return new Set(said).size > 1 ? { is: 'held', now: said } : { is: 'over', now: said };
  }
  if (!ask.field) {
    if (!saved || !usable(saved)) return saved ? { is: 'open', answer: saved } : { is: 'over' };
    const blank = [LEAVE_BLANK, DECLINE].includes(saved.value);
    const held = (ask.still === 'unticked' && !ticks(saved.value)) || (ask.still === 'blank' && blank);
    return { is: held ? 'held' : 'over', now: saved.value };
  }
  const need = {
    field: ask.field, question: ask.question ?? saved?.question, choices: ask.choices ?? saved?.choices, required: ask.required, ...(ask.boxes && { boxes: true }),
    jurisdiction, employerKey, applicationId: row.applicationId,
  };
  const found = resolveDemographic(answers, need);
  if (found.status === 'refused') return { is: 'over' };
  if (found.status === 'answered') return { is: ask.still === 'unticked' && found.value !== 'Yes' ? 'held' : 'over', now: found.value };
  const { answerId, scope } = questionFor(need, found);
  const answer = find(answerId);
  if (!answer) return { is: 'anew', now: answerId };
  return { is: 'open', answer, insists: found.status === 'insists' && scope, ...(found.status === 'disputed' && { over: found.answers }) };
}

// { open, held, due, asks, mark } of one parked application. `open` lists its
// questions as { answer, insists?, over? }: `insists` is the scope of the answer
// when the form takes no blank, and `over` the answers that disagree. It is `due`
// once preparing it again would get further. `asks` is what stays to be noted when it is parked again without
// reading its form, and `mark` changes with every change in how it stands.
export function judge({ answers, jobs }, row) {
  const note = noted(row);
  const linked = row.answerIds.map((id) => answers.find((a) => a.answerId === id));
  const known = (id) => note?.asks.some((ask) => ask.answerId === id);
  const asks = [
    ...(note?.asks ?? []),
    // A question somebody linked by hand, or that an earlier form asked.
    ...linked.filter((a) => a.value === '' && !standing(a) && !known(a.answerId) && !(note && demographic(a))).map(askOf),
  ];
  const { employerKey } = jobs.find((j) => j.jobId === row.jobId);
  const all = asks.map((ask) => ({ ask, ...stand(answers, row, employerKey, note?.jurisdiction ?? '', ask) }));
  const open = [...new Map(all.filter((one) => one.is === 'open').map((one) => [one.answer.answerId, one])).values()];
  const held = all.filter((one) => one.is === 'held');
  return {
    open, held, asks: all.map((one) => (one.is === 'over' ? { ...one.ask, met: true } : one.ask)).filter((ask) => !ask.met || ask.field),
    // Without a note nobody knows what stopped it, so it is looked at again.
    due: open.length === 0 && held.length === 0 && (note ? all.some((one) => one.is === 'anew' || !one.ask.met) : row.blockers.includes('question')),
    mark: digestOf(all.map((one) => [one.ask, one.is, one.now ?? null, one.answer?.answerId ?? null])).slice(0, 16),
  };
}

// Every open question once: { answer, rows, insists, over }, with the parked
// `applications` that still need it.
export function openQuestions(store, applications = store.applications) {
  const found = new Map();
  for (const row of applications.filter((one) => one.state === 'parked')) {
    for (const { answer, insists, over } of judge(store, row).open) {
      const one = found.get(answer.answerId) ?? { answer, rows: [], insists: false, over: [] };
      found.set(answer.answerId, { ...one, rows: [...one.rows, row], insists: one.insists || insists, over: over ?? one.over });
    }
  }
  return store.answers.flatMap((a) => found.get(a.answerId) ?? []);
}

// Whether a question that no job waits for is open, by its own scope alone.
export function isOpen(answers, a) {
  if (usable(a) || standing(a)) return false;
  if (!demographic(a)) return a.value === '';
  const { jurisdiction, recipient, applicationId = '' } = a.scope;
  const row = { applicationId };
  return stand(answers, row, Array.isArray(recipient) ? recipient[0] : '', jurisdiction === 'any' ? '' : jurisdiction, askOf(a)).answer?.answerId === a.answerId;
}

// What a parked job needs, for a screen: its open questions in words, then its
// other blockers by name. A `question` blocker without one is `ready` to go on,
// or is what the person must do instead, as parking said.
export function needed(store, row, ready) {
  if (row.state !== 'parked') return row.blockers;
  const { open, due } = judge(store, row);
  const asked = open.map(({ answer, insists }) => `Question: ${external(answer.question, 80)}${insists ? ' (cannot be left blank)' : ''}`);
  const others = row.blockers.filter((b) => b !== 'question');
  const act = row.blockers.includes('question') && !open.length ? [due ? ready : `Decide: ${external(row.nextAction, 160)}`] : [];
  return [...asked, ...act, ...others];
}

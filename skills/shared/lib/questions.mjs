// What a parked job still waits for, worked out from the saved answers as they
// are now, and always for that one job: its country, employer, application and
// form. `resolveDemographic`, which preparing uses, decides. Nothing here is
// saved, so no answer given, corrected or withdrawn can leave it out of date.
//
// The Sheet has no column for what a form asked, so preparing keeps that, and only
// that, in one `waiting` entry of the application's `evidence`. No other step
// writes it, so parking a job again for something else leaves it as it is:
//   { at, kind: 'waiting', detail, jurisdiction, asks: [ask] }
// An ask is one thing the form could not get. Its demographic fields are all there,
// with `met` where an answer was found then, because it may be withdrawn:
//   { answerId }                       a question of its own
//   { answerId, field, required, met?, boxes?, question?, choices? }
//                                      a demographic field. The wording is left
//                                      out where the Answers row has the same
//   { answerId, still: 'unticked' }    the answer does not tick a required box
//   { answerId, still: 'blank' }       the answer is to leave a required field blank
//   { answerId, still: 'unfit', was }  the answer is nothing the field can take, with
//                                      a digest of it. Any other is tried
//   { answerIds, still: 'disagree' }   other answers that disagree
//   { still: 'decide' }                something no answer settles
// `say` is what the person must do about one with `still`, `of` a mark of what the
// field asks and where, and `unseen` says that the last reading did not reach it.
import { DECLINE, LEAVE_BLANK, matchAnswer, normal, usable } from './answers.mjs';
import { questionFor, resolveDemographic, topicField, UNNAMED } from './demographics.mjs';
import { digestOf } from './digest.mjs';
import { external } from './render.mjs';
import { RESOLVED_NEGATIVE } from './states.mjs';
import { stopsRetry } from './history.mjs';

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

// What an earlier reading of the form noted, and the country then.
export const earlier = (row) => ({ asks: noted(row)?.asks ?? [], jurisdiction: noted(row)?.jurisdiction ?? '' });

// A saved question as an ask, without the form it was asked for. One that names
// its question and is for one application was asked because its form takes no blank.
const askOf = (a) => ({
  answerId: a.answerId,
  ...(demographic(a) && { field: topicField(a.scope.field), required: a.scope.reuse === 'application' && !a.question.includes(UNNAMED) }),
});

// How one ask stands: `open` with its question, `held` while the person must act
// in another way, `anew` when preparing has to ask it in new words, or `over`.
function stand(answers, row, employerKey, jurisdiction, ask) {
  if (ask.still === 'decide') return { is: 'held' };
  const find = (id) => answers.find((a) => a.answerId === id);
  const saved = find(ask.answerId);
  // All the answers to what a saved row asks, as preparing would see them.
  const match = ({ scope: { field, jurisdiction: country }, choices }) => matchAnswer(country === 'any' ? answers : answers.filter((a) => a.scope.jurisdiction === country),
    { field, choices, jurisdiction, employerKey, applicationId: row.applicationId });
  if (ask.still === 'disagree') {
    const rows = ask.answerIds.map(find).filter(Boolean);
    // One that was added since may disagree with those that are left.
    const others = rows.map(match).find((one) => one.status === 'ambiguous')?.answers ?? [];
    const said = [...new Set([...rows, ...others])].filter(usable).map((a) => normal(a.value));
    return new Set(said).size > 1 ? { is: 'held', now: said } : { is: 'over', now: said };
  }
  if (!ask.field) {
    if (!saved) return { is: 'over' };
    // Another row may answer the same question by now, or disagree, as preparing
    // would see.
    const found = match(saved);
    if (found.status === 'ambiguous') return { is: 'anew', now: found.answers.map((a) => a.value) };
    if (found.status !== 'answered' && !usable(saved)) return { is: 'open', answer: found.answer ?? saved };
    const { value } = found.status === 'answered' ? found.answer : saved;
    const held = (ask.still === 'unticked' && !ticks(value)) || (ask.still === 'blank' && [LEAVE_BLANK, DECLINE].includes(value))
      || (ask.still === 'unfit' && digestOf(normal(value)) === ask.was);
    return { is: held ? 'held' : 'over', now: value };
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

// What preparing noted, and the open questions an application is linked to besides:
// by hand, or by a version that kept no note.
function asksOf(answers, row) {
  const { asks } = earlier(row);
  const known = (a) => asks.some((ask) => ask.answerId === a.answerId || ask.answerIds?.includes(a.answerId) || (demographic(a) && ask.field === topicField(a.scope.field)));
  const linked = row.answerIds.map((id) => answers.find((a) => a.answerId === id));
  return [...asks, ...linked.filter((a) => a.value === '' && !standing(a) && !known(a)).map(askOf)];
}

// Where the job is, or '' when unknown. Without a note the answers it is linked
// to may say so, if they name one country.
function countryOf(answers, row) {
  const note = noted(row);
  if (note) return note.jurisdiction;
  const named = new Set(row.answerIds.map((id) => answers.find((a) => a.answerId === id).scope.jurisdiction).filter((one) => one && one !== 'any'));
  return named.size === 1 ? [...named][0] : '';
}

// { open, held, due, mark } of one parked application. `open` lists its questions
// as { answer, insists?, over?, unseen }: `insists` is the scope of the answer when
// the form takes no blank, `over` the answers that disagree, and `unseen` whether
// the last reading reached none of the fields that ask it. `held` lists what the
// person must do instead. It is `due` once preparing it again would get further,
// and `mark` changes with every change in how it stands.
export function judge({ answers, jobs }, row) {
  const { employerKey } = jobs.find((j) => j.jobId === row.jobId);
  const country = countryOf(answers, row);
  const all = asksOf(answers, row).map((ask) => ({ ask, ...stand(answers, row, employerKey, country, ask) }));
  const asking = all.filter((one) => one.is === 'open');
  const open = [...new Map(asking.map((one) => [one.answer.answerId, one])).values()]
    .map((one) => ({ ...one, unseen: asking.filter(({ answer }) => answer === one.answer).every(({ ask }) => ask.unseen === true) }));
  const held = all.filter((one) => one.is === 'held');
  return {
    open, held,
    // A question that stopped it and is neither open nor held is answered.
    due: open.length === 0 && held.length === 0 && (row.blockers.includes('question') || all.some((one) => one.is === 'anew' || !one.ask.met)),
    mark: digestOf([
      all.map((one) => [{ ...one.ask, unseen: undefined }, one.is, one.now ?? null, one.answer?.answerId ?? null]),
      // An answered question that was only linked is no longer among them.
      row.answerIds.map((id) => [id, answers.find((a) => a.answerId === id).value]),
    ]).slice(0, 16),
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
// what they must do instead, then its other blockers by name. A `question` blocker
// without either is `ready` to go on. An attempt that may be made again needs its
// history settled first.
export function needed(store, row, ready, now) {
  if (RESOLVED_NEGATIVE.includes(row.state) && stopsRetry(store, row, now)) return [...new Set(['history', ...row.blockers])];
  if (row.state !== 'parked') return row.blockers;
  const { open, held, due } = judge(store, row);
  const asked = open.map(({ answer, insists }) => `Question: ${external(answer.question, 80)}${insists ? ' (cannot be left blank)' : ''}`);
  const others = row.blockers.filter((b) => b !== 'question');
  const act = held.map(({ ask }) => `Decide: ${external(ask.say ?? row.nextAction, 200)}`);
  if (due && row.blockers.includes('question')) act.push(ready);
  return [...asked, ...new Set(act), ...others];
}

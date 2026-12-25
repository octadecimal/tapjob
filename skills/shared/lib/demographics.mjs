// Reuses a saved demographic answer when a form words the same options another
// way. A wrong answer sent to an employer is the worst result here, so an option
// counts only when it is in this fixed list, and anything unclear is asked.
//
// Each entry is one meaning and the wordings that say exactly that. Two entries
// are never the same answer, however close. Wordings are written as `plain`
// leaves them: lower case, no accents or punctuation, "&" as "and", "don't" as
// "do not".
import { DECLINE, LEAVE_BLANK, scopeApplies } from './answers.mjs';

const RACES = {
  white: ['white', 'caucasian', 'white or caucasian', 'caucasian or white', 'white caucasian'],
  black: ['black', 'african american', 'black or african american', 'black african american', 'african american or black', 'african american black'],
  asian: ['asian'],
  americanIndian: ['american indian or alaska native', 'american indian or alaskan native', 'american indian alaska native', 'american indian alaskan native', 'american indian and alaska native', 'native american or alaska native', 'native american or alaskan native', 'native american alaska native'],
  pacificIslander: ['native hawaiian or other pacific islander', 'native hawaiian or pacific islander', 'native hawaiian other pacific islander', 'native hawaiian pacific islander', 'native hawaiian and other pacific islander'],
  middleEastern: ['middle eastern or north african', 'middle eastern north african'],
  several: ['two or more races', 'two or more', 'multiracial', 'multi racial'],
};
const HISPANIC = ['hispanic or latino', 'hispanic latino', 'latino or hispanic', 'hispanic or latinx', 'hispanic latinx', 'hispanic or latino a', 'hispanic or latina o', 'hispanic or latino of any race'];
const NOT_HISPANIC = ['not hispanic or latino', 'not hispanic latino', 'not hispanic', 'non hispanic', 'non hispanic or latino', 'non hispanic latino'];

export const MEANINGS = {
  gender: {
    woman: ['woman', 'female', 'women', 'f', 'i identify as a woman', 'i identify as female'],
    man: ['man', 'male', 'men', 'm', 'i identify as a man', 'i identify as male'],
    nonBinary: ['non binary', 'nonbinary', 'non binary person', 'i identify as non binary'],
  },
  sex: { female: ['female', 'f'], male: ['male', 'm'], intersex: ['intersex'] },
  transgender: {
    yes: ['i identify as transgender', 'yes i identify as transgender', 'i am transgender', 'yes i am transgender'],
    no: ['i do not identify as transgender', 'no i do not identify as transgender', 'i am not transgender', 'no i am not transgender'],
  },
  sexualOrientation: {
    heterosexual: ['heterosexual', 'straight', 'heterosexual straight', 'straight heterosexual', 'heterosexual or straight', 'straight or heterosexual'],
    gay: ['gay'],
    lesbian: ['lesbian'],
    gayOrLesbian: ['gay or lesbian', 'lesbian or gay', 'gay lesbian', 'lesbian gay'],
    bisexual: ['bisexual'],
    pansexual: ['pansexual'],
    asexual: ['asexual'],
    queer: ['queer'],
  },
  pronouns: {
    she: ['she her', 'she her hers'],
    he: ['he him', 'he him his'],
    they: ['they them', 'they them theirs'],
    sheThey: ['she they'],
    heThey: ['he they'],
  },
  race: RACES,
  ethnicity: {
    hispanic: [...HISPANIC, 'hispanic', 'yes i am hispanic or latino', 'yes hispanic or latino', 'i am hispanic or latino'],
    notHispanic: [...NOT_HISPANIC, 'no i am not hispanic or latino', 'no not hispanic or latino', 'i am not hispanic or latino'],
  },
  // Race and ethnicity in one question. "White" and "White (not Hispanic or
  // Latino)" stay apart.
  raceAndEthnicity: {
    hispanic: HISPANIC,
    ...RACES,
    ...Object.fromEntries(Object.entries(RACES).map(([name, said]) => [`${name}NotHispanic`, said.flatMap((one) => NOT_HISPANIC.map((not) => `${one} ${not}`))])),
  },
  // The protected categories of US law are not the same as having served.
  veteran: {
    protected: [
      'i am a protected veteran', 'yes i am a protected veteran', 'protected veteran', 'i identify as a protected veteran',
      'i identify as one or more of the classifications of a protected veteran', 'i identify as one or more of the classifications of protected veteran',
      'i identify as one or more of the classifications of protected veterans', 'i identify as one or more of the classifications of protected veteran listed above',
      'i identify as one or more of the classifications of a protected veteran listed above', 'i identify as one or more of the classifications of protected veterans listed above',
    ],
    notProtected: ['i am not a protected veteran', 'no i am not a protected veteran', 'not a protected veteran'],
    veteranNotProtected: ['i identify as a veteran just not a protected veteran', 'i am a veteran but not a protected veteran'],
    veteran: ['i am a veteran', 'yes i am a veteran', 'veteran'],
    notVeteran: ['i am not a veteran', 'no i am not a veteran', 'not a veteran', 'non veteran'],
  },
  // The US form asks about now and the past together. Asking about now alone is
  // another question.
  disability: {
    nowOrBefore: [
      'yes i have a disability or have had one in the past', 'i have a disability or have had one in the past', 'yes i have a disability or previously had a disability',
      'yes i have a disability or have a history record of having a disability', 'yes i have a disability or have a history or record of having a disability',
    ],
    never: [
      'no i do not have a disability and have not had one in the past', 'i do not have a disability and have not had one in the past',
      'no i do not have a disability or a history record of having a disability', 'no i do not have a disability or a history or record of having a disability',
    ],
    now: ['yes i have a disability', 'i have a disability'],
    notNow: ['no i do not have a disability', 'i do not have a disability'],
  },
};

// Meanings that can both be true of one person. Where a form offers both,
// neither is clearly the one.
const OVERLAPS = {
  sexualOrientation: [['gay', 'gayOrLesbian'], ['lesbian', 'gayOrLesbian'], ['queer', 'gay'], ['queer', 'lesbian'], ['queer', 'gayOrLesbian'], ['queer', 'bisexual'], ['queer', 'pansexual'], ['bisexual', 'pansexual']],
  pronouns: [['she', 'sheThey'], ['they', 'sheThey'], ['he', 'heThey'], ['they', 'heThey']],
  raceAndEthnicity: Object.keys(RACES).map((name) => [name, `${name}NotHispanic`]),
  veteran: [['protected', 'veteran'], ['veteranNotProtected', 'veteran'], ['veteranNotProtected', 'notProtected'], ['notVeteran', 'notProtected']],
  disability: [['now', 'nowOrBefore'], ['notNow', 'never']],
};

// Options a form may add to those the person chose from, without describing them
// more exactly than their answer does. Topics that are not here have none: "Two
// or more races", or a kind of veteran, may be the better answer.
const ADDED = {
  gender: { woman: ['man', 'nonBinary'], man: ['woman', 'nonBinary'], nonBinary: ['woman', 'man'] },
  sexualOrientation: { heterosexual: ['gay', 'lesbian', 'gayOrLesbian', 'bisexual', 'pansexual', 'queer'] },
  pronouns: { she: ['he', 'they', 'heThey'], he: ['she', 'they', 'sheThey'], they: ['she', 'he'] },
};

// What a bare "Yes" and "No" say, by the exact question.
const ASKED = {
  transgender: { yes: 'yes', no: 'no', by: ['do you identify as transgender', 'are you transgender'] },
  ethnicity: { yes: 'hispanic', no: 'notHispanic', by: ['are you hispanic or latino', 'are you hispanic latino', 'do you identify as hispanic or latino', 'do you identify as hispanic latino'] },
  veteran: [
    { yes: 'veteran', no: 'notVeteran', by: ['are you a veteran'] },
    { yes: 'protected', no: 'notProtected', by: ['are you a protected veteran', 'do you identify as a protected veteran'] },
  ],
  disability: { yes: 'now', no: 'notNow', by: ['do you have a disability'] },
};

// The topics a question speaks of. It must not speak of another one.
const MENTIONS = {
  gender: /\bgender\b/, sex: /\bsex\b/, transgender: /\b(transgender|trans)\b/, sexualOrientation: /\bsexual/, pronouns: /\bpronouns?\b/,
  race: /\brac(e|ial)\b/, ethnicity: /\bethnic|hispanic|latin[aox]/, veteran: /\bveteran|military|armed forces/, disability: /\bdisab/,
};
const PARTS = { raceAndEthnicity: ['race', 'ethnicity'] };
// A question plainly asks about the person only when every word of it is one of
// these. Anything more, such as a spouse, birth or a "not", may turn it around.
const WORDS = new Set((`gender sex sexual orientation identity pronoun pronouns transgender race racial ethnicity ethnic hispanic latino latina latinx
  veteran veterans protected military disability status group category background origin
  a an and are as best choose demographic demographics describe describes do for form from identification identify indicate information is
  my of one option options or please preferred question select self specify state tell that the these following to us voluntary we what which with
  you your yourself i am how`).split(/\s+/));
const direct = (words) => words !== '' && words.split(' ').every((word) => WORDS.has(word));

export const plain = (said) => String(said ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/['\u2018\u2019\u02bc`]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\bdont\b/g, 'do not').replace(/\bim\b/g, 'i am').replace(/\s+/g, ' ').trim();
const question = (said) => plain(said).replace(/( (optional|required|voluntary))+$/, '');
const bare = (said) => /^(yes|no|true|false|y|n)$/.test(plain(said));

const DECLINES = new RegExp('^(i )?(would )?(decline|prefer not|choose not|do not wish|do not want|rather not|am not willing)'
  + '( (to )?(answer|say|disclose|state|specify|share|identify|self identify|respond|provide|self disclose)'
  + '( (this|the|my|at|for|time|protected|information|question|gender|sex|race|ethnicity|veteran|disability|status|identity|orientation|sexual|pronouns))*)?$');
export const declines = (option) => DECLINES.test(plain(option));
// "Other" and the like, which describe nobody whom a listed option describes.
const other = (words) => new RegExp('^((some |an)?other|another|a different|something else|not listed|none of (the above|these)|(i )?(prefer|would like|want) to self (describe|identify)|self describe)'
  + '( (gender|sex|race|ethnicity|identity|sexual|orientation|pronouns|option|not listed|here|above|please|specify|describe|as))*$').test(words);
const placeholder = (words) => /^((please )?(select|choose)( (one|an option|an answer))?)?$/.test(words);
// The US form explains each race after its name.
const named = (words) => words.replace(/ (a person (having origins in|of cuban)|all persons who identify with more than one) .*$/, '');

const meaningOf = (topic, option, asked) => {
  const words = named(plain(option));
  if (bare(words)) return asked?.[words];
  return Object.entries(MEANINGS[topic] ?? {}).find(([, said]) => said.includes(words))?.[0];
};

// What one question with its options, or none, offers. `clear` when every option
// is known and it plainly asks about this topic. `unsure` holds the meanings that
// another option beside them fits too.
function read(topic, asks, choices) {
  const words = question(asks);
  const asked = [ASKED[topic] ?? []].flat().find(({ by }) => by.includes(words));
  const spoken = Object.keys(MENTIONS).filter((name) => MENTIONS[name].test(words));
  const own = PARTS[topic] ?? [topic];
  const plainly = asked !== undefined || (direct(words) && spoken.length > 0 && spoken.every((name) => own.includes(name)));
  const offers = { asked, direct: plainly, bare: choices.some(bare), declining: choices.filter(declines), options: new Map(), clear: plainly && Object.hasOwn(MEANINGS, topic) };
  if (!offers.clear) return offers;
  for (const option of choices) {
    if (declines(option) || placeholder(plain(option))) continue;
    const meaning = meaningOf(topic, option, asked);
    if (meaning && !offers.options.has(meaning)) offers.options.set(meaning, option);
    else if (meaning || !other(plain(option))) offers.clear = false;
  }
  offers.unsure = new Set((OVERLAPS[topic] ?? []).filter((pair) => pair.every((one) => offers.options.has(one))).flat());
  return offers;
}

const normal = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
const setOf = (choices) => [...new Set(choices.map(normal))].sort().join('\u0000');
export const sameQuestion = (a, b) => normal(a) === normal(b) || (question(a) !== '' && question(a) === question(b));

// The answers that follow the person's answer to one question, as { answer,
// value }: open questions it settles, and those it settled before, with '' for
// one it no longer does. `value` is that question's own option.
export const followsFrom = (answerId) => `same as answer ${answerId}`;
export function followers(answers, given) {
  return answers.filter((a) => a.answerId !== given.answerId && a.scope.field === given.scope.field && (a.value === '' || a.source === followsFrom(given.answerId))
    && [a, given].every(({ scope }) => scope.jurisdiction === 'any' && scope.recipient === 'any' && scope.reuse === 'reusable')).flatMap((answer) => {
    const others = answers.filter((a) => a.answerId !== answer.answerId && a.answerId !== given.answerId && a.source !== followsFrom(given.answerId));
    const found = matchDemographic([given, ...others], { field: given.scope.field, question: answer.question, choices: answer.choices, jurisdiction: '', employerKey: '', applicationId: '' });
    const value = found.status === 'answered' ? found.value : '';
    return value === answer.value ? [] : [{ answer, value }];
  });
}

// Whether a new question needs its wording kept to tell it from others.
export function dependsOnWording(field, asks, choices) {
  const offers = read(field.slice('demographics.'.length), asks, choices);
  return !offers.clear || offers.bare;
}

// need: { field: 'demographics.<topic>', question, choices, jurisdiction,
// employerKey, applicationId }. Returns { status, answer, value }:
//   answered   value is the form's own option, LEAVE_BLANK, DECLINE or, without
//              options, the saved text
//   ambiguous  `answers` disagree
//   waiting    the same question is open already
//   none
// `real` says that a real answer is saved that does not clearly fit this form.
export function matchDemographic(answers, need) {
  const topic = need.field.slice('demographics.'.length);
  const choices = need.choices ?? [];
  const form = read(topic, need.question, choices);
  const rows = answers.filter((a) => a.scope.field === need.field && scopeApplies(a.scope, need)).map((answer) => {
    const offers = read(topic, answer.question, answer.choices);
    // "Yes" as free text says nothing without its question.
    const byQuestion = offers.bare || form.bare || bare(answer.value);
    const same = setOf(answer.choices) === setOf(choices)
      && (sameQuestion(answer.question, need.question) || (offers.direct && form.direct && !byQuestion));
    return { answer, offers, same };
  });

  const usable = rows.filter(({ answer: a }) => a.value !== ''
    && (!a.choices.length || [LEAVE_BLANK, DECLINE, ...a.choices].map(normal).includes(normal(a.value))));
  const real = [];
  for (const row of usable) {
    const { answer: { value, choices: from }, offers, same } = row;
    if (value === LEAVE_BLANK || value === DECLINE) row.choice = value;
    else if (from.length && declines(value)) row.choice = DECLINE;
    if (row.choice) row.value = same ? row.choice : undefined;
    else {
      row.said = meaningOf(topic, value, offers.asked);
      if (same) row.value = choices.length ? choices.find((c) => normal(c) === normal(value)) : value;
      // A tick or a bare "Yes" is no answer to another question.
      if (offers.direct && !(bare(value) && !offers.asked)) real.push(row);
    }
  }
  const offered = ({ answer, offers }, meaning) => !answer.choices.length || offers.options.has(meaning);
  for (const row of real) {
    // What this form offers more must not describe the person better, and no
    // other answer may have passed over what this one says.
    if (row.same || !row.said || !row.offers.clear || !form.clear || form.unsure.has(row.said) || row.offers.unsure.has(row.said)) continue;
    if (![...form.options.keys()].every((one) => offered(row, one) || ADDED[topic]?.[row.said]?.includes(one))) continue;
    if (real.some((one) => one.said !== row.said && offered(one, row.said))) continue;
    row.value = choices.length ? form.options.get(row.said) : row.answer.value;
  }

  const fitting = usable.filter((row) => row.value !== undefined);
  const differ = (a, b) => (a.value !== undefined && b.value !== undefined && normal(a.value) !== normal(b.value))
    // Each was offered what the other says, and says something else.
    || (a.said && b.said && a.said !== b.said && offered(a, b.said) && offered(b, a.said));
  const clash = usable.flatMap((a, i) => usable.slice(i + 1).filter((b) => differ(a, b)).flatMap((b) => [a.answer, b.answer]));
  if (clash.length) return { status: 'ambiguous', answers: [...new Set(clash)] };
  if (fitting.length) {
    // Its own form first, then the same meaning.
    const best = fitting.find((row) => row.same) ?? fitting[0];
    return { status: 'answered', answer: best.answer, value: best.value };
  }
  const open = rows.find(({ answer, offers, same }) => answer.value === '' && (same
    || (offers.clear && form.clear && !form.unsure.size && answer.choices.length > 0 && [...form.options.keys()].every((one) => offers.options.has(one)))));
  const given = usable.some((row) => !row.choice && !(bare(row.answer.value) && !row.offers.asked));
  // A choice to decline or leave blank, made on another form, is for the topic
  // while there is no answer to it.
  const [choice, ...more] = given ? [] : usable.filter((row) => row.choice);
  if (choice && more.every((row) => row.choice === choice.choice)) return { status: 'answered', answer: choice.answer, value: choice.choice };
  return { status: open ? 'waiting' : 'none', answer: open?.answer, real: given };
}

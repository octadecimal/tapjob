// Reuses a saved demographic answer when a form words the same options another
// way. A wrong answer sent to an employer is the worst result here, so an option
// counts only when it is in this fixed list, and anything unclear is asked.
//
// Each entry is one meaning and the wordings that say exactly that. Two entries
// are never the same answer, however close. Wordings are written as `plain`
// leaves them: lower case, no accents or punctuation, "&" as "and", "don't" as
// "do not".
import { DECLINE, LEAVE_BLANK, matchAnswer, scopeApplies, usable as counts } from './answers.mjs';
import { questionId, uuidFrom } from './digest.mjs';

const RACES = {
  white: ['white', 'caucasian', 'white or caucasian', 'caucasian or white', 'white caucasian'],
  black: ['black'],
  africanAmerican: ['african american'],
  blackOrAfricanAmerican: ['black or african american', 'black african american', 'african american or black', 'african american black'],
  asian: ['asian'],
  americanIndian: ['american indian'],
  alaskaNative: ['alaska native', 'alaskan native'],
  americanIndianOrAlaskaNative: [
    'american indian or alaska native', 'american indian or alaskan native', 'american indian alaska native', 'american indian alaskan native',
    'american indian and alaska native', 'native american or alaska native', 'native american or alaskan native', 'native american alaska native',
  ],
  nativeHawaiian: ['native hawaiian'],
  pacificIslander: ['pacific islander'],
  hawaiianOrPacificIslander: [
    'native hawaiian or other pacific islander', 'native hawaiian or pacific islander', 'native hawaiian other pacific islander',
    'native hawaiian pacific islander', 'native hawaiian and other pacific islander',
  ],
  middleEastern: ['middle eastern'],
  northAfrican: ['north african'],
  middleEasternOrNorthAfrican: ['middle eastern or north african', 'middle eastern north african'],
  several: ['two or more races', 'two or more', 'multiracial', 'multi racial'],
};
const HISPANIC = {
  hispanic: ['hispanic'],
  latino: ['latino', 'latina', 'latinx', 'latino a', 'latina o'],
  hispanicOrLatino: ['hispanic or latino', 'hispanic latino', 'latino or hispanic', 'hispanic or latinx', 'hispanic latinx', 'hispanic or latino a', 'hispanic or latina o', 'hispanic or latino of any race'],
};
const NOT_HISPANIC = {
  NotHispanic: ['not hispanic', 'non hispanic'],
  NotHispanicOrLatino: ['not hispanic or latino', 'not hispanic latino', 'non hispanic or latino', 'non hispanic latino'],
};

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
    hispanic: HISPANIC.hispanic,
    latino: HISPANIC.latino,
    hispanicOrLatino: [...HISPANIC.hispanicOrLatino, 'yes i am hispanic or latino', 'yes hispanic or latino', 'i am hispanic or latino'],
    notHispanic: NOT_HISPANIC.NotHispanic,
    notHispanicOrLatino: [...NOT_HISPANIC.NotHispanicOrLatino, 'no i am not hispanic or latino', 'no not hispanic or latino', 'i am not hispanic or latino'],
  },
  // Race and ethnicity in one question. "White" and "White (not Hispanic or
  // Latino)" stay apart.
  raceAndEthnicity: {
    ...HISPANIC,
    ...RACES,
    ...Object.fromEntries(Object.entries(RACES).flatMap(([name, said]) => Object.entries(NOT_HISPANIC)
      .map(([not, words]) => [`${name}${not}`, said.flatMap((one) => words.map((word) => `${one} ${word}`))]))),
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
// The last three have no list: only their own question and options match.
export const TOPICS = [...Object.keys(MEANINGS), 'sexAndGender', 'ageRange', 'religion'];

// The broader standard categories that are certainly true too. Never the reverse.
const WIDER_RACE = {
  black: 'blackOrAfricanAmerican', africanAmerican: 'blackOrAfricanAmerican',
  americanIndian: 'americanIndianOrAlaskaNative', alaskaNative: 'americanIndianOrAlaskaNative',
  nativeHawaiian: 'hawaiianOrPacificIslander', pacificIslander: 'hawaiianOrPacificIslander',
  middleEastern: 'middleEasternOrNorthAfrican', northAfrican: 'middleEasternOrNorthAfrican',
};
const WIDER_HISPANIC = { hispanic: ['hispanicOrLatino'], latino: ['hispanicOrLatino'] };
export const BROADER = {
  race: Object.fromEntries(Object.entries(WIDER_RACE).map(([name, wide]) => [name, [wide]])),
  ethnicity: { ...WIDER_HISPANIC, notHispanicOrLatino: ['notHispanic'] },
  raceAndEthnicity: {
    ...WIDER_HISPANIC,
    ...Object.fromEntries(Object.keys(RACES).flatMap((name) => {
      const wide = WIDER_RACE[name] ? [WIDER_RACE[name]] : [];
      return [
        [name, wide],
        [`${name}NotHispanic`, wide.map((one) => `${one}NotHispanic`)],
        [`${name}NotHispanicOrLatino`, [`${name}NotHispanic`, ...wide.flatMap((one) => [`${one}NotHispanicOrLatino`, `${one}NotHispanic`])]],
      ];
    })),
  },
  sexualOrientation: { gay: ['gayOrLesbian'], lesbian: ['gayOrLesbian'] },
  veteran: { protected: ['veteran'], veteranNotProtected: ['veteran', 'notProtected'], notVeteran: ['notProtected'] },
  disability: { now: ['nowOrBefore'], never: ['notNow'] },
};
const broader = (topic, one) => BROADER[topic]?.[one] ?? [];
const related = (topic, a, b) => a === b || broader(topic, a).includes(b) || broader(topic, b).includes(a);

// Other meanings that can both be true of one person. Where a form offers both,
// neither is clearly the one.
const OVERLAPS = {
  sexualOrientation: [['queer', 'gay'], ['queer', 'lesbian'], ['queer', 'gayOrLesbian'], ['queer', 'bisexual'], ['queer', 'pansexual'], ['bisexual', 'pansexual']],
  pronouns: [['she', 'sheThey'], ['they', 'sheThey'], ['he', 'heThey'], ['they', 'heThey']],
  raceAndEthnicity: Object.keys(RACES).flatMap((name) => Object.keys(NOT_HISPANIC).map((not) => [name, `${name}${not}`])),
};

// Options a form may add to those the person chose from, without describing them
// more exactly than their answer does. What is not here may be the better answer,
// such as "Two or more races".
const ADDED = {
  gender: { woman: ['man', 'nonBinary'], man: ['woman', 'nonBinary'], nonBinary: ['woman', 'man'] },
  sexualOrientation: { heterosexual: ['gay', 'lesbian', 'gayOrLesbian', 'bisexual', 'pansexual', 'queer'] },
  pronouns: { she: ['he', 'they', 'heThey'], he: ['she', 'they', 'sheThey'], they: ['she', 'he'] },
  transgender: { yes: ['no'], no: ['yes'] },
  ethnicity: {
    hispanic: ['notHispanic', 'notHispanicOrLatino'], latino: ['notHispanicOrLatino'], hispanicOrLatino: ['notHispanicOrLatino'],
    notHispanicOrLatino: ['hispanic', 'latino', 'hispanicOrLatino'], notHispanic: ['hispanic'],
  },
  veteran: {
    protected: ['notVeteran', 'notProtected', 'veteranNotProtected'], veteranNotProtected: ['protected', 'notVeteran'], veteran: ['notVeteran'],
    notVeteran: ['protected', 'veteran', 'veteranNotProtected'], notProtected: ['protected'],
  },
  disability: { now: ['notNow', 'never'], nowOrBefore: ['never'], never: ['now', 'nowOrBefore'], notNow: ['now'] },
};
const harmless = (topic, said, one) => ADDED[topic]?.[said]?.includes(one) === true;
// Topics of plain facts: two answers contradict each other when ADDED says that
// one rules the other out, whatever else was offered. In these, some answers are
// a "no" underneath.
const FACTS = { transgender: /^no$/, ethnicity: /^not/, veteran: /^not/, disability: /^(never|notNow)$/ };
// Questions that ask for the opposite.
const REVERSED = { transgender: /\bcisgender\b|\bsame\b.*\b(birth|born|registered|assigned)\b/ };

// What a bare "Yes" and "No" say, by the exact question.
const ASKED = {
  transgender: [{ yes: 'yes', no: 'no', by: ['do you identify as transgender', 'are you transgender'] }],
  ethnicity: [
    {
      yes: 'hispanicOrLatino',
      no: 'notHispanicOrLatino',
      by: [
        ...HISPANIC.hispanicOrLatino, 'are you of hispanic or latino origin', 'are you of hispanic latino origin', 'are you of hispanic or latino ethnicity',
        ...['are you', 'do you identify as', 'do you consider yourself', 'do you consider yourself to be'].flatMap((ask) => HISPANIC.hispanicOrLatino.map((said) => `${ask} ${said}`)),
      ],
    },
    { yes: 'hispanic', no: 'notHispanic', by: ['are you hispanic', 'do you identify as hispanic', 'are you of hispanic origin'] },
  ],
  veteran: [
    { yes: 'veteran', no: 'notVeteran', by: ['are you a veteran', 'do you identify as a veteran'] },
    { yes: 'protected', no: 'notProtected', by: ['are you a protected veteran', 'do you identify as a protected veteran'] },
  ],
  disability: [{ yes: 'now', no: 'notNow', by: ['do you have a disability'] }],
};

// The topics a question speaks of. It must not speak of another one.
const MENTIONS = {
  gender: /\bgender\b/, sex: /\bsex\b/, transgender: /\b(transgender|trans)\b/, sexualOrientation: /\bsexual/, pronouns: /\bpronouns?\b/,
  race: /\brac(e|ial)\b/, ethnicity: /\bethnic|hispanic|latin[aox]/, veteran: /\bveteran|military|armed forces/, disability: /\bdisab/,
};
const PARTS = { raceAndEthnicity: ['race', 'ethnicity'] };
// A question plainly asks about the person only when every word of it is one of
// these. Anything more, such as a spouse, birth, a country, a force or a "not",
// makes it another question.
const WORDS = new Set((`gender sex sexual orientation identity pronoun pronouns transgender race racial ethnicity ethnic hispanic latino latina latinx
  veteran veterans protected disability status group category background origin
  a an and are as best choose closely demographic demographics describe describes do for form from identification identify indicate information is most
  my of one option options or personal please question select self specify state that the these to voluntary we what which with would
  you your yourself i am how eeo eeoc vevraa`).split(/\s+/));
// Instructions and form numbers around a question, whole.
const AROUND = new RegExp(['(form )?cc 305', 'omb (control )?(number|no) 1250 0005', 'expires \\d{1,2} \\d{1,2} \\d{4}', '(select|choose|check|mark|tick) (all|any) (that|which) apply',
  'select one or more', 'tell us', 'preferred(?= pronouns)'].map((words) => `\\b${words}\\b`).join('|'), 'g');
// Words at the end of a question that only say to choose. The options may still
// say it all, after nothing else or the text of the US forms.
const CHOOSE = new RegExp('(^| )(please )?((indicate by )?(checking|selecting) the appropriate (box|option)|(check|select|choose|tick|mark) (only )?(one|an option|one option|one answer'
  + '|(one (of|from) )?the (boxes|options|statements|following|following (boxes|options|statements))))( of the (boxes|options|statements|following( (boxes|options|statements))?))?( below| that applies( to you)?| that best describes you)*$');
// Words that turn around what the options say, where the form asks to choose: in that
// sentence or the one before. The lists of form CC-305 are "not limited to" theirs.
const AROUND_ASKING = /(?<=[^A-Z][.!?\u2026]["\u201d)]?)\s+(?=["\u201c(]?\p{Lu})/u;
const TURNS = /\b(not|no|never|none|nobody|neither|nor|except|excluding|unless|without|cannot|other than)\b|n['\u2019]t\b/i;
const turned = (asks) => TURNS.test(asks.split(AROUND_ASKING).filter((one) => /\p{L}/u.test(one)).slice(-2).join(' ')
  .replace(/\bnot (limited to|currently using drugs illegally)\b|\bno\.? ?(?=\d)/gi, ' '));
const US_FORM = /\bcc 305\b|\b1250 0005\b|\bvevraa\b|\bvietnam era veterans\b|\bfederal contractors?\b/;
const FIRST_PERSON = /^((yes|no) )?i (am|have|had|do|identify|belong)\b/;
const direct = (words) => words !== '' && words.split(' ').every((word) => WORDS.has(word));

// For comparing. Only ordinary punctuation goes: any other sign stays, so "❌
// Veteran", "¬Hispanic" and "Male*" are not the words alone.
export const plain = (said) => String(said ?? '').normalize('NFC').replace(/\p{L}/gu, (one) => one.normalize('NFKD').replace(/\p{M}/gu, '')).toLowerCase()
  .replace(/\bi['\u2018\u2019\u02bc`]d\b/g, 'i would').replace(/['\u2018\u2019\u02bc`]/g, '').replace(/&/g, ' and ')
  .replace(/[\s.,;:"\u201c\u201d()[\]/_\-\u2010\u2011\u2013\u2014\u2022\u2026]+/g, ' ')
  .replace(/\bdont\b/g, 'do not').replace(/\bim\b/g, 'i am').replace(/\s+/g, ' ').trim();
// A question may carry a star for "required".
const question = (said) => plain(String(said ?? '').replace(/[*?]/g, ' ').replace(/!+\s*$/, '')).replace(/( (optional|required|voluntary))+$/, '');
const YES = /^(yes|true|y)$/;
const NO = /^(no|false|n)$/;
const bare = (said) => YES.test(plain(said)) || NO.test(plain(said));

const DECLINES = new RegExp('^(i )?(would )?((decline|declined|prefer not)|(decline|declined|prefer not|prefer to not|choose not|do not wish|do not want|do not care|rather not|am not willing)'
  + '( to)? (answer|say|disclose|state|specify|share|identify|self identify|respond|provide|self disclose)'
  + '( (or|this|the|my|at|for|time|protected|information|question|gender|sex|race|ethnicity|veteran|disability|status|identity|orientation|sexual|pronouns))*)$');
export const declines = (option) => DECLINES.test(plain(option)) || plain(option) === 'not declared';
// "Other" and the like, which describe nobody whom a listed option describes.
const OTHER = new RegExp('^((some |an)?other|another|a different|something else|not listed|none of (the above|these)|(i )?(prefer|would like|want) to self (describe|identify)|self describe)'
  + '( (gender|sex|race|ethnicity|identity|sexual|orientation|pronouns|option|not listed|here|above|please|specify|describe|as))*$');
const PLACEHOLDER = /^((please )?(select|choose)( (one|an option|an answer))?)?$/;
// Options that say nothing about anybody a listed option describes.
const aside = (option) => declines(option) || PLACEHOLDER.test(plain(option)) || OTHER.test(plain(option));

// The US forms explain some options after their names, in these words only.
const OUT_OF = 'a person having origins in any of the';
const ASIA = `${OUT_OF} original peoples of the far east southeast asia or the indian subcontinent`;
const DEFINED = {
  white: [`${OUT_OF} original peoples of europe the middle east or north africa`],
  blackOrAfricanAmerican: [`${OUT_OF} black racial groups of africa`],
  asian: [ASIA, ...['including for example', 'for example', 'including'].map((such) => `${ASIA} ${such} cambodia china india japan korea malaysia pakistan the philippine islands thailand and vietnam`)],
  americanIndianOrAlaskaNative: ['maintain', 'maintains', 'maintain a', 'maintains a']
    .map((keeps) => `${OUT_OF} original peoples of north and south america including central america and who ${keeps} tribal affiliation or community attachment`),
  hawaiianOrPacificIslander: ['peoples', 'original peoples'].map((who) => `${OUT_OF} ${who} of hawaii guam samoa or other pacific islands`),
  several: ['above five races', 'above races', 'above'].map((which) => `all persons who identify with more than one of the ${which}`),
  hispanicOrLatino: ['a person of cuban mexican puerto rican south or central american or other spanish culture or origin regardless of race'],
};
const called = (topic, words) => Object.entries(MEANINGS[topic] ?? {}).find(([, said]) => said.includes(words))?.[0];
const meaningOf = (topic, option, asked) => {
  const words = plain(option);
  if (bare(option)) return asked?.[YES.test(words) ? 'yes' : 'no'];
  for (const [what, texts] of Object.entries(DEFINED)) {
    const text = texts.find((one) => words.endsWith(` ${one}`));
    const name = text && called(topic, words.slice(0, -text.length - 1));
    if (name) return name.replace(/NotHispanic(OrLatino)?$/, '') === what ? name : undefined;
  }
  return called(topic, words);
};

// The field of a question asked because saved answers disagree.
const DISPUTED = '/asked';
// Boxes whose question the form does not give are asked for one application only.
export const UNNAMED = 'the form gives no question for these boxes';
// Begins the field name of whatever a form asks about somebody else. An answer to it
// says nothing about the applicant and serves that one application.
export const ABOUT_OTHERS = 'question.somebodyElse.';
const topicOf = (field) => field.slice('demographics.'.length).replace(DISPUTED, '');
const whole = (words) => new RegExp(words.map((one) => `\\b(${one})\\b`).join('|'));
const LEGAL = whole(['(authori[sz]ed|authori[sz]ation|eligib\\w*|permitted|permit|right) to work', 'work (authori[sz]ation|permit|visa|eligibility|status)', 'visas?', 'sponsor(ed|s|ship|ing)?',
  'immigra\\w+', 'citizen(s|ship)?', 'nationality', 'salary', 'wages?', 'remuneration', '(expected|desired|current|target) (pay|compensation)', '(pay|compensation) (expect\\w*|range|requirements?)',
  '(18|21) (years )?(of age )?(or|and) (older|over)', '(at least|over) (18|21)', 'legal age']);
const CONSENT = whole(['consent', 'i (agree|authori[sz]e|acknowledge)']);
// Why a field is not a demographic question, or ''. The answer to one goes to
// every employer in every country.
export function notDemographic(field, asks, choices = []) {
  if (!field.startsWith('demographics.') || !TOPICS.includes(field.slice('demographics.'.length))) return `"${field}" is not a demographic topic`;
  return [asks, ...choices].some((said) => LEGAL.test(plain(said))) || CONSENT.test(plain(asks)) ? `This is not a question about "${field}"` : '';
}

const tidy = (s) => String(s).trim().replace(/\s+/g, ' ');
const normal = (s) => tidy(s).toLowerCase();
const setOf = (choices, by = normal) => [...new Set(choices.map(by))].sort().join('\u0000');
// "Male" and "MALE" in one list: only their own spelling tells them apart.
const variants = (choices) => new Set(choices.map(tidy)).size > new Set(choices.map(normal)).size;
const sameSet = (a, b) => setOf(a) === setOf(b) && (!(variants(a) || variants(b)) || setOf(a, tidy) === setOf(b, tidy));
// The option a value names, in the form's own spelling, or undefined.
export function optionFor(choices, value) {
  const alike = choices.filter((one) => normal(one) === normal(value));
  return alike.find((one) => tidy(one) === tidy(value)) ?? (variants(alike) ? undefined : alike[0]);
}
export const sameQuestion = (a, b) => normal(a) === normal(b) || (question(a) !== '' && question(a) === question(b));

// What one question with its options, or none, offers. `known` when the list has
// every option, and `clear` when it also plainly asks about this topic. `options`
// holds the known ones by meaning, `twice` the meanings of two different options,
// and `unsure` those that another option beside them may have too.
function read(topic, asks, choices) {
  // Less the mark of a question that was cut.
  const full = question(String(asks ?? '').replace(/ #[0-9a-f]{8}$/, ''));
  const chosen = full.replace(CHOOSE, '').trim();
  const words = (chosen || full).replace(AROUND, ' ').replace(/\s+/g, ' ').trim();
  const asked = ASKED[topic]?.find(({ by }) => by.includes(words));
  const spoken = Object.keys(MENTIONS).filter((name) => MENTIONS[name].test(words));
  const own = PARTS[topic] ?? [topic];
  const plainly = asked !== undefined || (direct(words) && spoken.length > 0 && spoken.every((name) => own.includes(name)));
  const offers = { asked, direct: plainly, bare: choices.some(bare), options: new Map(), twice: new Set(), known: Object.hasOwn(MEANINGS, topic) };
  for (const option of choices) {
    const meaning = meaningOf(topic, option, asked);
    if (!meaning) offers.known &&= aside(option);
    else if (!offers.options.has(meaning)) offers.options.set(meaning, option);
    else if (tidy(offers.options.get(meaning)) !== tidy(option)) offers.twice.add(meaning);
  }
  offers.clear = plainly && offers.known;
  // The options name the topic by themselves, in whole first-person sentences.
  offers.told = chosen !== full && !turned(String(asks ?? '').replace(/ #[0-9a-f]{8}$/, '')) && (!chosen || direct(words) || US_FORM.test(chosen)) && offers.known && offers.options.size > 1 && choices.every((one) => aside(one) || FIRST_PERSON.test(plain(one)));
  offers.unsure = new Set((OVERLAPS[topic] ?? []).filter((pair) => pair.every((one) => offers.options.has(one))).flat());
  return offers;
}

// Whether a new question needs its wording kept to tell it from others.
export function dependsOnWording(field, asks, choices) {
  const offers = read(topicOf(field), asks, choices);
  return !offers.clear || offers.bare || variants(choices);
}

// The choice to leave blank or decline that a saved answer makes, if it makes one.
const choiceOf = ({ value, choices, source }) => {
  if (value === LEAVE_BLANK || value === DECLINE) return value;
  if ((choices.length || source === 'setup') && declines(value)) return DECLINE;
};

// One saved answer: what it says (`said`), rules out (`denies`) or chooses not to
// say (`choice`), and what its form offered.
function understand(topic, answer) {
  const { value, choices } = answer;
  const row = { answer, offers: read(topic, answer.question, choices), bare: bare(value) };
  row.choice = choiceOf(answer);
  if (!row.choice) row.said = meaningOf(topic, value, row.offers.asked);
  if (row.bare && !row.offers.asked) {
    // A tick or a bare "Yes" speaks of its own label only.
    row.tick = YES.test(plain(value)) ? 'yes' : 'no';
    const label = called(topic, question(answer.question).replace(/^(are you|do you identify as|i am|i identify as)( an?)? /, ''));
    if (label) row[row.tick === 'yes' ? 'said' : 'denies'] = label;
  }
  return row;
}

// The one option of a form that a real answer clearly names, or undefined. What
// the form offers more must not describe the person better.
function place(topic, { said, offers, answer }, form) {
  const [at, ...more] = [said, ...broader(topic, said)].filter((one) => form.options.has(one));
  if (!at || more.length || form.twice.has(at) || form.unsure.has(at)) return undefined;
  // Never an option the person passed over: the broader category beside theirs,
  // or another word for it, as "Caucasian" beside "White".
  if (at !== said && offers.options.has(at)) return undefined;
  if (offers.twice.has(said) && tidy(form.options.get(at)) !== tidy(answer.value)) return undefined;
  // Passing over a category passes over everything in it. The two ways to say
  // "not Hispanic" make no difference to that.
  const alike = (one) => one.replace(/NotHispanic$/, 'NotHispanicOrLatino');
  const passed = [...offers.options.keys()].filter((one) => one !== said).map(alike);
  const fine = (one) => one === at || !answer.choices.length || harmless(topic, said, one) || [one, ...broader(topic, one)].map(alike).some((wide) => passed.includes(wide));
  return [...form.options.keys()].every(fine) ? form.options.get(at) : undefined;
}

// Whether two answers may not both hold, whatever the questions were called.
function disagree(topic, a, b) {
  const differ = (x, y) => x !== undefined && y !== undefined && normal(x) !== normal(y);
  if (differ(a.value, b.value)) return true;
  if (sameSet(a.answer.choices, b.answer.choices) && sameQuestion(a.answer.question, b.answer.question) && differ(a.choice ?? a.answer.value, b.choice ?? b.answer.value)) return true;
  if (a.choice && b.choice) return false;
  if (a.choice || b.choice) {
    // Not answered where the real answer would have fitted.
    const [left, real] = a.choice ? [a, b] : [b, a];
    return !left.answer.choices.length || (left.offers.known && real.said !== undefined && place(topic, real, left.offers) !== undefined);
  }
  for (const [x, y] of [[a, b], [b, a]]) {
    if (x.denies && y.said && [y.said, ...broader(topic, y.said)].includes(x.denies)) return true;
    if (x.tick === 'no' && sameQuestion(x.answer.question, y.answer.value)) return true;
    if (x.tick === 'yes' && x.said && y.said && !related(topic, x.said, y.said)) return true;
    // Asked in the opposite sense. Any other "Yes" or "No" to a question that is
    // not known, such as "Are you a disabled veteran?", says nothing of this one.
    if (x.tick && y.said && REVERSED[topic]?.test(question(x.answer.question)) && FACTS[topic].test(y.said) !== (x.tick === 'yes')) return true;
  }
  if (a.tick || b.tick) return false;
  if (a.said && b.said) {
    // Of two words for one thing on a form, the person chose one.
    if (a.said === b.said && (a.offers.twice.has(a.said) || b.offers.twice.has(b.said))) return plain(a.answer.value) !== plain(b.answer.value);
    if (related(topic, a.said, b.said)) return false;
    if (FACTS[topic]) return harmless(topic, a.said, b.said) || harmless(topic, b.said, a.said);
  }
  // One of them passed over what the other says.
  const could = (x, y) => !x.answer.choices.length || [y.said, ...broader(topic, y.said)].some((one) => x.offers.options.has(one)) || x.answer.choices.map(normal).includes(normal(y.answer.value));
  return normal(a.answer.value) !== normal(b.answer.value) && (could(a, b) || could(b, a));
}

// need: { field: 'demographics.<topic>', question, choices, boxes?, jurisdiction,
// employerKey, applicationId }. `boxes` says that the choices are the labels of
// tick boxes. Returns { status, answer, value }:
//   answered   value is the form's own option, LEAVE_BLANK, DECLINE or, without
//              options, the saved text
//   ambiguous  `answers` disagree
//   waiting    the same question is open already
//   none
// `real` says that a real answer is saved that does not clearly fit this form.
export function matchDemographic(answers, need) {
  const topic = topicOf(need.field);
  const choices = need.choices ?? [];
  const form = read(topic, need.question, choices);
  const same = (a) => {
    // "Yes" says nothing without its question.
    const byQuestion = form.bare || a.choices.some(bare) || bare(a.value);
    const asks = (offers) => offers.direct || offers.told;
    return sameSet(a.choices, choices) && (sameQuestion(a.question, need.question) || (!byQuestion && asks(form) && asks(read(topic, a.question, a.choices))));
  };
  const unnamed = need.question.includes(UNNAMED);
  const rows = answers.filter((a) => a.scope.field === need.field && scopeApplies(a.scope, need) && (unnamed ? same(a) : !a.question.includes(UNNAMED)));
  let usable = rows.filter(counts).map((a) => ({ ...understand(topic, a), same: same(a) }));
  // Asked for this application because its form takes no blank: the choice to
  // leave the topic blank does not disagree with that, and stays for other forms.
  if (need.required && usable.some((row) => row.same && !row.choice && row.answer.scope.reuse === 'application')) usable = usable.filter((row) => !row.choice);

  const yesNo = (what) => choices.filter((c) => what.test(plain(c)));
  const onlyYesNo = yesNo(YES).length === 1 && yesNo(NO).length === 1 && choices.every((c) => bare(c) || declines(c) || PLACEHOLDER.test(plain(c)));
  const denied = (option) => usable.some((row) => row.tick === 'no' && sameQuestion(row.answer.question, option));
  for (const row of usable) {
    const { value, question: asks } = row.answer;
    if (row.same) row.value = row.choice ?? (choices.length ? optionFor(choices, value) : value);
    else if (row.choice) continue;
    else if (row.bare && onlyYesNo && sameQuestion(asks, need.question)) [row.value] = yesNo(YES.test(plain(value)) ? YES : NO);
    else if (row.tick === 'yes' && need.boxes) {
      // A box ticked before, when nothing that matters is new beside it.
      const [at, ...more] = choices.filter((c) => sameQuestion(c, asks));
      if (at && !more.length && choices.every((c) => c === at || aside(c) || denied(c) || harmless(topic, row.said, meaningOf(topic, c)))) row.value = at;
    } else if (row.said && !row.tick && row.offers.clear && form.clear && !row.offers.unsure.has(row.said)) row.value = choices.length ? place(topic, row, form) : value;
  }

  const clash = usable.flatMap((a, i) => usable.slice(i + 1).filter((b) => disagree(topic, a, b)).flatMap((b) => [a.answer, b.answer]));
  if (clash.length) return { status: 'ambiguous', answers: [...new Set(clash)] };
  const fitting = usable.filter((row) => row.value !== undefined);
  if (fitting.length) {
    const best = fitting.find((row) => row.same) ?? fitting[0];
    return { status: 'answered', answer: best.answer, value: best.value };
  }
  const open = rows.find((a) => {
    if (a.value !== '' || (a.scope.reuse === 'application' && !unnamed)) return false;
    if (same(a)) return true;
    const offers = read(topic, a.question, a.choices);
    return offers.clear && form.clear && !form.unsure.size && !form.twice.size && a.choices.length > 0 && [...form.options.keys()].every((one) => offers.options.has(one));
  });
  const setUp = usable.some((row) => !row.choice && row.answer.source === 'setup');
  const given = setUp || usable.some((row) => !row.choice && (row.said || !row.tick));
  // A choice to decline or leave blank, made on another form, is for the topic
  // while there is no answer to it.
  const [choice, ...more] = given ? [] : usable.filter((row) => row.choice);
  if (choice && more.every((row) => row.choice === choice.choice)) return { status: 'answered', answer: choice.answer, value: choice.choice };
  return { status: open ? 'waiting' : 'none', answer: open, real: given, ...(setUp && { setUp }) };
}

// The text for a choice to leave a field blank or to decline, or null when the
// person must decide.
function without(choice, { choices = [], required }) {
  const declining = [...new Set(choices.filter(declines).map(tidy))];
  if (choice === DECLINE && declining.length === 1) return optionFor(choices, declining[0]);
  return required ? null : '';
}

// The ID of the question asked for a form because these answers disagree. It
// holds them, so the question is over when one of them changes.
const askedId = (need, over) => uuidFrom(JSON.stringify([need.field, normal(need.question), setOf(need.choices ?? [], tidy), over.map((a) => [a.answerId, a.value]).sort()]));

// The whole outcome for one field: `need` as for matchDemographic, and
// `required`. Preparing acts on it, and submitting works it out again.
//   answered  `value` is what the field gets, '' for nothing. `unfit` when the
//             standing choice stands in for an answer that does not clearly fit
//   insists   the `choice` was to blank or decline, and the form does not allow it
//   disputed  `answers` disagree. The person is asked once more for this form, in
//             a row with this `field` and `answerId`
//   waiting   `answer` is the open question
//   none      ask
//   refused   not a demographic question, and why
export function resolveDemographic(answers, need) {
  const reason = notDemographic(need.field, need.question, need.choices);
  if (reason) return { status: 'refused', reason };
  const found = matchDemographic(answers, need);
  let { answer, value } = found;
  if (found.status === 'ambiguous') {
    const answerId = askedId(need, found.answers);
    answer = answers.find((a) => a.answerId === answerId);
    const said = answer?.value ?? '';
    if (said === LEAVE_BLANK || said === DECLINE) value = said;
    else if (said) value = answer.choices.length ? (declines(said) ? DECLINE : optionFor(need.choices, said)) : said;
    if (value === undefined) return { status: 'disputed', answers: found.answers, answerId, field: `${need.field}${DISPUTED}` };
  } else if (found.status !== 'answered') {
    const standing = matchAnswer(answers, { ...need, field: 'demographics', choices: [] });
    const choice = standing.status === 'answered' ? standing.answer.value : '';
    // Ask when the wording doesn't fit an answer they gave during setup, or
    // when a required field doesn't fit an answer they gave on a form.
    if (![LEAVE_BLANK, DECLINE].includes(choice) || found.setUp || (found.real && need.required)) return found;
    const text = without(choice, need);
    return text === null ? { status: 'insists', choice, standing: true } : { status: 'answered', value: text, answer: standing.answer, unfit: found.real };
  }
  if (value !== LEAVE_BLANK && value !== DECLINE) return { status: 'answered', value, answer };
  // What was chosen for this topic may decline where the form insists.
  const choice = need.required ? DECLINE : value;
  const text = without(choice, need);
  return text === null ? { status: 'insists', choice, answer } : { status: 'answered', value: text, answer };
}

// The question to ask when resolveDemographic gives no answer, as the start of an
// Answers row: { answerId, scope }, or the open row itself. Where the form does
// not take the blank or the decline the person chose, the answer is for this
// application alone, so that choice stays for every other form.
export function questionFor(need, found) {
  if (found.status === 'waiting') return found.answer;
  const { question: asks, choices, employerKey, applicationId } = need;
  const own = found.status === 'insists' || asks.includes(UNNAMED);
  const scope = {
    field: found.field ?? need.field, jurisdiction: 'any', recipient: own ? [employerKey] : 'any', reuse: own ? 'application' : 'reusable',
    ...(own && { applicationId }),
  };
  if (found.status === 'disputed') return { answerId: found.answerId, scope };
  // A "Yes" and "No" means nothing without its question.
  const worded = dependsOnWording(need.field, asks, choices);
  return { answerId: questionId({ scope, choices: choices.map(worded ? String : normal).sort(), ...(worded && { question: normal(asks) }) }), scope };
}
// The saved choices to leave a topic blank or to decline it, which an answer the
// person gives for every form takes the place of. The standing choice for all
// topics is none of them, nor is one for a single application.
export const topicChoices = (answers, field) => answers.filter((a) => a.scope.field === field && a.scope.reuse !== 'application' && counts(a)
  && choiceOf(a));
// The topic of a saved question, also of one asked over a disagreement.
export const topicField = (field) => field.replace(DISPUTED, '');

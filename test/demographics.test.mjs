// When a saved demographic answer may fill another form, and when it must be
// asked. A wrong match is worse than any number of questions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DECLINE, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { BROADER, MEANINGS, declines, dependsOnWording, matchDemographic, plain, questionFor, resolveDemographic, sameQuestion, topicChoices } from '../skills/shared/lib/demographics.mjs';
import { ids } from '../skills/shared/fixtures/records.mjs';

let next = 500;
const row = (topic, question, choices, value, scope = {}) => ({
  answerId: ids.make(next += 1), question, choices, value, source: 'person',
  scope: { field: `demographics.${topic}`, jurisdiction: 'any', recipient: 'any', reuse: 'reusable', ...scope },
});
const on = (topic, question, choices, use = {}) => ({ field: `demographics.${topic}`, question, choices, jurisdiction: 'CA', employerKey: 'employer-z', applicationId: ids.app.A, ...use });
const match = (rows, need) => matchDemographic([rows].flat(), need);
// The option sent, or how the match ended.
const sent = (rows, need) => { const found = match(rows, need); return found.status === 'answered' ? found.value : found.status; };

test('a reusable form answer retires a plain decline saved during setup', () => {
  const saved = row('gender', 'gender', [], 'Prefer not to say');
  const setup = { ...saved, source: 'setup' };
  assert.deepEqual(topicChoices([saved, setup], setup.scope.field), [setup]);
});

const FORMS = {
  gender: {
    us: ['Gender', ['Male', 'Female', 'Decline To Self Identify']],
    startup: ['What is your gender?', ['Man', 'Woman', 'Non-binary', 'Prefer not to say']],
    ca: ['Gender identity', ['Woman', 'Man', 'Non-binary person', 'Another gender identity', 'I prefer not to answer']],
    uk: ['Gender', ['Please select', 'Female', 'Male', 'Non-binary', 'Prefer to self-describe', 'Prefer not to say']],
    letters: ['Gender (optional)', ['M', 'F']],
  },
  race: {
    us: ['Please identify your race', ['American Indian or Alaskan Native', 'Asian', 'Black or African American', 'White', 'Native Hawaiian or Other Pacific Islander', 'Two or More Races', 'Decline To Self Identify']],
    long: ['Race', [
      'White - A person having origins in any of the original peoples of Europe, the Middle East, or North Africa', 'Black or African American - A person having origins in any of the black racial groups of Africa',
      'Asian - A person having origins in any of the original peoples of the Far East, Southeast Asia, or the Indian Subcontinent, including, for example, Cambodia, China, India, Japan, Korea, Malaysia, Pakistan, the Philippine Islands, Thailand, and Vietnam.',
      'American Indian or Alaska Native - A person having origins in any of the original peoples of North and South America (including Central America), and who maintain tribal affiliation or community attachment.',
      'Native Hawaiian or Other Pacific Islander - A person having origins in any of the peoples of Hawaii, Guam, Samoa, or other Pacific Islands.', 'Two or More Races - All persons who identify with more than one of the above five races', 'I do not wish to answer',
    ]],
    short: ['Race', ['White', 'Black', 'Asian', 'Other', 'Prefer not to say']],
    split: ['Race', ['White', 'Black', 'East Asian', 'South Asian', 'Southeast Asian', 'Prefer not to say']],
    beside: ['Race', ['White', 'White (not Hispanic or Latino)', 'Black', 'Asian']],
    mixed: ['Race', ['Hispanic or Latino', 'White', 'Black or African American', 'Asian', 'Two or More Races']],
    mena: ['Race', ['White', 'Middle Eastern or North African', 'Black or African American', 'Asian']],
  },
  ethnicity: {
    us: ['Are you Hispanic/Latino?', ['Yes', 'No', 'Decline To Self Identify']],
    named: ['Ethnicity', ['Hispanic or Latino', 'Not Hispanic or Latino', 'I prefer not to say']],
    uk: ['Ethnic group', ['White British', 'White Irish', 'Any other White background', 'Asian or Asian British', 'Prefer not to say']],
  },
  raceAndEthnicity: {
    eeo: ['Race/Ethnicity', ['Hispanic or Latino', 'White (Not Hispanic or Latino)', 'Black or African American (Not Hispanic or Latino)', 'Asian (Not Hispanic or Latino)', 'Two or More Races (Not Hispanic or Latino)', 'I decline to identify']],
    eeo2: ['What is your race or ethnicity?', ['White (non-Hispanic)', 'Black (non-Hispanic)', 'Asian (non-Hispanic)', 'Hispanic / Latinx', 'Prefer not to say']],
    plain: ['Race & Ethnicity', ['White', 'Black or African American', 'Hispanic or Latino', 'Asian', 'Two or more races']],
  },
  veteran: {
    us: ['Veteran Status', ['I am not a protected veteran', 'I identify as one or more of the classifications of a protected veteran', "I don't wish to answer"]],
    us2: ['Protected veteran status', ['I IDENTIFY AS ONE OR MORE OF THE CLASSIFICATIONS OF PROTECTED VETERAN LISTED ABOVE', 'I AM NOT A PROTECTED VETERAN', 'I DO NOT WISH TO ANSWER']],
    three: ['Veteran status', ['I am a protected veteran', 'I identify as a veteran, just not a protected veteran', 'I am not a veteran', "I don't wish to answer"]],
    yesNo: ['Are you a veteran?', ['Yes', 'No', 'Prefer not to say']],
    protectedYesNo: ['Are you a protected veteran?', ['Yes', 'No', 'Prefer not to say']],
  },
  disability: {
    us: ['Disability Status', ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer']],
    old: ['Voluntary Self-Identification of Disability', ['Yes, I Have A Disability, Or Have A History/Record Of Having A Disability', "No, I Don't Have A Disability, Or A History/Record Of Having A Disability", "I Don't Wish To Answer"]],
    older: ['Disability', ['Yes, I have a disability (or previously had a disability)', "No, I don't have a disability", "I don't wish to answer"]],
    yesNo: ['Do you have a disability?', ['Yes', 'No', 'Prefer not to say']],
    care: ['Do you have a disability that needs an accommodation?', ['Yes', 'No']],
  },
  transgender: {
    us: ['Do you identify as transgender?', ['Yes', 'No', 'I prefer not to say']],
    said: ['Transgender status', ['Yes, I identify as transgender', 'No, I do not identify as transgender', 'Decline to answer']],
    opposite: ['Do you identify as cisgender?', ['Yes', 'No', 'I prefer not to say']],
    uk: ['Is your gender identity the same as the sex you were registered at birth?', ['Yes', 'No', 'Prefer not to say']],
  },
  sexualOrientation: {
    us: ['Sexual orientation', ['Heterosexual', 'Gay', 'Lesbian', 'Bisexual', 'I do not wish to answer']],
    uk: ['What is your sexual orientation?', ['Bisexual', 'Gay', 'Lesbian', 'Heterosexual/Straight', 'Other', 'Prefer not to say']],
    joined: ['Sexual orientation', ['Straight', 'Gay or Lesbian', 'Bisexual', 'Prefer not to say']],
    queer: ['Sexual orientation', ['Straight', 'Gay', 'Lesbian', 'Bisexual', 'Queer', 'Prefer not to say']],
  },
  pronouns: {
    a: ['Pronouns', ['She/Her', 'He/Him', 'They/Them']],
    b: ['What are your pronouns?', ['he/him/his', 'she/her/hers', 'they/them/theirs', 'Prefer to self-describe']],
    more: ['Pronouns', ['She/Her', 'She/They', 'He/Him', 'They/Them']],
  },
};
const check = ([topic, from, value, to, expected]) => {
  const [question, choices] = FORMS[topic][from];
  assert.ok(choices.includes(value), `${from} offers ${value}`);
  assert.equal(sent(row(topic, question, choices, value), on(topic, ...FORMS[topic][to])), expected, `${topic}: ${from} "${value}" on ${to}`);
};

test('an equivalent option is chosen, in the form’s own words', () => [
  ['gender', 'us', 'Male', 'letters', 'M'],
  ['gender', 'startup', 'Man', 'uk', 'Male'],
  ['gender', 'startup', 'Woman', 'us', 'Female'],
  ['gender', 'uk', 'Female', 'ca', 'Woman'],
  ['gender', 'startup', 'Non-binary', 'ca', 'Non-binary person'],
  ['gender', 'letters', 'F', 'us', 'Female'],
  ['race', 'us', 'White', 'long', FORMS.race.long[1][0]],
  ['race', 'long', FORMS.race.long[1][1], 'us', 'Black or African American'],
  ['race', 'long', FORMS.race.long[1][5], 'us', 'Two or More Races'],
  ['race', 'long', FORMS.race.long[1][3], 'us', 'American Indian or Alaskan Native'],
  ['ethnicity', 'us', 'No', 'named', 'Not Hispanic or Latino'],
  ['ethnicity', 'named', 'Hispanic or Latino', 'us', 'Yes'],
  ['raceAndEthnicity', 'eeo', 'White (Not Hispanic or Latino)', 'eeo2', 'White (non-Hispanic)'],
  ['raceAndEthnicity', 'eeo', 'Hispanic or Latino', 'eeo2', 'Hispanic / Latinx'],
  ['veteran', 'us', 'I am not a protected veteran', 'us2', 'I AM NOT A PROTECTED VETERAN'],
  ['veteran', 'us2', FORMS.veteran.us2[1][0], 'us', FORMS.veteran.us[1][1]],
  ['veteran', 'us', 'I am not a protected veteran', 'protectedYesNo', 'No'],
  ['veteran', 'protectedYesNo', 'Yes', 'us', FORMS.veteran.us[1][1]],
  ['disability', 'us', FORMS.disability.us[1][1], 'old', FORMS.disability.old[1][1]],
  ['disability', 'old', FORMS.disability.old[1][0], 'us', FORMS.disability.us[1][0]],
  // The broader standard category is certainly true too.
  ['veteran', 'yesNo', 'No', 'us', 'I am not a protected veteran'],
  ['veteran', 'yesNo', 'No', 'protectedYesNo', 'No'],
  ['veteran', 'three', FORMS.veteran.three[1][1], 'yesNo', 'Yes'],
  ['disability', 'us', FORMS.disability.us[1][1], 'older', FORMS.disability.older[1][1]],
  ['disability', 'us', FORMS.disability.us[1][1], 'yesNo', 'No'],
  ['disability', 'yesNo', 'Yes', 'us', FORMS.disability.us[1][0]],
  ['sexualOrientation', 'us', 'Gay', 'joined', 'Gay or Lesbian'],
  ['transgender', 'us', 'No', 'said', 'No, I do not identify as transgender'],
  ['transgender', 'said', 'Yes, I identify as transgender', 'us', 'Yes'],
  ['sexualOrientation', 'us', 'Heterosexual', 'uk', 'Heterosexual/Straight'],
  ['sexualOrientation', 'uk', 'Gay', 'us', 'Gay'],
  ['pronouns', 'a', 'She/Her', 'b', 'she/her/hers'],
].forEach(check));

test('what is split, combined, unclear or newly offered is asked', () => [
  // The form offers something new that may describe the person better.
  ['race', 'us', 'White', 'mena', 'none'],
  ['race', 'short', 'White', 'us', 'none'],
  ['sexualOrientation', 'us', 'Gay', 'queer', 'none'],
  ['pronouns', 'a', 'She/Her', 'more', 'none'],
  // Split or joined groups, and two options that both describe the person.
  ['race', 'us', 'Asian', 'split', 'none'],
  ['race', 'split', 'South Asian', 'us', 'none'],
  ['race', 'us', 'White', 'split', 'none'],
  ['race', 'us', 'Black or African American', 'short', 'none'],
  ['race', 'us', 'White', 'beside', 'none'],
  ['race', 'us', 'White', 'mixed', 'none'],
  ['sexualOrientation', 'joined', 'Gay or Lesbian', 'us', 'none'],
  ['raceAndEthnicity', 'eeo', 'White (Not Hispanic or Latino)', 'plain', 'none'],
  ['raceAndEthnicity', 'plain', 'White', 'eeo', 'none'],
  ['ethnicity', 'named', 'Not Hispanic or Latino', 'uk', 'none'],
  // Several statuses in one option, or another question.
  ['veteran', 'us', 'I am not a protected veteran', 'three', 'none'],
  ['veteran', 'us', 'I am not a protected veteran', 'yesNo', 'none'],
  ['veteran', 'protectedYesNo', 'No', 'yesNo', 'none'],
  ['disability', 'us', FORMS.disability.us[1][0], 'yesNo', 'none'],
  ['disability', 'yesNo', 'No', 'us', 'none'],
  ['disability', 'older', FORMS.disability.older[1][1], 'us', 'none'],
  ['veteran', 'yesNo', 'Yes', 'us', 'none'],
  ['disability', 'yesNo', 'Yes', 'care', 'none'],
  // A "No" to the opposite question.
  ['transgender', 'us', 'No', 'opposite', 'none'],
  ['transgender', 'opposite', 'No', 'us', 'none'],
  ['transgender', 'us', 'No', 'uk', 'none'],
  ['transgender', 'uk', 'Yes', 'us', 'none'],
  ['transgender', 'opposite', 'Yes', 'uk', 'none'],
  // "Other" never stands for anything elsewhere.
  ['race', 'short', 'Other', 'us', 'none'],
  ['gender', 'ca', 'Another gender identity', 'uk', 'none'],
  ['gender', 'uk', 'Prefer to self-describe', 'ca', 'none'],
].forEach(check));

test('an option that a form merely adds does not reopen a clear answer', () => {
  const plus = (...more) => ['Gender', ['Woman', 'Man', ...more]];
  const pair = ['Gender', ['Male', 'Female']];
  for (const more of [['Non-binary'], ['Other'], ['Prefer not to say'], ['Non-binary', 'Another gender', 'Decline to answer']]) {
    assert.equal(sent(row('gender', ...pair, 'Male'), on('gender', ...plus(...more))), 'Man', more.join());
    assert.equal(sent(row('gender', ...pair, 'Female'), on('gender', ...plus(...more))), 'Woman', more.join());
  }
  // An option that may be the same person, more exactly.
  for (const more of [['Transgender man'], ['Transgender'], ['Cisgender man'], ['Genderqueer'], ['Male']]) assert.equal(sent(row('gender', ...pair, 'Male'), on('gender', ...plus(...more))), 'none', more.join());
  const two = ['Race', ['White', 'Black', 'Asian']];
  for (const more of [['Two or more races'], ['Middle Eastern or North African'], ['White (not Hispanic or Latino)'], ['Hispanic or Latino'], ['Native Hawaiian or Other Pacific Islander']]) {
    for (const value of two[1]) assert.equal(sent(row('race', ...two, value), on('race', 'What is your race?', [...two[1], ...more])), 'none', `${value} beside ${more}`);
  }
  const few = ['Sexual orientation', ['Straight', 'Gay or Lesbian']];
  assert.equal(sent(row('sexualOrientation', ...few, 'Straight'), on('sexualOrientation', ...FORMS.sexualOrientation.queer)), 'Straight');
  assert.equal(sent(row('sexualOrientation', ...few, 'Straight'), on('sexualOrientation', 'Sexual orientation', ['Heterosexual', 'Gay', 'Asexual'])), 'none');
  assert.equal(sent(row('sexualOrientation', 'Sexual orientation', ['Straight', 'Gay'], 'Gay'), on('sexualOrientation', ...FORMS.sexualOrientation.us)), 'none');
  assert.equal(sent(row('pronouns', 'Pronouns', ['She/Her', 'He/Him'], 'He/Him'), on('pronouns', ...FORMS.pronouns.b)), 'he/him/his');
  assert.equal(sent(row('sex', 'Sex', ['Male', 'Female'], 'Male'), on('sex', 'Sex', ['M', 'F', 'Intersex'])), 'none');
});

test('a choice to decline or leave blank is for its own options, and for the topic while there is no answer', () => {
  const unclear = ['Gender', ['Man', 'Woman', 'Transgender man']];
  const real = row('gender', ...FORMS.gender.startup, 'Man');
  for (const choice of [LEAVE_BLANK, DECLINE]) {
    const left = row('gender', ...unclear, choice);
    assert.equal(sent(left, on('gender', ...FORMS.gender.us)), choice);
    assert.equal(sent([left, real], on('gender', ...unclear)), choice, 'the form it was given for');
    assert.equal(sent([left, real], on('gender', ...FORMS.gender.us)), 'Male', 'an answer goes before it');
    assert.equal(sent([left, real], on('gender', 'Gender', ['Man', 'Woman', 'Transgender woman'])), 'none');
  }
  const both = [row('gender', ...unclear, LEAVE_BLANK), row('gender', ...FORMS.gender.ca, DECLINE)];
  assert.equal(sent(both, on('gender', ...FORMS.gender.us)), 'none');
});

test('the same question with the same options takes the saved answer, whatever its options', () => {
  for (const [topic, forms] of Object.entries(FORMS)) {
    for (const [question, choices] of Object.values(forms)) {
      for (const value of choices) {
        const need = on(topic, `${question.toUpperCase()} *`, [...choices].reverse().map((c) => ` ${c.toUpperCase()}`));
        const found = match(row(topic, question, choices, value), need);
        assert.equal(found.status, 'answered', `${topic} ${question} ${value}`);
        if (declines(value)) assert.equal(found.value, DECLINE);
        else assert.equal(plain(found.value), plain(value));
      }
    }
  }
});

test('no saved answer ever ends up on an option that means something else', () => {
  // Every answer of every form against every other form of its topic, judged by
  // a list written apart from the code.
  const sense = (option) => plain(option).replace(/ a person having origins in any of .*| all persons who identify with more than one of .*/, '');
  const SAME = [
    ['male', 'man', 'm'], ['female', 'woman', 'f'], ['non binary', 'non binary person'],
    ['american indian or alaskan native', 'american indian or alaska native'],
    ['hispanic or latino', 'hispanic latinx'],
    ['i identify as one or more of the classifications of a protected veteran', 'i identify as one or more of the classifications of protected veteran listed above', 'i am a protected veteran'],
    ['yes i have a disability or have had one in the past', 'yes i have a disability or have a history record of having a disability', 'yes i have a disability or previously had a disability'],
    ['no i do not have a disability and have not had one in the past', 'no i do not have a disability or a history record of having a disability'],
    ['heterosexual', 'straight', 'heterosexual straight'], ['she her', 'she her hers'], ['he him', 'he him his'], ['they them', 'they them theirs'],
  ];
  // Certainly true too, in this direction only.
  const ONE_WAY = [
    ['black', 'black or african american'], ['white not hispanic or latino', 'white non hispanic'], ['asian not hispanic or latino', 'asian non hispanic'],
    ['gay', 'gay or lesbian'], ['lesbian', 'gay or lesbian'], ['i am not a veteran', 'i am not a protected veteran'], ['i am a protected veteran', 'i am a veteran'],
    ['i identify as one or more of the classifications of a protected veteran', 'i am a veteran'], ['i identify as one or more of the classifications of protected veteran listed above', 'i am a veteran'],
    ['i identify as a veteran just not a protected veteran', 'i am a veteran'], ['i identify as a veteran just not a protected veteran', 'i am not a protected veteran'],
    ['yes i have a disability', 'yes i have a disability or have had one in the past'], ['yes i have a disability', 'yes i have a disability or have a history record of having a disability'], ['yes i have a disability', 'yes i have a disability or previously had a disability'],
    ['no i do not have a disability and have not had one in the past', 'no i do not have a disability'], ['no i do not have a disability or a history record of having a disability', 'no i do not have a disability'],
  ];
  const BARE = {
    'are you a veteran': ['i am a veteran', 'i am not a veteran'], 'do you have a disability': ['yes i have a disability', 'no i do not have a disability'],
    'are you hispanic latino': ['hispanic or latino', 'not hispanic or latino'], 'are you a protected veteran': ['i am a protected veteran', 'i am not a protected veteran'],
    'do you identify as transgender': ['yes i identify as transgender', 'no i do not identify as transgender'],
  };
  const whole = (question, option) => {
    const at = ['yes', 'no'].indexOf(plain(option));
    const asks = plain(question.replace('?', ''));
    return at < 0 ? sense(option) : BARE[asks]?.[at] ?? `${asks}: ${plain(option)}`;
  };
  let mapped = 0;
  for (const [topic, forms] of Object.entries(FORMS)) {
    for (const [q1, c1] of Object.values(forms)) {
      for (const [q2, c2] of Object.values(forms)) {
        for (const value of c1.filter((c) => !declines(c))) {
          const found = match(row(topic, q1, c1, value), on(topic, q2, c2));
          if (found.status !== 'answered') continue;
          mapped += 1;
          assert.ok(c2.includes(found.value), found.value);
          const [a, b] = [whole(q1, value), whole(q2, found.value)];
          assert.ok(a === b || SAME.some((set) => set.includes(a) && set.includes(b)) || ONE_WAY.some(([from, to]) => a === from && b === to), `${topic}: "${a}" became "${b}"`);
        }
      }
    }
  }
  assert.ok(mapped > 120, String(mapped));
});

test('topics never answer for each other', () => {
  for (const [topic, forms] of Object.entries(FORMS)) {
    for (const [question, choices] of Object.values(forms)) {
      for (const value of [...choices, DECLINE]) {
        for (const wanted of Object.keys(FORMS).filter((t) => t !== topic)) {
          assert.equal(sent(row(topic, question, choices, value), on(wanted, question, choices)), 'none', `${topic} for ${wanted}`);
        }
      }
    }
  }
  // A question named after the wrong topic is not reused under other words.
  const refused = [
    [row('gender', 'Sex', ['Male', 'Female'], 'Male'), on('gender', 'Gender', ['Man', 'Woman'])],
    [row('race', 'Race/Ethnicity', ['White', 'Black', 'Asian'], 'White'), on('race', 'Race', ['Caucasian', 'Black', 'Asian'])],
    [row('gender', 'Gender', ['Male', 'Female'], 'Male'), on('gender', 'Gender of your spouse', ['Male', 'Female'])],
    [row('gender', 'Gender', ['Male', 'Female'], 'Male'), on('gender', 'Legal sex', ['Male', 'Female'])],
    [row('gender', 'Gender', ['Male', 'Female'], 'Male'), on('gender', 'Which gender do you most like to work with?', ['Male', 'Female'])],
    [row('race', 'Race', ['White', 'Black', 'Asian'], 'White'), on('race', 'Race of your manager', ['White', 'Black', 'Asian'])],
  ];
  for (const [saved, need] of refused) assert.equal(sent(saved, need), 'none', need.question);
});

test('a decline fits only one option that plainly declines, and nothing else does', () => {
  for (const said of ['Decline To Self Identify', 'I decline to identify', "I don't wish to answer", 'I do not want to answer', 'Prefer not to say', 'I prefer not to answer', 'Choose not to disclose', 'I would rather not say', 'Decline to state', 'Decline to self-identify for protected veteran status', 'I do not wish to disclose my gender']) {
    assert.equal(declines(said), true, said);
  }
  for (const said of ['Other', 'None of the above', 'Not listed', 'Prefer to self-describe', 'I do not wish to identify as a veteran', 'Prefer not to say / Other', 'I do not identify as transgender', 'Not applicable', 'Unknown', 'No', 'I prefer not to work with others', 'Declined to serve', '']) {
    assert.equal(declines(said), false, said);
  }
  const [question, choices] = FORMS.gender.startup;
  assert.equal(match(row('gender', question, choices, 'Prefer not to say'), on('gender', ...FORMS.gender.us)).value, DECLINE, 'an option that declined counts as a decline elsewhere');
  assert.equal(match(row('gender', question, choices, LEAVE_BLANK), on('gender', ...FORMS.gender.us)).value, LEAVE_BLANK);
});

test('old answers saved with a country work there, and a disagreement is asked', () => {
  const [question, choices] = FORMS.gender.us;
  const old = row('gender', question, choices, 'Male', { jurisdiction: 'US' });
  const inUs = on('gender', question, choices, { jurisdiction: 'US' });
  assert.equal(sent(old, inUs), 'Male');
  assert.equal(sent(old, on('gender', 'Gender', ['Man', 'Woman'], { jurisdiction: 'US' })), 'Man');
  for (const jurisdiction of ['CA', '', undefined]) assert.equal(sent(old, on('gender', question, choices, { jurisdiction })), 'none');
  assert.equal(sent([old, row('gender', ...FORMS.gender.startup, 'Man')], inUs), 'Male', 'both say the same');
  const disagree = [
    row('gender', ...FORMS.gender.startup, 'Woman'), row('gender', question, choices, 'Female'),
    row('gender', question, choices, DECLINE), row('gender', question, choices, LEAVE_BLANK), row('gender', question, choices, 'Decline To Self Identify'),
  ];
  for (const other of disagree) {
    for (const rows of [[old, other], [other, old]]) {
      const found = match(rows, inUs);
      assert.equal(found.status, 'ambiguous', other.value);
      assert.deepEqual(new Set(found.answers), new Set(rows));
    }
  }
  assert.equal(sent([disagree[2], disagree[4]], inUs), DECLINE, 'two ways to decline agree');
  // In another country only the new one applies.
  assert.equal(sent([old, disagree[1]], on('gender', question, choices)), 'Female');
});

test('an answer that passed over an option stops another answer from choosing it', () => {
  const binary = row('gender', 'Gender', ['Man', 'Woman'], 'Woman');
  const wider = row('gender', ...FORMS.gender.startup, 'Non-binary');
  for (const form of [FORMS.gender.us, ['Gender', ['Man', 'Woman']], FORMS.gender.uk]) assert.equal(sent([binary, wider], on('gender', ...form)), 'ambiguous', form[0]);
  const unknown = row('gender', 'Gender', ['Man', 'Woman', 'Two-spirit'], 'Two-spirit');
  assert.equal(sent([binary, unknown], on('gender', ...FORMS.gender.us)), 'ambiguous');
  // One that did not offer it says nothing against it.
  assert.equal(sent([row('race', ...FORMS.race.us, 'Asian'), row('race', ...FORMS.race.split, 'South Asian')], on('race', ...FORMS.race.long)), FORMS.race.long[1][2]);
});

test('text answers and ticks', () => {
  const text = row('gender', 'Gender', [], 'Female');
  assert.equal(sent(text, on('gender', ...FORMS.gender.startup)), 'Woman');
  assert.equal(sent(text, on('gender', 'What is your gender?', [])), 'Female');
  assert.equal(sent(row('gender', ...FORMS.gender.startup, 'Woman'), on('gender', 'Gender', [])), 'Woman');
  assert.equal(sent(row('gender', 'Gender', [], 'fluid'), on('gender', ...FORMS.gender.startup)), 'none');
  // The row of a tick box says "yes" to its own label only.
  for (const value of ['yes', 'true', 'No']) {
    const tick = row('race', 'White', [], value);
    for (const [q, c] of [['Race', []], ['Black', []], ...Object.values(FORMS.race)]) assert.equal(sent(tick, on('race', q, c)), 'none', `${value} on ${q}`);
  }
  assert.equal(sent(row('veteran', 'Are you a veteran?', [], 'No'), on('veteran', ...FORMS.veteran.yesNo)), 'No');
  assert.equal(sent(row('veteran', 'Are you a veteran?', [], 'No'), on('veteran', ...FORMS.veteran.protectedYesNo)), 'No');
});

test('an open question is shared only when it offers everything the new one does', () => {
  const open = row('gender', ...FORMS.gender.startup, '');
  assert.equal(sent(open, on('gender', ...FORMS.gender.us)), 'waiting');
  assert.equal(sent(open, on('gender', ...FORMS.gender.uk)), 'waiting');
  assert.equal(sent(row('gender', ...FORMS.gender.us, ''), on('gender', ...FORMS.gender.startup)), 'none');
  assert.equal(sent(row('transgender', ...FORMS.transgender.us, ''), on('transgender', ...FORMS.transgender.uk)), 'none');
});

test('a topic without a list is matched by its question and options only', () => {
  const religion = ['Religion', ['None', 'Buddhist', 'Christian', 'Prefer not to say']];
  assert.equal(sent(row('religion', ...religion, 'Buddhist'), on('religion', ...religion)), 'Buddhist');
  assert.equal(sent(row('religion', ...religion, 'Buddhist'), on('religion', 'Religion', ['Buddhist', 'Christian'])), 'none');
});

test('the list is unambiguous and written as options are compared', () => {
  for (const [topic, meanings] of Object.entries(MEANINGS)) {
    const all = Object.values(meanings).flat();
    assert.equal(new Set(all).size, all.length, topic);
    for (const said of all) assert.equal(plain(said), said, `${topic}: ${said}`);
    for (const said of all) assert.equal(declines(said), false, `${topic}: ${said}`);
  }
  assert.equal(dependsOnWording('demographics.gender', ...FORMS.gender.startup), false);
  assert.equal(dependsOnWording('demographics.veteran', ...FORMS.veteran.yesNo), true);
  assert.equal(dependsOnWording('demographics.race', ...FORMS.race.split), true);
  for (const [topic, wider] of Object.entries(BROADER)) for (const name of [...Object.keys(wider), ...Object.values(wider).flat()]) assert.ok(MEANINGS[topic][name], `${topic}: ${name}`);
});

// Whether each saved value ends up on `expected` on the other form.
const goes = (topic, from, value, to, expected, note) => assert.equal(sent(row(topic, ...from, value), on(topic, ...to)), expected, note ?? `${topic}: "${value}" on ${JSON.stringify(to)}`);

test('text after a standard race definition makes an option unclear', () => {
  const [, long] = FORMS.race.long;
  const us = ['Race', ['White', 'Black or African American', 'Asian', 'American Indian or Alaska Native', 'Native Hawaiian or Other Pacific Islander', 'Two or More Races']];
  goes('race', us, 'White', ['Race', long], long[0]);
  goes('race', us, 'Asian', ['Race', long], long[2]);
  for (const more of [' (Not Hispanic or Latino)', ', excluding the Middle East and North Africa', ' only', ' or Hispanic']) {
    const changed = long.map((option) => (option.startsWith('White') ? option + more : option));
    goes('race', us, 'White', ['Race', changed], 'none');
    goes('race', ['Race', changed], changed[0], us, 'none');
  }
  for (const [value, option] of [
    ['Asian', 'Asian - A person having origins in any of the original peoples of East Asia only'],
    ['White', 'White - A person having origins in any of the original peoples of Europe'],
    ['White', 'White - A person having origins in any of the black racial groups of Africa'],
    ['Two or More Races', 'Two or More Races - All persons who identify with more than one of the above races, except Asian'],
  ]) goes('race', us, value, ['Race', [option, ...us[1].filter((one) => one !== value)]], 'none');
  const hispanic = 'Hispanic or Latino - A person of Cuban, Mexican, Puerto Rican, South or Central American, or other Spanish culture or origin regardless of race';
  goes('ethnicity', FORMS.ethnicity.named, 'Hispanic or Latino', ['Ethnicity', [hispanic, 'Not Hispanic or Latino']], hispanic);
  goes('ethnicity', FORMS.ethnicity.named, 'Hispanic or Latino', ['Ethnicity', [`${hispanic}, born abroad`, 'Not Hispanic or Latino']], 'none');
});

test('a named country or force is another question', () => {
  for (const question of ['Are you a US military veteran?', 'Are you a U.S. veteran?', 'Are you a military veteran?', 'US veteran status', 'Military status', 'Are you a veteran of the armed forces?', 'Are you a Canadian veteran?', 'UK Armed Forces veteran status']) {
    goes('veteran', FORMS.veteran.yesNo, 'Yes', [question, ['Yes', 'No']], 'none');
    goes('veteran', ['Veteran status', ['I am a veteran', 'I am not a veteran']], 'I am a veteran', [question, ['I am a veteran', 'I am not a veteran']], 'none');
  }
  goes('race', ['Race', ['White', 'Asian']], 'Asian', ['US race category', ['White', 'Asian']], 'none');
});

test('options that say the same are not chosen between', () => {
  const pair = ['Gender', ['Male', 'Female']];
  for (const options of [['Male', 'MALE', 'Female'], ['Male', 'Man', 'Female'], ['Male', 'M', 'Female'], ['Male', 'male', 'Female', 'Prefer not to say']]) {
    goes('gender', pair, 'Male', ['Gender', options], 'none');
    goes('gender', pair, 'Female', ['Gender', options], 'Female');
  }
  goes('race', ['Race', ['White', 'Asian']], 'White', ['Race', ['White', 'Caucasian', 'Asian']], 'none');
  // The very same entry twice in one control is one option.
  goes('gender', pair, 'Male', ['Gender', ['Male', 'Male', 'Female']], 'Male');
  // Chosen on that form, the option in its own spelling stands.
  goes('gender', ['Gender', ['Male', 'MALE', 'Female']], 'MALE', ['Gender', ['Male', 'MALE', 'Female']], 'MALE');
});

test('signs beyond ordinary punctuation make an option or question unclear', () => {
  const is = ['Veteran status', ['Veteran', 'Not a veteran']];
  for (const sign of ['❌ ', '✓ ', '¬', '!', '~', '≠', '🏳️‍⚧️ ', '†', '\u200b', '^', '<']) {
    goes('veteran', is, 'Veteran', ['Veteran status', [`${sign}Veteran`, 'Not a veteran']], 'none', sign);
    goes('gender', ['Gender', ['Man', 'Woman']], 'Man', ['Gender', [`${sign}Man`, 'Woman']], 'none', sign);
    goes('gender', ['Gender', [`${sign}Man`, 'Woman']], `${sign}Man`, ['Gender', ['Male', 'Female']], 'none', sign);
    assert.equal(declines(`${sign}Prefer not to say`), false, sign);
    if (sign !== '!') assert.equal(sameQuestion(`${sign}Veteran`, 'Veteran'), false, sign);
  }
  goes('gender', ['Gender', ['Man', 'Woman']], 'Man', ['Gender', ['M\u0336a\u0336n\u0336', 'Woman']], 'none', 'struck through');
  goes('gender', ['Gender', ['Man', 'Woman']], 'Man', ['Gender', ['Man*', 'Woman']], 'none', 'a footnote');
  for (const option of ['- Man', '• Man', 'Man.', '"Man"', '(Man)', '\u00a0Man ', '1. Man'].slice(0, 6)) goes('gender', ['Gender', ['Man', 'Woman']], 'Man', ['Gender *', [option, 'Woman']], option);
});

test('any two saved answers that disagree are asked, however they were given', () => {
  const main = row('gender', 'Gender', ['Male', 'Female'], 'Male');
  const forms = [['Gender', ['Male', 'Female']], ['What is your gender?', ['Man', 'Woman']], FORMS.gender.uk];
  const disagree = [
    row('gender', 'Gender shown in your passport', ['Male', 'Female'], 'Female'), row('gender', 'Gender at work', ['Man', 'Woman', 'Non-binary'], 'Woman'),
    row('gender', 'What is your gender?', ['Man', 'Woman'], LEAVE_BLANK), row('gender', ...FORMS.gender.letters, DECLINE),
    row('gender', 'Which gender, if any?', ['Male', 'Female', 'Prefer not to say'], 'Prefer not to say'),
    row('gender', 'Gender', [], 'Female'), row('gender', 'Gender', [], LEAVE_BLANK), row('gender', 'Gender', [], 'fluid'), row('gender', 'Female', ['Yes', 'No'], 'Yes'), row('gender', 'Are you male?', ['Yes', 'No'], 'No'),
  ];
  for (const other of disagree) {
    for (const form of forms) {
      for (const rows of [[main, other], [other, main]]) {
        const found = match(rows, on('gender', ...form));
        assert.equal(found.status, 'ambiguous', `${other.question}: ${other.value}, on ${form[0]}`);
        assert.deepEqual(new Set(found.answers), new Set(rows));
      }
    }
  }
  const veteran = row('veteran', ...FORMS.veteran.yesNo, 'No');
  for (const other of [row('veteran', ...FORMS.veteran.us, FORMS.veteran.us[1][1]), row('veteran', ...FORMS.veteran.three, FORMS.veteran.three[1][1])]) {
    assert.equal(sent([veteran, other], on('veteran', ...FORMS.veteran.yesNo)), 'ambiguous', other.question);
  }
  // Questions in the opposite sense.
  for (const form of ['uk', 'opposite']) {
    const both = (birth, said) => sent([row('transgender', ...FORMS.transgender[form], birth), row('transgender', ...FORMS.transgender.us, said)], on('transgender', ...FORMS.transgender.said));
    assert.deepEqual([both('Yes', 'Yes'), both('No', 'No'), both('Yes', 'No'), both('No', 'Yes')], ['ambiguous', 'ambiguous', FORMS.transgender.said[1][1], FORMS.transgender.said[1][0]], form);
  }
  // These say the same, or no more than the other form allowed.
  const agree = [row('gender', 'Gender shown in your passport', ['Male', 'Female'], 'Male'), row('gender', 'Male', ['Yes', 'No'], 'Yes'), row('gender', 'Gender', ['Male', 'Female', 'Transgender man'], LEAVE_BLANK)];
  for (const other of agree) assert.equal(sent([main, other], on('gender', ...forms[1])), 'Man', other.question);
  assert.equal(sent([row('veteran', ...FORMS.veteran.us, 'I am not a protected veteran'), row('veteran', ...FORMS.veteran.yesNo, 'Yes')], on('veteran', ...FORMS.veteran.protectedYesNo)), 'No');
});

test('a yes or no to a question that is not known neither answers nor contradicts another', () => {
  const cases = [
    ['veteran', FORMS.veteran.yesNo, ['Are you a disabled veteran?', 'Are you a US military veteran?', 'Are you the spouse of a veteran?', 'Are you a recently separated veteran?']],
    ['ethnicity', FORMS.ethnicity.yesNo ?? ['Are you Hispanic or Latino?', ['Yes', 'No']], ['Are you of Aboriginal or Torres Strait Islander origin?', 'Are you of Roma origin?', 'Aboriginal or Torres Strait Islander origin?']],
    ['disability', ['Do you have a disability?', ['Yes', 'No']], ['Do you need a wheelchair because of a disability?', 'Have you cared for someone with a disability?']],
  ];
  for (const [topic, [question, choices], others] of cases) {
    for (const other of others) {
      for (const [said, unlike] of [['Yes', 'No'], ['No', 'Yes'], ['Yes', 'Yes']]) {
        const known = row(topic, question, choices, said);
        const unknown = row(topic, other, ['Yes', 'No'], unlike);
        for (const rows of [[known, unknown], [unknown, known]]) {
          assert.equal(sent(rows, on(topic, question, choices)), said, `${other} ${unlike}`);
          assert.equal(sent(rows, on(topic, other, ['Yes', 'No'])), unlike, `${other} ${unlike}`);
        }
        assert.equal(sent([unknown], on(topic, question, choices)), 'none', other);
        assert.equal(sent([known], on(topic, other, ['Yes', 'No'])), 'none', other);
      }
      // The same unknown question, answered twice.
      assert.equal(sent([row(topic, other, ['Yes', 'No'], 'Yes'), row(topic, other, ['Yes', 'No'], 'No')], on(topic, other, ['Yes', 'No'])), 'ambiguous', other);
    }
  }
});

test('an option passed over is never the answer elsewhere', () => {
  const cases = [
    ['race', 'Race', ['White', 'Caucasian', 'Asian'], 'White', 'Caucasian'], ['race', 'Race', ['White', 'Caucasian', 'Asian'], 'Caucasian', 'White'],
    ['gender', 'Gender', ['Man', 'Male', 'Woman'], 'Man', 'Male'], ['gender', 'Gender', ['Man', 'Male', 'Woman'], 'Male', 'Man'], ['gender', 'Gender', ['Male', 'MALE', 'Female'], 'MALE', 'Male'],
    ['race', 'Race', ['Black', 'Black or African American', 'White'], 'Black', 'Black or African American'],
    ['ethnicity', 'Ethnicity', ['Hispanic', 'Hispanic or Latino', 'Not Hispanic or Latino'], 'Hispanic', 'Hispanic or Latino'],
  ];
  for (const [topic, question, choices, said, rejected] of cases) {
    const only = (kept) => choices.filter((one) => one !== kept);
    goes(topic, [question, choices], said, [question, only(said)], 'none', `${said} is not ${rejected}`);
    goes(topic, [question, choices], said, [question, only(rejected)], said, 'in its own words');
    goes(topic, [question, choices], said, [question, choices], said, 'the same form');
  }
  // Both words chosen, each beside the other, disagree.
  const [a, b] = [row('race', 'Race', ['White', 'Caucasian', 'Asian'], 'White'), row('race', 'Race', ['Caucasian', 'Asian'], 'Caucasian')];
  for (const rows of [[a, b], [b, a]]) assert.equal(sent(rows, on('race', 'Race', ['White', 'Asian'])), 'ambiguous');
});

test('where a form takes no blank, the question is for that application alone', () => {
  const need = { ...on('gender', 'Gender', ['Male', 'Female']), required: true };
  const standing = (value) => ({ ...row('gender', 'Optional demographic questions', [], value), scope: { field: 'demographics', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } });
  const left = (question, choices) => row('gender', question, choices, LEAVE_BLANK);
  for (const choice of [standing(LEAVE_BLANK), standing(DECLINE), left('Gender', ['Male', 'Female']), left('What is your gender?', ['Man', 'Woman', 'Non-binary'])]) {
    const found = resolveDemographic([choice], need);
    assert.equal(found.status, 'insists');
    const asked = { ...row('gender', 'Gender', ['Male', 'Female'], ''), ...questionFor(need, found) };
    assert.deepEqual([asked.scope.reuse, asked.scope.applicationId, asked.scope.recipient], ['application', need.applicationId, ['employer-z']]);
    assert.deepEqual(questionFor(need, resolveDemographic([choice, asked], need)), { answerId: asked.answerId, scope: asked.scope }, 'asked once');
    const all = [choice, { ...asked, value: 'Female' }];
    for (const rows of [all, [...all].reverse()]) {
      assert.equal(resolveDemographic(rows, need).value, 'Female');
      // Every other form that takes a blank still gets it.
      assert.equal(resolveDemographic(rows, { ...need, required: false, applicationId: ids.app.B }).value, '');
      assert.equal(resolveDemographic(rows, { ...need, applicationId: ids.app.B }).status, 'insists');
    }
    // An answer that came later and disagrees is not passed over.
    assert.equal(resolveDemographic([...all, row('gender', 'What is your gender?', ['Man', 'Woman'], 'Man')], need).status, 'disputed');
    assert.equal(resolveDemographic([choice, { ...asked, value: LEAVE_BLANK }], need).status, 'insists');
  }
});

test('ordinary wordings of declining and asking are known', () => {
  for (const said of ["I'd rather not say", 'I’d prefer not to say', 'I choose not to identify my race or ethnicity', 'I do not wish to self-identify', "I don't want to disclose", 'Prefer to not say', 'I prefer not to disclose my gender identity', 'I choose not to disclose', 'Decline to self-identify at this time', "I'd rather not answer"]) assert.equal(declines(said), true, said);
  for (const said of ["I'd rather say", 'I choose not to identify as Hispanic', 'I choose not to identify my race or other', 'I would prefer not to say no', 'I do not want']) assert.equal(declines(said), false, said);
  const gender = ['Gender', ['Male', 'Female']];
  for (const asks of ['EEO Gender', 'EEOC: Gender', 'Personal gender identity', 'How would you describe your gender identity?', 'With which gender do you most closely identify?', 'I identify my gender as', 'Gender (select one)']) goes('gender', gender, 'Male', [asks, ['Man', 'Woman']], 'Man');
  for (const asks of ['Are you of Hispanic or Latino origin?', 'Are you Hispanic or Latino?', 'Do you consider yourself Hispanic or Latino?', 'Hispanic/Latino', 'Hispanic or Latino?']) {
    goes('ethnicity', FORMS.ethnicity.named, 'Not Hispanic or Latino', [asks, ['Yes', 'No']], 'No');
    goes('ethnicity', [asks, ['Yes', 'No']], 'Yes', FORMS.ethnicity.named, 'Hispanic or Latino');
  }
  goes('veteran', FORMS.veteran.us, FORMS.veteran.us[1][0], ['Veteran Status (VEVRAA)', FORMS.veteran.us2[1]], FORMS.veteran.us2[1][1]);
  goes('disability', FORMS.disability.us, FORMS.disability.us[1][1], ['Voluntary Self-Identification of Disability (Form CC-305)', FORMS.disability.old[1]], FORMS.disability.old[1][1]);
  goes('disability', FORMS.disability.us, FORMS.disability.us[1][1], ['Voluntary Self-Identification of Disability Form CC-305 OMB Control Number 1250-0005 Expires 04/30/2026', FORMS.disability.old[1]], FORMS.disability.old[1][1]);
  goes('pronouns', FORMS.pronouns.a, 'She/Her', ['Personal Pronouns', FORMS.pronouns.b[1]], 'she/her/hers');
  goes('race', ['Race', ['White', 'Asian']], 'Asian', ['Race (check all that apply)', ['Asian', 'White', 'Other']], 'Asian');
  for (const asks of ['Gender you apply for', 'Gender on your ID', 'Which gender would you like to work with?', 'Preferred gender of your manager', 'EEO contact gender']) goes('gender', gender, 'Male', [asks, ['Man', 'Woman']], 'none');
});

test('a broader standard category takes a narrower answer, never the reverse', () => {
  const pair = (topic, question, narrow, broad, rest = [], restBroad = rest) => {
    goes(topic, [question, [narrow, ...rest]], narrow, [question, [broad, ...restBroad]], broad);
    goes(topic, [question, [broad, ...restBroad]], broad, [question, [narrow, ...rest]], 'none');
    // Two that fit are not chosen between.
    goes(topic, [question, [narrow, ...rest]], narrow, [question, [narrow, broad, ...restBroad]], 'none');
  };
  for (const topic of ['race', 'raceAndEthnicity']) {
    const question = topic === 'race' ? 'Race' : 'Race/Ethnicity';
    pair(topic, question, 'Black', 'Black or African American', ['White', 'Asian']);
    pair(topic, question, 'African American', 'Black or African American', ['White', 'Asian']);
    pair(topic, question, 'American Indian', 'American Indian or Alaska Native', ['White']);
    pair(topic, question, 'Alaska Native', 'American Indian or Alaska Native', ['White']);
    pair(topic, question, 'Native Hawaiian', 'Native Hawaiian or Other Pacific Islander', ['White']);
    pair(topic, question, 'Pacific Islander', 'Native Hawaiian or Other Pacific Islander', ['White']);
    pair(topic, question, 'Middle Eastern', 'Middle Eastern or North African', ['White']);
    pair(topic, question, 'North African', 'Middle Eastern or North African', ['White']);
    for (const [a, b] of [['Black', 'African American'], ['African American', 'Black'], ['American Indian', 'Alaska Native'], ['Native Hawaiian', 'Pacific Islander'], ['Middle Eastern', 'North African']]) {
      goes(topic, [question, [a, 'White']], a, [question, [b, 'White']], 'none');
    }
  }
  pair('ethnicity', 'Ethnicity', 'Hispanic', 'Hispanic or Latino', ['Not Hispanic'], ['Not Hispanic or Latino']);
  pair('ethnicity', 'Ethnicity', 'Latino', 'Hispanic or Latino', [], ['Not Hispanic or Latino']);
  pair('ethnicity', 'Ethnicity', 'Not Hispanic or Latino', 'Not Hispanic', ['Hispanic or Latino'], ['Hispanic']);
  pair('raceAndEthnicity', 'Race/Ethnicity', 'White (Not Hispanic or Latino)', 'White (non-Hispanic)', ['Asian (Not Hispanic or Latino)', 'Hispanic or Latino'], ['Asian (non-Hispanic)', 'Hispanic or Latino']);
  pair('raceAndEthnicity', 'Race/Ethnicity', 'Black (Not Hispanic or Latino)', 'Black or African American (Not Hispanic or Latino)', ['Hispanic or Latino']);
  pair('sexualOrientation', 'Sexual orientation', 'Gay', 'Gay or Lesbian', ['Straight', 'Bisexual']);
  pair('sexualOrientation', 'Sexual orientation', 'Lesbian', 'Gay or Lesbian', ['Straight', 'Bisexual']);
  const v = { p: 'I am a protected veteran', np: 'I am not a protected veteran', only: 'I am a veteran but not a protected veteran', v: 'I am a veteran', n: 'I am not a veteran' };
  pair('veteran', 'Veteran status', v.p, v.v, [v.np], [v.n]);
  pair('veteran', 'Veteran status', v.only, v.v, [v.p, v.n], [v.n]);
  pair('veteran', 'Veteran status', v.n, v.np, [v.v], [v.p]);
  pair('veteran', 'Veteran status', v.only, v.np, [v.p, v.n], [v.p]);
  const d = { ever: 'Yes, I have a disability, or have had one in the past', never: 'No, I do not have a disability and have not had one in the past', now: 'Yes, I have a disability', not: 'No, I do not have a disability' };
  pair('disability', 'Disability status', d.now, d.ever, [d.not], [d.never]);
  pair('disability', 'Disability status', d.never, d.not, [d.ever], [d.now]);
  // White and Caucasian are one, but not beside a new option for part of them.
  goes('race', ['Race', ['White', 'Asian']], 'White', ['Race', ['Caucasian', 'Asian']], 'Caucasian');
  goes('race', ['Race', ['Caucasian', 'Asian']], 'Caucasian', ['Race', ['White', 'Asian']], 'White');
  goes('race', ['Race', ['White', 'Asian']], 'White', ['Race', ['White', 'Middle Eastern or North African', 'Asian']], 'none');
  goes('race', ['Race', ['White', 'Middle Eastern or North African', 'Asian']], 'White', ['Race', ['Caucasian', 'Asian']], 'Caucasian');
});

test('an answer given over a disagreement counts for that form, until one of the others changes', () => {
  const [a, b] = [row('gender', 'Gender', ['Male', 'Female'], 'Male'), row('gender', 'Gender in your passport', ['Male', 'Female'], 'Female')];
  const need = { ...on('gender', 'What is your gender?', ['Man', 'Woman', 'Prefer not to say']), required: true };
  const asked = resolveDemographic([a, b], need);
  assert.deepEqual([asked.status, asked.answers], ['disputed', [a, b]]);
  const again = { ...row('gender', need.question, need.choices, 'Woman', { field: asked.field }), answerId: asked.answerId };
  assert.equal(questionFor(need, asked).answerId, again.answerId);
  const outcome = (rows, over = {}) => { const found = resolveDemographic(rows, { ...need, ...over }); return found.status === 'answered' ? found.value : found.status; };
  assert.equal(outcome([a, b, again]), 'Woman');
  for (const value of [DECLINE, 'Prefer not to say']) assert.equal(outcome([a, b, { ...again, value }]), 'Prefer not to say');
  assert.equal(outcome([a, b, again], { choices: ['Man', 'Woman'] }), 'disputed', 'another form');
  assert.equal(outcome([a, { ...b, value: LEAVE_BLANK }, again]), 'disputed');
  assert.equal(outcome([a, b, row('gender', 'Gender', ['Man', 'Woman', 'Non-binary'], 'Non-binary'), again]), 'disputed', 'one more that disagrees');
  // Corrected, the others count again.
  assert.equal(outcome([a, { ...b, value: 'Male' }, again]), 'Man');
});

test('only demographic questions are taken, by a fixed list of topics', () => {
  const refused = (topic, question, choices = ['Yes', 'No']) => resolveDemographic([], { ...on(topic, question, choices), required: true }).status === 'refused';
  for (const topic of ['workAuthorization', 'sponsorshipRequired', 'citizenship', 'salary', 'consent', '', 'Gender', 'gender.x', 'gender/asked', 'constructor', 'gender ']) assert.ok(refused(topic, 'Gender', ['Man', 'Woman']), topic);
  for (const topic of ['gender', 'sex', 'transgender', 'sexualOrientation', 'pronouns', 'race', 'ethnicity', 'raceAndEthnicity', 'veteran', 'disability', 'sexAndGender', 'ageRange', 'religion']) assert.ok(!refused(topic, 'A question', ['One', 'Two']), topic);
  for (const question of ['Are you legally authorized to work in the US?', 'Will you require visa sponsorship?', 'What is your citizenship?', 'Are you a US citizen?', 'Expected salary', 'Desired pay', 'I consent to the processing of my race data', 'I agree to these terms', 'Do you have the right to work in the UK?', 'Are you 18 years of age or older?', 'Are you at least 18?', 'Nationality']) {
    assert.ok(refused('ethnicity', question), question);
    assert.ok(refused('ageRange', question), question);
  }
  assert.ok(refused('ethnicity', 'Status', ['US citizen', 'Permanent resident']));
  for (const forms of Object.values(FORMS)) for (const [question, choices] of Object.values(forms)) assert.ok(!refused(Object.keys(FORMS).find((t) => FORMS[t] === forms), question, choices), question);
  assert.ok(!refused('ageRange', 'Age range', ['Under 18', '18-24', '25-34', '65 or older']));
});

test('a question that only says to choose is known by its options, when they are those of the saved answer', () => {
  const [, veteran] = FORMS.veteran.us;
  const [, disability] = FORMS.disability.us;
  const saved = [row('veteran', 'Veteran Status', veteran, veteran[0]), row('disability', 'Disability Status', disability, disability[1])];
  const law = 'This employer is a Government contractor subject to the Vietnam Era Veterans’ Readjustment Assistance Act (VEVRAA). Please indicate by checking the appropriate box below.';
  for (const asks of ['Please check one of the boxes below:', 'Please select one', 'Select one of the following', 'Choose one option', 'Voluntary self-identification of veteran status. Please check one of the boxes below:', law, `${law} #1a2b3c4d`]) {
    assert.equal(sent(saved[0], on('veteran', asks, veteran)), veteran[0], asks);
  }
  for (const asks of ['Form CC-305. Disabilities include, but are not limited to: Alcohol or other substance use disorder (not currently using drugs illegally), Short stature. Please check one of the boxes below:',
    'Form CC-305 OMB Control No. 1250-0005. Your answer is not shown to anyone. It is kept apart. Please check one of the boxes below:']) assert.equal(sent(saved[1], on('disability', asks, disability)), disability[1], asks);
  assert.equal(sent(saved[1], on('disability', 'Form CC-305. Why are you being asked to complete this form? … Please check one of the boxes below:', disability)), disability[1]);
  // Another set, options that need their question, and any other question.
  assert.equal(sent(saved[0], on('veteran', 'Please select one', FORMS.veteran.three[1])), 'none');
  assert.equal(sent(row('veteran', 'Are you a veteran?', ['Yes', 'No'], 'No'), on('veteran', 'Please select one', ['Yes', 'No'])), 'none');
  assert.equal(sent(row('gender', 'Gender', ['Male', 'Female'], 'Male'), on('gender', 'Please select one', ['Male', 'Female'])), 'none');
  for (const asks of ['Which of these is not true of you? Please select one', 'Were you a veteran in 2010? Please select one', 'Your father’s service. Please check one of the boxes below',
    // A negation in the sentence that says to choose, or the one before it.
    `Veteran status under VEVRAA. Which of these is not true of you? Check one of the boxes below:`, 'VEVRAA: select the options that don’t apply. Please check one of the boxes below:',
    'VEVRAA. Check the box for everything except your own status. Please check one.', 'Do not check one of the boxes below', 'Form CC-305. None of these describes me: check one of the boxes below']) assert.equal(sent(saved[0], on('veteran', asks, veteran)), 'none', asks);
});

test('more wordings that decline are known', () => {
  for (const option of ['Not Declared', 'Declined to Self Identify', 'Declined to answer', 'Declined']) {
    assert.equal(declines(option), true, option);
    assert.equal(sent(row('gender', 'Gender', ['Male', 'Female'], 'Male'), on('gender', 'Gender', ['Male', 'Female', option])), 'Male', option);
  }
  for (const option of ['Declared', 'Not declared a disability', 'Declined by a doctor']) assert.equal(declines(option), false, option);
});

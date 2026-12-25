// When a saved demographic answer may fill another form, and when it must be
// asked. A wrong match is worse than any number of questions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DECLINE, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { MEANINGS, declines, dependsOnWording, followers, followsFrom, matchDemographic, plain } from '../skills/shared/lib/demographics.mjs';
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
      'Asian - A person having origins in any of the original peoples of the Far East', 'American Indian or Alaska Native - A person having origins in any of the original peoples of North and South America',
      'Native Hawaiian or Other Pacific Islander - A person having origins in any of the peoples of Hawaii', 'Two or More Races - All persons who identify with more than one of the above five races', 'I do not wish to answer',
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
  ['race', 'us', 'Black or African American', 'short', 'Black'],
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
  ['race', 'us', 'White', 'beside', 'none'],
  ['race', 'us', 'White', 'mixed', 'none'],
  ['sexualOrientation', 'us', 'Gay', 'joined', 'none'],
  ['sexualOrientation', 'joined', 'Gay or Lesbian', 'us', 'none'],
  ['raceAndEthnicity', 'eeo', 'White (Not Hispanic or Latino)', 'plain', 'none'],
  ['raceAndEthnicity', 'plain', 'White', 'eeo', 'none'],
  ['ethnicity', 'named', 'Not Hispanic or Latino', 'uk', 'none'],
  // Several statuses in one option, or another question.
  ['veteran', 'us', 'I am not a protected veteran', 'three', 'none'],
  ['veteran', 'us', 'I am not a protected veteran', 'yesNo', 'none'],
  ['veteran', 'yesNo', 'No', 'us', 'none'],
  ['veteran', 'yesNo', 'No', 'protectedYesNo', 'none'],
  ['veteran', 'protectedYesNo', 'No', 'yesNo', 'none'],
  ['veteran', 'three', FORMS.veteran.three[1][1], 'yesNo', 'none'],
  ['disability', 'us', FORMS.disability.us[1][0], 'yesNo', 'none'],
  ['disability', 'us', FORMS.disability.us[1][1], 'older', 'none'],
  ['disability', 'yesNo', 'No', 'us', 'none'],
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

test('one answer settles the open questions it clearly fits, and they follow when it changes', () => {
  const given = row('gender', ...FORMS.gender.us, 'Male');
  const open = row('gender', ...FORMS.gender.startup, '');
  const unclear = row('gender', 'Gender', ['Man', 'Woman', 'Transgender man'], '');
  const race = row('race', ...FORMS.race.us, '');
  const own = row('gender', ...FORMS.gender.startup, '', { recipient: ['employer-a'], reuse: 'application', applicationId: ids.app.A });
  const all = [given, open, unclear, race, own];
  assert.deepEqual(followers(all, given), [{ answer: open, value: 'Man' }]);
  Object.assign(open, { value: 'Man', source: followsFrom(given.answerId) });
  assert.deepEqual(followers(all, given), []);
  assert.deepEqual(followers(all, { ...given, value: 'Female' }), [{ answer: open, value: 'Woman' }]);
  assert.deepEqual(followers(all, { ...given, value: DECLINE }).find((one) => one.answer === open).value, DECLINE);
  // What the person said themselves is never changed.
  open.source = 'person';
  assert.deepEqual(followers(all, { ...given, value: 'Female' }), []);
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
  const sense = (option) => plain(option).replace(/ a person having.*| all persons who.*/, '');
  const SAME = [
    ['male', 'man', 'm'], ['female', 'woman', 'f'], ['non binary', 'non binary person'],
    ['american indian or alaskan native', 'american indian or alaska native'], ['black or african american', 'black'],
    ['hispanic or latino', 'hispanic latinx'], ['white not hispanic or latino', 'white non hispanic'],
    ['black or african american not hispanic or latino', 'black non hispanic'], ['asian not hispanic or latino', 'asian non hispanic'],
    ['i identify as one or more of the classifications of a protected veteran', 'i identify as one or more of the classifications of protected veteran listed above', 'i am a protected veteran'],
    ['yes i have a disability or have had one in the past', 'yes i have a disability or have a history record of having a disability', 'yes i have a disability or previously had a disability'],
    ['no i do not have a disability and have not had one in the past', 'no i do not have a disability or a history record of having a disability'],
    ['heterosexual', 'straight', 'heterosexual straight'], ['she her', 'she her hers'], ['he him', 'he him his'], ['they them', 'they them theirs'],
  ];
  const BARE = {
    'are you hispanic latino': ['hispanic or latino', 'not hispanic or latino'], 'are you a protected veteran': ['i am a protected veteran', 'i am not a protected veteran'],
    'do you identify as transgender': ['yes i identify as transgender', 'no i do not identify as transgender'],
  };
  const whole = (question, option) => {
    const at = ['yes', 'no'].indexOf(plain(option));
    return at < 0 ? sense(option) : BARE[plain(question)]?.[at] ?? `${plain(question)}: ${plain(option)}`;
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
          assert.ok(a === b || SAME.some((set) => set.includes(a) && set.includes(b)), `${topic}: "${a}" became "${b}"`);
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
  assert.equal(sent([binary, wider], on('gender', ...FORMS.gender.us)), 'none', 'in other words');
  assert.equal(sent([binary, wider], on('gender', 'Gender', ['Man', 'Woman'])), 'Woman', 'the form it was given for');
  assert.equal(sent([binary, wider], on('gender', ...FORMS.gender.uk)), 'Non-binary');
  const unknown = row('gender', 'Gender', ['Man', 'Woman', 'Two-spirit'], 'Two-spirit');
  assert.equal(sent([binary, unknown], on('gender', ...FORMS.gender.us)), 'none');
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
  assert.equal(sent(row('veteran', 'Are you a veteran?', [], 'No'), on('veteran', ...FORMS.veteran.protectedYesNo)), 'none');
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
});

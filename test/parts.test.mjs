// Whose part of a form a field stands in, for the usual layouts: the applicant's
// parts are filled without a question, and another person's never are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutOthers } from '../skills/tapjob-apply/prepare/parts.mjs';

const MEANINGS = {
  Name: 'fullName', 'First name': 'firstName', 'Last name': 'lastName', 'Preferred name': 'preferredName', Email: 'email', 'Confirm email': 'email', Phone: 'phone', Location: 'location', Gender: 'demographics.gender', Race: 'demographics.race',
  Disability: 'demographics.disability', Veteran: 'demographics.veteran', Authorized: 'workAuthorization', 'Start date': 'startDate', LinkedIn: 'linkedinLink',
};
// [heading, 'Label, Label', title?]: one part each. Returns 'heading/label' of
// every field that is about somebody else.
function asked(parts) {
  const fields = parts.flatMap(([section, labels, title = 'Apply | Zorblat Careers']) => labels.split(', ').map((label) => ({ key: `${section}/${label}`, label, section, pageTitle: [title], ...(MEANINGS[label] && { meaning: MEANINGS[label] }) })));
  return [...aboutOthers(fields, ['Example Role', 'Example Co']).keys()].map((f) => f.key);
}
const EEO = [['Voluntary Self-Identification', 'Gender, Race, Veteran'], ['Voluntary Self-Identification of Disability', 'Disability, Name, Date']];

const ORDINARY = {
  'one part, any heading': ['', 'Apply Now', 'Quick Apply', 'Your Background', 'Submit your application', 'Zorblat', 'Join the crew!', 'Example Role', 'Who are you?', 'Tell us your story'].map((one) => [[one, 'Name, Email, Phone, Location, Current company, LinkedIn'], ...EEO]),
  'the address apart': ['Address', 'Home address', 'Where do you live?'].map((one) => [['Personal Information', 'First name, Last name, Email, Phone, Location'], [one, 'Street, City, Zip'], ...EEO]),
  'the same again under an ordinary heading': ['Contact details', 'Additional information', 'Review and Submit', 'Consent & Signature', 'Signature', 'Privacy consent', 'Background check authorization', 'I certify that the above is true', 'Create an account', 'Terms and conditions', 'At-Will Employment Acknowledgment', 'Fair Credit Reporting Act Disclosure', 'Sign and date', 'Attestation', 'GDPR consent', 'Equality monitoring', 'Job alerts', 'Accommodation request', 'Drug test consent', ''].map((one) => [['Personal Information', 'Name, Email, Phone'], [one, 'Name, Email, Phone']]),
  'its own company under any heading, and signed after': ['Zorblat', 'Hello there'].map((one) => [[one, 'Name, Email, Phone, Current company'], ['Consent & Signature', 'Name, Email'], ...EEO]),
  'an account first': ['Create an account', 'Sign in', 'Get started'].map((one) => [[one, 'Email'], ['Personal Information', 'Name, Email, Phone'], ...EEO]),
  'the name and the ways to reach them apart': [[['Personal Information', 'First name, Last name'], ['Contact Information', 'Email, Phone'], ['Zorblat', 'Email, Phone'], ...EEO]],
  'groups within one part': [
    [['My Information · Legal Name', 'First name, Last name'], ['My Information · Preferred Name', 'Preferred name'], ['My Information · Address', 'Location, Street, City'], ['My Information · Email Address', 'Email'], ['My Information · Phone', 'Phone'], ['My Experience · Work Experience 1', 'Job title, Company, From'], ['My Experience · Education 1', 'School, Degree'], ['Application Questions', 'Authorized, Start date'], ['Voluntary Disclosures', 'Gender, Race'], ['Self Identify', 'Name, Disability']],
    [['Zorblat · Name', 'First name, Last name'], ['Zorblat · Contact', 'Email, Phone']],
  ],
  'steps with titles of their own': [[['', 'Name, Email, Phone', 'Step 1: Personal details | Zorblat'], ['', 'Authorized, Start date', 'Step 2: Questions | Zorblat'], ['', 'Name, Disability', 'Step 3: Self-identification | Zorblat'], ['', 'Name', 'Step 4: Review and submit | Zorblat']]],
  'an unknown heading that asks for no name': ['Zorblat', 'More about the role'].map((one) => [['Your details', 'Name, Email, Phone, Gender'], [one, 'Email, Phone, Gender, Authorized']]),
  'a pair to confirm': [[['Your details', 'Name, Email, Confirm email'], ['Your details · Confirm email', 'Email']]],
};
test('an ordinary form is the applicant’s in every part', () => {
  for (const [name, forms] of Object.entries(ORDINARY)) for (const form of forms) assert.deepEqual(asked(form), [], `${name}: ${form.map(([one]) => one).join(' | ')}`);
});

const ME = ['Personal Information', 'Name, Email, Phone, Gender'];
const all = ([section, labels]) => labels.split(', ').map((label) => `${section}/${label}`);
test('a part about another person is never the applicant’s', () => {
  const person = 'Name, Email, Phone, Gender, Authorized, Notes';
  // Known by the heading alone, wherever it stands.
  for (const one of ['Emergency Contact', 'Reference 1', 'Professional Reference', 'Spouse', 'Supervisor Information', 'Line Manager Details', 'Recommender 1', 'Guarantor Details', 'Contact Person', 'Next of kin', 'Employee Referral', 'Your Partner']) {
    const part = [one, person];
    for (const form of [[ME, part], [part, ME], [part], [ME, part, ...EEO]]) assert.deepEqual(asked(form), all(part), one);
    assert.deepEqual(asked([[...ME, 'Step 1 | Zorblat'], ['', person, `${one} details | Zorblat`]]), all(['', person]), `title ${one}`);
  }
  // Known by a name that is asked again, or before the applicant's own part.
  for (const one of ['Zorblat', 'Plim 2', 'Bürge', 'Superviseur']) {
    const part = [one, person];
    for (const mine of [ME, ['Your details', ME[1]], ['', ME[1]], ['Quick Apply', ME[1]], ['Hello there', ME[1]]]) assert.deepEqual(asked([mine, part, ...EEO]), all(part), `${one} after ${mine[0]}`);
    assert.deepEqual(asked([part, ['Your details', ME[1]]]), all(part), `${one} before`);
    assert.deepEqual(asked([ME, [`${one} · More`, 'Gender'], part]), [...all([`${one} · More`, 'Gender']), ...all(part)], 'and the parts within it');
    assert.deepEqual(asked([[...ME, 'Step 1 | Acme'], ['', person, `${one} | Acme`]]), all(['', person]), `title ${one}`);
  }
  // Known by how they know each other, also as the only or the first part.
  for (const how of ['Relationship', 'Relationship to you', 'Relationship to applicant', 'How do you know this person?', 'How long have you known them?']) {
    for (const one of ['Zorblat', 'Contact details', '']) {
      const part = [one, `Name, Email, ${how}`];
      assert.deepEqual(asked([part]), all(part), `${one}: ${how}`);
      assert.deepEqual(asked([part, ['Your details', ME[1]]]), all(part), `${one}: ${how}, first`);
    }
  }
  // Known by where they work, beside an ordinary part for the applicant.
  assert.deepEqual(asked([['Zorblat', 'Name, Email, Company'], ME]), all(['Zorblat', 'Name, Email, Company']));
  assert.deepEqual(asked([ME, ['Zorblat', 'Name, Job title']]), all(['Zorblat', 'Name, Job title']));
});

test('the phone and address of an employer or a school are not the applicant’s, and the rest stays an ordinary question', () => {
  for (const one of ['Employment History 1', 'Previous Employer', 'Zorblat']) assert.deepEqual(asked([ME, [one, 'Company, Job title, Phone, Location, Duties']]), [`${one}/Phone`, `${one}/Location`], one);
  assert.deepEqual(asked([ME, ['Education 1', 'School, Location, Degree']]), ['Education 1/Location']);
});

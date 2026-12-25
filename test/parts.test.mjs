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

// One part without a heading, by the labels alone: '*' marks what is not the
// applicant's.
test('labels that point at somebody, and what stands with them, are not the applicant’s', () => {
  const MEANT = { name: 'fullName', first: 'firstName', last: 'lastName', phone: 'phone', email: 'email', gender: 'demographics.gender', resume: 'resume', city: 'location' };
  const cases = [
    'Full name:name, Email:email, Employee name (if referred):name*',
    'Full name:name, Email:email, If so, please provide their name:name*, Their phone:phone*',
    'Full name:name, Email:email, His or her email:email*',
    'Full name:name, Email:email, Name of the person who referred you:name*, Why us?:',
    'Full name:name, Email:email, Colleague’s name:name*, Phone:phone*, Why us?:, Gender:gender*',
    'Full name:name, Email:email, Spouse name:name*, Gender:gender*, Why us?:, City:city*',
    // Questions in between do not end the other person. A field that names the applicant does.
    'Full name:name, Email:email, Supervisor name:, May we contact?:, Phone:phone*, Notes:, Email:email*, Your gender:gender, City:city',
    'Full name:name, Email:email, Resume:resume, Colleague’s name:name*, How do they know you?:, City:city*, Your own phone:phone',
    // Asked twice, also in parts.
    'First name:first, Last name:last, Email:email, Phone:phone, Why us?:, Name:name*, Phone:phone*',
    'Full name:name, Email:email, Phone:phone, Why us?:, First name:first*, Last name:last*, Phone:phone*',
    'First name:first, Last name:last, Full legal name:name, Email:email, Home phone:phone, Mobile phone:phone',
    'Full name:name, Email:email, Phone:phone, Current employer:, Phone:phone*, City:city',
    'Full name:name, Email:email, Phone:phone, Full name:name*, Phone:phone*',
    'Full name:name, Email:email, Phone:phone, Resume:resume, Name:name*, Phone:phone*, Relationship:',
    'Name:name*, Phone:phone*, Email:email*, Relationship:',
    'Full name:name, Email:email, Do you know anyone who works here?:, Name:name*',
    'Full name:name, Email:email, Name of person completing this form:name',
    // The applicant's, twice.
    'Full name:name, Email:email, Confirm email:email, Home phone:phone, Mobile phone:phone, Why us?:, Full name:name, Date:',
    'Full name:name, Email:email, Resume:resume, Relationship to you:, Why us?:, Gender:gender',
    'Full name:name, Email:email, Phone:phone, Signature (full name):name, Confirm email:email',
  ];
  for (const one of cases) {
    const fields = one.split(/, (?=[^,]*:)/).map((said, i) => {
      const [label, kind] = said.replace(/^(.*):(.*)$/, '$1\n$2').split('\n');
      return { key: String(i), label, meaning: MEANT[kind.replace('*', '')], theirs: kind.endsWith('*') };
    });
    const others = aboutOthers(fields, ['Example Role']);
    assert.deepEqual(fields.filter((f) => f.meaning && others.has(f)).map((f) => f.label), fields.filter((f) => f.theirs).map((f) => f.label), one);
  }
});

test('a part about somebody else is known in the languages of the list, and a lone name in any other is asked', () => {
  for (const one of ['Contacto de emergencia', 'En caso de emergencia', 'Referencias', 'Cónyuge', 'Hijos', 'Personne à contacter en cas d’urgence', 'Contact d’urgence', 'Références', 'Conjoint', 'Notfallkontakt', 'Referenzen', 'Ehepartner', 'Kinder', 'Contato de emergência', 'Cônjuge', 'Contatto di emergenza', 'Referenze', 'Coniuge', 'Noodcontact', 'Referenties', 'Echtgenoot']) {
    assert.deepEqual(asked([ME, [one, 'Phone, Gender']]), all([one, 'Phone, Gender']), one);
    assert.deepEqual(asked([[one, 'Phone, Gender']]), all([one, 'Phone, Gender']), `${one} alone`);
  }
  for (const how of ['Parentesco', 'Lien de parenté', 'Verwandtschaftsverhältnis', 'Parentela', 'Relación con usted']) assert.deepEqual(asked([['Contact', `Name, Phone, ${how}`]]), all(['Contact', `Name, Phone, ${how}`]), how);
  for (const one of ['Datos personales', 'Coordonnées', 'Persönliche Angaben', 'Dados pessoais', 'Dati personali', 'Persoonlijke gegevens', 'Número de referencia 1234', 'Référence de l’offre']) assert.deepEqual(asked([ME, [one, 'Name, Phone']]).length, /refer|référ/i.test(one) ? 2 : 0, one);
  assert.deepEqual(asked([['Número de referencia 1234', 'Phone, Email']]), []);
  // No list for these.
  for (const one of ['Hätäyhteyshenkilö', '緊急連絡先', 'Kontakt alarmowy']) {
    assert.deepEqual(asked([[one, 'Name, Phone']]), all([one, 'Name, Phone']), one);
    assert.deepEqual(asked([['', 'Name, Phone', one]]), all(['', 'Name, Phone']), `title ${one}`);
    assert.deepEqual(asked([[one, 'Name, Email, Phone']]), [], `${one} with an email`);
  }
  assert.deepEqual(asked([['Personal Information', 'Name, Phone']]), []);
});

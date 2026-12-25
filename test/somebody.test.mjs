// Which headings are about somebody other than the applicant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutSomebodyElse, namesApplicant, titleAboutSomebodyElse } from '../skills/tapjob-apply/prepare/somebody.mjs';

const SOMEBODY = [
  'Emergency Contact', 'Emergency contacts', 'EMERGENCY CONTACT INFORMATION', 'Emergency Contact 1', 'Emergency details', 'Section 4: Emergency contact details', 'In case of emergency', 'Who should we contact in an emergency?', 'Person to notify',
  'Next of kin', 'Next-of-Kin Details', 'Spouse', 'Spouse’s details', 'Your spouse', 'Spouse / Partner', 'Spouse or domestic partner', 'Partner', 'Partner details', 'Your partner', 'Tell us about your partner', 'Partner’s information (optional)',
  'Dependants', 'Dependents', 'Dependant 1', 'Dependants and beneficiaries', 'Dependent children', 'Children', 'Your children', 'Child 2', 'Children’s names', 'Parent/Guardian', 'Parent or legal guardian information', 'Parents', 'Mother’s name', 'Family members', 'Family details',
  'References', 'Reference 1', 'Reference #2', 'Reference 1 of 3', 'Professional References', 'Your references', 'Employment references', 'References (minimum 2)', 'References - please give two people who know your work', 'Referee 1', 'Referees', 'Character reference',
  'Referred by', 'Referral', 'Employee referral', 'Referrer’s details', 'Who referred you?', 'Employee who referred you', 'Refer a friend', 'Relatives', 'Relatives employed at Example Co', 'Beneficiaries', 'Alternate contact',
  'Emergency Contact Centre Agent', 'Emergency Contact Handler', 'Relationship to spouse', 'Mother-in-law', 'Significant other', 'Reference 1 Personal Details', 'Reference No. 2', 'Reference data', 'Reference: Line Manager', 'Parental information', 'Secondary contact details',
  'Partner Manager Contact Details', 'Children’s Services Contact Information', 'Partner Zorblat', 'Partner Work', 'Partner Department', 'Partner Career', 'Supervisor Department', 'Alternate Contact’s Email', 'Dependent Care Details',
  'Supervisor Information', 'Supervisor', 'Line Manager Details', 'Hiring manager', 'Your manager', 'Manager’s email', 'Manager contact details', 'Recommender 1', 'Guarantor Details', 'Contact Person', 'Contact persons', 'Person to contact', 'Contact 2', 'Sons', 'Brothers', 'Sisters', 'Daughter', 'Sponsor information', 'Witness', 'Witnesses',
  'Colleague 1', 'Co-worker details', 'Mentor', 'Physician', 'Landlord', 'Recruiter details', 'Interpreter', 'Preparer information', 'Caregiver', 'Uncle', 'Co-signer', 'Other contacts', 'References, no friends', 'Reference number 2 personal details', 'Family working with us', 'Fiancé', 'Family names',
];
const NOBODY = [
  'Emergency Medicine Careers', 'Emergency Department', 'Emergency Services', 'Emergency Planning', 'Working in an emergency department', 'Accident and Emergency',
  'Children’s Services', 'Children and Young People', 'Child Care Assistant', 'Working with children', 'Working with children check', 'Partner Manager', 'Business Partner', 'HR Business Partner', 'Partner Success', 'Channel Partners', 'Your partner in hiring', 'Our partners',
  'Parental leave cover', 'Parental Leave Cover – Teacher', 'Parent company', 'Your parent company', 'Family Support Worker', 'Family Law', 'Family name', 'Your family name', 'Families', 'Spousal Support Officer',
  'Visa sponsorship', 'Will we need to sponsor you?', 'We are an equal opportunity employer', 'Primary contact', 'Customer Service Agent', 'Sales Manager', 'Management', 'Reference number', 'Reference: R-1234', 'Reference R-1234', 'Job reference 88123', 'Your reference number', 'Reference Data Analyst', 'Senior Partner Account Manager', 'Join our family', 'Children’s Hospital Careers', 'Alternate contact number', 'Emergency – Senior Nurse', 'Referral Coordinator', 'Dependent Care Programme', 'Dependability', 'Guardian Newspaper',
  'Your details', 'Contact details', 'Personal information', 'About you', 'Voluntary self-identification', 'Contact', 'Additional information', 'Address', 'Employment', 'Page 1', 'Primary contact information', 'Example Role', '',
];

test('a part is about somebody else by what its whole heading says', () => {
  for (const heading of SOMEBODY) assert.equal(aboutSomebodyElse(heading), true, heading);
  for (const heading of NOBODY) assert.equal(aboutSomebodyElse(heading), false, heading);
});

// What may only be somebody around the applicant counts whatever follows, also
// when it is no word at all. So do the others, until the rest plainly names work.
const PERSONS = ['Spouse', 'Spouse’s', 'Spouses', 'Husband', 'Wife', 'Next of kin', 'Emergency contact', 'Emergency Contact’s', 'Dependant', 'Dependent', 'Dependants', 'Dependent’s', 'Beneficiary', 'Beneficiary’s', 'Beneficiaries', 'Referee', 'Referee’s', 'Referrer', 'Your references',
  'Partner’s', 'Partner\'s', 'Parent’s', 'Parents’', 'Child’s', 'Guardian’s', 'Mother’s', 'Father’s', 'Reference’s', 'Relative’s', 'Your spouse', 'Section 2: Spouse', 'Domestic partner’s'];
// Every one of these alone, and in the plural.
const EVERY = ['spouse', 'husband', 'wife', 'dependant', 'dependent', 'beneficiary', 'referee', 'referrer', 'reference', 'recommender', 'guarantor', 'witness', 'relative', 'sibling', 'grandparent', 'grandchild', 'stepchild', 'supervisor', 'partner', 'parent', 'child', 'guardian', 'mother', 'father', 'son', 'daughter', 'brother', 'sister', 'aunt', 'uncle', 'cousin', 'niece', 'nephew',
  'friend', 'colleague', 'coworker', 'mentor', 'doctor', 'physician', 'landlord', 'recruiter', 'interpreter', 'translator', 'preparer', 'professor', 'carer', 'caregiver', 'sponsor', 'nominee', 'contact person', 'line manager', 'hiring manager', 'emergency contact'];
const ODD = { wife: 'wives', child: 'children', grandchild: 'grandchildren', stepchild: 'stepchildren', beneficiary: 'beneficiaries', witness: 'witnesses' };
const EITHER = ['Partner', 'Partners', 'Children', 'Children’s', 'Child', 'Parent', 'Parents', 'Family', 'Guardian', 'Emergency', 'Reference', 'References', 'Referral', 'Reference 1', 'Your partner', 'Legal guardian', 'Parent/Guardian'];
const ENDINGS = ['', 'details', 'Personal Details', 'Personal Information', 'Basic Information', 'Demographics', 'Demographic questions', 'Gender', 'Race and ethnicity', 'Date of birth', 'Email', 'Phone number', 'Home address', 'Occupation', 'Employer', 'Work authorization', 'Background', 'Profile',
  'Zorblat', 'xqv 7 plim', '– please complete', '(if any)', '2'];
const WORK = ['Emergency Medicine', 'Emergency Services', 'Emergency Department', 'Family Services Department', 'Children’s Department', 'Emergency Nurse', 'Emergency Planning Officer', 'Children’s Services', 'Children’s Services Manager', 'Children’s Nurse', 'Child Care Assistant', 'Family Law', 'Family Support Worker', 'Family Services Coordinator', 'Parental leave cover',
  'Partner Manager', 'Senior Partner Manager', 'Partner Marketing Manager', 'Partner Success', 'HR Business Partner', 'Guardian News', 'Referral Coordinator', 'Reference Data Analyst'];

test('an unknown word after a person around the applicant never makes a part the applicant’s own', () => {
  for (const ending of ENDINGS) {
    for (const who of PERSONS) {
      for (const heading of [`${who} ${ending}`, `${who} ${ending}`.toUpperCase()]) {
        assert.equal(aboutSomebodyElse(heading), true, heading);
        assert.equal(titleAboutSomebodyElse(heading), true, `title ${heading}`);
      }
    }
    for (const who of EITHER) assert.equal(aboutSomebodyElse(`${who} ${ending}`), true, `${who} ${ending}`);
  }
  // Beside work, a person still counts, and so does what is not work.
  for (const work of WORK) {
    assert.equal(aboutSomebodyElse(work), false, work);
    assert.equal(titleAboutSomebodyElse(work), false, `title ${work}`);
    for (const who of PERSONS) assert.equal(aboutSomebodyElse(`${work} – ${who}`), true, `${work} – ${who}`);
    for (const ending of ['personal details', 'zorblat']) if (!/reference/i.test(work)) assert.equal(aboutSomebodyElse(`${work} ${ending}`), true, `${work} ${ending}`);
  }
});

test('every word for a person counts in the singular, the plural and the possessive', () => {
  for (const one of EVERY) {
    const many = ODD[one] ?? `${one}s`;
    for (const heading of [one, many, `${one} details`, `${many} information`, `${one} 2`, `${one}’s email`, `Add a ${one}`, `Zorblat ${many}`]) assert.equal(aboutSomebodyElse(heading), true, heading);
    for (const title of [`${one} details`, `${many} information`, `${one} 2`, `Add a ${one}`, ...(many === 'children' ? [] : [`${one}’s email`])]) assert.equal(titleAboutSomebodyElse(title), true, `title ${title}`);
  }
});

test('the title of a page is judged alike, but a word an employer or a job may be called is not enough', () => {
  const alone = ['Partner', 'Children', 'Emergency', 'Parents', 'Family', 'Guardian', 'The Guardian', 'Parent & Child', 'Family First', 'Friend', 'Referral', 'Example Co | Partner', 'Partner – Example Co', 'Partner Zorblat', 'Children in Example', 'Your application to Partner Group', 'Guardian Media Group contact information', 'Family Action', 'Emergency Medicine Information', 'Supervisor', 'Night Shift Supervisor', 'Smith & Sons', 'Example Brothers', 'Job reference: 88123', 'Partner Work'];
  for (const title of [...NOBODY, ...alone]) assert.equal(titleAboutSomebodyElse(title), false, title);
  for (const title of ['Emergency Contact', 'Emergency details', 'Your References', 'References', 'Next of kin', 'Spouse', 'Dependants', 'Your partner', 'Partner details', 'Your children', 'Parent/Guardian information',
    'Emergency Contact | Example Co', 'Example Co – References', 'Step 3: Next of kin', 'Referred by', 'Professional references', 'Partner Personal Details', 'Partner Demographics', 'Children Basic Information', 'Spouse Personal Details', 'Partner’s Gender', 'Referee', 'Emergency Contact Zorblat', 'Reference', 'Reference 1', 'Professional Reference', 'Add a Reference', 'Example Co | Reference', 'Supervisor Information', 'Line Manager Details', 'Recommender 1', 'Guarantor Details', 'Contact Person', 'Current Supervisor', 'Previous Supervisor', 'Former Supervisor 2', 'Previous supervisors | Example Co']) assert.equal(titleAboutSomebodyElse(title), true, title);
});

test('only a heading that plainly names the applicant ends the title of a page', () => {
  for (const heading of ['Your details', 'About you', 'Applicant', 'Applicant’s details', 'Your personal information', 'Candidate information', 'Your contact details', 'Step 1: About you', 'Tell us about yourself', 'My details']) assert.equal(namesApplicant(heading), true, heading);
  for (const heading of ['Details', 'Contact details', 'Personal details', 'Your emergency contact', 'Your references', 'Your application', 'Voluntary questions', 'Your partner’s details', 'Details of the person', 'Their details', '']) assert.equal(namesApplicant(heading), false, heading);
});

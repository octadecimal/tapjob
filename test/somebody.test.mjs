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
];
const NOBODY = [
  'Emergency Medicine Careers', 'Emergency Department', 'Emergency Services', 'Emergency Contact Centre Agent', 'Emergency Contact Handler', 'Emergency Planning', 'Working in an emergency department', 'Accident and Emergency',
  'Children’s Services', 'Children and Young People', 'Child Care Assistant', 'Working with children', 'Working with children check', 'Partner Manager', 'Business Partner', 'HR Business Partner', 'Partner Success', 'Channel Partners', 'Your partner in hiring', 'Our partners',
  'Parental leave cover', 'Parental Leave Cover – Teacher', 'Parent company', 'Your parent company', 'Family Support Worker', 'Family Law', 'Family name', 'Your family name', 'Families', 'Spousal Support Officer',
  'Reference number', 'Reference: R-1234', 'Reference R-1234', 'Job reference 88123', 'Your reference number', 'Reference Data Analyst', 'Reference data', 'Emergency – Senior Nurse', 'Referral Coordinator', 'Dependent Care Programme', 'Dependability', 'Guardian Newspaper',
  'Your details', 'Contact details', 'Personal information', 'About you', 'Voluntary self-identification', 'Contact', 'Additional information', 'Address', 'Employment', 'Page 1', 'Primary contact information', 'Example Role', '',
];

test('a part is about somebody else by what its whole heading says', () => {
  for (const heading of SOMEBODY) assert.equal(aboutSomebodyElse(heading), true, heading);
  for (const heading of NOBODY) assert.equal(aboutSomebodyElse(heading), false, heading);
});

test('the title of a page is judged alike, but a word an employer or a job may be called is not enough', () => {
  const alone = ['Partner', 'Children', 'Emergency', 'Parents', 'Family', 'Guardian', 'The Guardian', 'Parent & Child', 'Family First', 'Friend', 'Referral', 'Example Co | Partner', 'Partner – Example Co'];
  for (const title of [...NOBODY, ...alone]) assert.equal(titleAboutSomebodyElse(title), false, title);
  for (const title of ['Emergency Contact', 'Emergency details', 'Your References', 'References', 'Next of kin', 'Spouse', 'Dependants', 'Your partner', 'Partner details', 'Your children', 'Parent/Guardian information',
    'Emergency Contact | Example Co', 'Example Co – References', 'Step 3: Next of kin', 'Referred by', 'Professional references']) assert.equal(titleAboutSomebodyElse(title), true, title);
});

test('only a heading that plainly names the applicant ends the title of a page', () => {
  for (const heading of ['Your details', 'About you', 'Applicant', 'Applicant’s details', 'Your personal information', 'Candidate information', 'Your contact details', 'Step 1: About you', 'Tell us about yourself', 'My details']) assert.equal(namesApplicant(heading), true, heading);
  for (const heading of ['Details', 'Contact details', 'Personal details', 'Your emergency contact', 'Your references', 'Your application', 'Voluntary questions', 'Your partner’s details', 'Details of the person', 'Their details', '']) assert.equal(namesApplicant(heading), false, heading);
});

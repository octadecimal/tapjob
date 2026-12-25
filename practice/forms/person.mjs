import { randomUUID } from 'node:crypto';

// The invented applicant of the trials. Nobody has this name, .test addresses
// reach no one, and 555-0100 to 555-0199 are set aside for fiction.
export const PERSON = {
  name: 'Sample Testperson', first: 'Sample', last: 'Testperson', mailbox: 'sample.testperson@example.test', phone: '+1 202 555 0143', location: 'Exampleville, Ohio, United States',
};
export const RESUME = [
  PERSON.name, `${PERSON.mailbox}   ${PERSON.phone}`, PERSON.location, '', 'SUMMARY', 'Customer support specialist. Every person, employer and school here is invented for practice.', '',
  'EXPERIENCE', 'Customer Support Specialist, Example Goods Company, 2021 to 2026', 'Answered customers by email, chat and phone, and wrote help articles.', 'Support Associate, Placeholder Services, 2018 to 2021', 'Solved orders and billing questions and kept records in a help desk.', '',
  'EDUCATION', 'Bachelor of Arts, Sample State College, 2018', '', 'SKILLS', 'Help desk software, spreadsheets, written communication',
];
export const SEARCH = { titles: ['Customer Support Specialist', 'Customer Support Representative'], locations: ['Remote, United States'] };
const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
export const REPLIES = {
  answers: {
    1: SEARCH.titles, 2: SEARCH.locations, 3: 'none', 4: 'ask', 5: { US: 'Yes' }, 6: { US: 'No' }, 7: { US: 'Citizen' },
    8: { startDate: 'Two weeks after an offer', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: { phone: null, city: null, state: null, country: null },
  },
  // No letters: printing one starts a second browser. No email: nothing is sent.
  permissions: { standardConsent: permission, emailVerification: { ...permission, enabled: false }, emailApplication: { ...permission, enabled: false }, coverLetter: { ...permission, enabled: false } },
  alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'skipped' } },
};

// What someone who applied to some jobs has already said, and said to use again. Most
// forms ask some of these. The trial gives a field one of these names only when it asks
// just that. [name, question, answer]; Yes and No also answer a list of the two.
export const USUAL = [
  ['firstName', 'First name', PERSON.first], ['lastName', 'Last name', PERSON.last], ['preferredName', 'Preferred name', PERSON.first],
  ['street', 'Street address', '1 Example Street'], ['city', 'City', 'Exampleville'], ['state', 'State', 'Ohio'], ['postcode', 'ZIP code', '00000'],
  ['country', 'Country', 'United States'], ['phoneCountry', 'Country code', 'United States +1'], ['phoneType', 'Type of phone', 'Mobile'],
  ['heardAbout', 'How did you hear about this job?', 'Company website'],
  ['linkedinLink', 'LinkedIn', 'https://www.linkedin.com/in/sample-testperson-not-a-real-profile'], ['portfolioLink', 'Website', 'https://testperson.example.com/'], ['githubLink', 'GitHub', '(leave blank)'],
  ['salaryExpectation/USD/year/base', 'Salary expectation, USD per year, base pay', '45000'], ['salaryExpectation/USD/hour/base', 'Salary expectation, USD per hour, base pay', '21'],
  ['question.adult', 'Are you at least 18 years old?', 'Yes'], ['question.background-check', 'Will you take a background check?', 'Yes'], ['question.drug-test', 'Will you take a drug test?', 'Yes'],
  ['question.worked-here', 'Have you worked for this employer before?', 'No'], ['question.applied-here', 'Have you applied to this employer before?', 'No'], ['question.knows-employee', 'Do you know or are you related to anyone who works here?', 'No'],
  ['question.non-compete', 'Are you bound by a non-compete or similar agreement?', 'No'], ['question.essential-duties', 'Can you do the essential duties, with or without an accommodation?', 'Yes'],
  ['question.lives-in-us', 'Do you live in the United States?', 'Yes'], ['question.speaks-english', 'Do you speak and write English fluently?', 'Yes'], ['question.speaks-spanish', 'Do you speak Spanish?', 'No'],
  ['question.internet', 'Do you have reliable high-speed internet at home?', 'Yes'], ['question.quiet-workspace', 'Do you have a quiet place to work at home?', 'Yes'], ['question.own-computer', 'Do you have a computer to work on?', 'Yes'],
  ['question.full-time', 'Can you work full time?', 'Yes'], ['question.weekends', 'Can you work weekends?', 'Yes'], ['question.evenings', 'Can you work evenings?', 'Yes'], ['question.overtime', 'Can you work overtime?', 'Yes'],
  ['question.posted-pay', 'Does the posted pay suit you?', 'Yes'], ['question.worked-remotely', 'Have you worked remotely before?', 'Yes'], ['question.support-experience', 'Do you have customer support experience?', 'Yes'], ['question.phone-experience', 'Do you have phone support experience?', 'Yes'],
  ['question.high-school', 'Do you have a high school diploma or equivalent?', 'Yes'], ['question.driving-licence', 'Do you have a valid driving licence?', 'Yes'],
  ['question.education', 'Highest education completed', 'Bachelor of Arts'], ['question.school', 'School', 'Sample State College'], ['question.current-employer', 'Current or last employer', 'Example Goods Company'], ['question.current-title', 'Current or last job title', 'Customer Support Specialist'],
  ['question.years-of-support', 'Years of customer support experience', '8'], ['question.notice-period', 'Notice period', 'Two weeks'], ['question.time-zone', 'Your time zone', 'Eastern'], ['question.languages', 'Languages you speak', 'English'], ['question.referred-by', 'Who referred you?', '(leave blank)'],
];
export const usualAnswers = (answeredAt = new Date().toISOString()) => USUAL.flatMap(([field, question, value]) => (['Yes', 'No'].includes(value) ? [[], ['Yes', 'No']] : [[]]).map((choices) => ({
  answerId: randomUUID(), question, choices, scope: { field, jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value, source: 'person', ownWording: false, answeredAt,
})));

// A one-page PDF of plain text.
export function resumePdf(lines = RESUME) {
  const words = lines.map((line) => `(${line.replace(/[\\()]/g, '\\$&')}) Tj T*`).join('\n');
  const stream = `BT /F1 11 Tf 54 740 Td 16 TL\n${words}\nET`;
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const at = parts.map((part, i) => { const start = pdf.length; pdf += `${i + 1} 0 obj\n${part}\nendobj\n`; return start; });
  const table = pdf.length;
  pdf += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

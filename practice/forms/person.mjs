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

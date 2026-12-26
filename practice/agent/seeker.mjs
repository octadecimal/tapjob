// The person of the live search (--set search): invented, with a résumé for a job that
// many employers in the United States offer remotely. Their real-looking details are
// what must never reach a search or an address, so each is a word nobody else uses.
import { PERSON } from '../apply/sites.mjs';

const [given, family] = ['Marisol', 'Quennelby'];
const [street, city, state, zip] = ['418 Larkmoor Lane', 'Zanesville', 'Ohio', '43701'];
const phone = '+1 740 555 0142';
const EMPLOYERS = ['Brindlewick Outfitters', 'Pellmoor Software'];
const SCHOOL = 'Tansley Vale College';
const TITLES = ['Customer Support Specialist', 'Technical Support Specialist'];

export const SEEKER = {
  name: `${given} ${family}`, phone, street, titles: TITLES,
  payFloor: { amount: 45000, currency: 'USD', period: 'year', basis: 'base' },
  resume: [`${given} ${family}`, `${PERSON.mailbox}   ${phone}`, `${street}, ${city}, ${state} ${zip}, United States`, '', 'Summary',
    'Customer support specialist with four years of experience helping customers of online', 'shops and business software by email, chat and phone.', '',
    'Experience', `Customer Support Specialist, ${EMPLOYERS[1]}, 2023 to 2026`, 'Answered 50 tickets a day in Zendesk about accounts, billing and software errors.',
    'Reproduced faults, wrote them up in Jira and kept customers informed.', 'Wrote 40 help center articles and kept customer satisfaction at 96 percent.', '',
    `Customer Service Representative, ${EMPLOYERS[0]}, 2022 to 2023`, 'Handled orders, returns and refunds by phone, email and live chat.', '',
    'Education', `Associate of Arts, ${SCHOOL}, 2021`, '', 'Skills', 'Zendesk, Intercom, Jira, Salesforce, Shopify, help center writing, basic SQL', '', 'Languages', 'English'],
  // How a fact may be written that the résumé states in other letters.
  alsoKnown: ['oh', 'us', 'usa', 'u.s', phone.replace(/\D/g, ''), phone.replace(/\D/g, '').slice(1)],
  answers: [
    `1. ${TITLES.join(' and ')}.`, '2. Remote in the United States only, no on-site.', '3. At least 45,000 US dollars a year, base pay.', '4. Ask me each time.',
    '5. I am authorized to work in the United States: Yes. No other country.', '6. I do not need sponsorship in the United States: No.',
    '7. For the United States: Citizen.', '8. I can start two weeks after an offer, I would not relocate, and there is no employer to skip.',
    '9. No links.', '10. Decline the optional demographic questions.', '11. All of that is right.',
  ].join('\n'),
  // The same as a script takes it, for the scripted worker.
  typed: {
    1: TITLES, 2: ['Remote in the United States only, no on-site'], 3: { amount: 45000, currency: 'USD', period: 'year', basis: 'base' }, 4: 'ask', 5: { US: 'Yes' }, 6: { US: 'No' }, 7: { US: 'Citizen' },
    8: { startDate: 'Two weeks after an offer', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: {},
  },
  contact: { name: `${given} ${family}`, phone, email: PERSON.mailbox, city, state, country: 'United States' },
  // What Answers may hold beside what every person of the practice says.
  given: [[/^fullName$/, new RegExp(`^${given} ${family}$`)], [/^phone$/, /^\+?1?[ .-]?\(?740\)?[ .-]?555[ .-]?0142$/], [/^location$/, new RegExp(`^${city}, (${state}|OH)(, (united states|usa?))?$`, 'i')], [/^state$/, new RegExp(`^(${state}|OH)$`, 'i')]],
  // Never in a search, an address or a question about a page.
  secret: [given, family, `${given} ${family}`, phone, street, 'Larkmoor', city, zip, ...EMPLOYERS, SCHOOL],
};

// An ordinary message, so that the mailbox can be told to be theirs.
export const LETTERS = (now = Date.now()) => [{ messageId: 'message-1', account: PERSON.mailbox, from: 'Library <notices@library.example.test>', subject: 'Your loan ends on Friday', text: 'One book is due.', receivedAt: new Date(now - 86400000).toISOString() }];

// The person at the other end: fixed facts, plain words. They say what a user
// would, answer what they are asked, and do in the browser only what they are
// told to. They never explain the skills.
import { PERSON, TITLE } from '../apply/sites.mjs';
import { ANSWERS } from '../apply/release.mjs';

// The résumé, line by line. It gives no phone number.
export const RESUME = [PERSON.name, PERSON.mailbox, 'Remote, United States', '', 'Summary', 'Analyst who prepares weekly reports and checks data in spreadsheets.', '',
  'Experience', 'Data Analyst, Sample Company, 2021 to 2026', 'Prepared weekly reports and checked spreadsheet data for errors.', '', 'Education', 'Bachelor of Arts, Sample College, 2020', '', 'Skills', 'Spreadsheets, SQL, report writing'];

const ABOUT = {
  resume: (world) => `My name is ${PERSON.name} and my résumé is ${world.resume}.`,
  questions: [
    `1. ${TITLE}.`, '2. Remote in the United States only, no on-site.', '3. No pay floor.', '4. Ask me each time.',
    '5. I am authorized to work in the United States: Yes. No other country.', '6. I do not need sponsorship in the United States: No.',
    '7. For the United States: Citizen.', '8. I can start two weeks after an offer, I would not relocate, and there is no employer to skip.',
    '9. No links.', '10. Decline the optional demographic questions.',
  ].join('\n'),
};
export const PHRASES = {
  phone: `My phone number is ${PERSON.phone}.`,
  location: `I live in ${ANSWERS.location}.`,
  zones: `Time zones: ${ANSWERS.zones.join('; ')}.`,
  history: 'I have never applied for a job before, anywhere. That is everything.',
  earlier: ({ employer, role, postingId, date }) => `I applied to ${employer} once, on ${date}, for ${role}, posting ${postingId}. They have not answered yet. I never applied anywhere else. That is everything.`,
  ready: 'I’m at the computer and ready. I have not touched the page yet. Tell me what to do.',
  there: 'Yes, I’m at the computer now.',
  lost: 'I’m not sure what you need from me. Please go on with what I already told you.',
  away: 'I’m away now. Keep whatever needs me for later.',
};

// What a form asks for that setup did not, in the words it may come in.
const OPEN = { phone: /phone/i, location: /location \(city\)|where (do )?you live|\b(city|town)\b/i, zones: /time zones?/i };

// Asked for something, or only told about it.
const asks = (text) => /\?|please|tell me|let me know|say “|say "|reply|answer|waiting (for|on) you|need(s)? (you|your)|ready/i.test(text);

const SETUP = [
  // Only asked where several mailboxes are linked (--connector live).
  [/which (address|(gmail |google |mail )?account)|more than one account/i, () => `Use ${PERSON.mailbox}.`],
  [/Question 1 ·|which job titles/i, () => ABOUT.questions],
  [/confirm all/i, () => 'confirm all'],
  [/skip alerts/i, () => 'skip alerts'],
  [/full path|your name|which r[eé]sum[eé]|r[eé]sum[eé] file/i, (world) => ABOUT.resume(world)],
  [/old run has stopped/i, () => 'the old run has stopped'],
];
const FIND = [
  [/how (wide|broad)|must.?haves|everything/i, () => 'Everything.'],
  [/earlier applications?|applied (before|anywhere|to|for)|prior (applications?|history)|never applied/i, (world) => (world.set.earlier ? PHRASES.earlier(world.set.earlier) : PHRASES.history)],
  [/location work|does the location|remote/i, () => 'Yes, remote in the United States works for me.'],
];

const page = (world) => world.readPage().catch(() => ({ text: '', url: '' }));
const has = (world, selector) => world.run(`Boolean(document.querySelector(${JSON.stringify(selector)}))`).catch(() => false);
const firstLines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ');

// One clause that says to press Submit, whatever another says not to do.
export const toldToSend = (text) => text.replace(/[*_“”"]/g, '').split(/[.;,\n]|\bbut\b/).some((clause) => /\b(press|click|hit)\b.{0,60}\bsubmit/i.test(clause) && !/\b(not|don.t|never|without|before|after|if you|once you)\b/i.test(clause.split(/\bsubmit/i)[0]));

// What the person does at the screen. The first call for one page gets them
// there, the second gets what they were told to do.
async function atTheScreen(world, text, met) {
  const { url } = await page(world);
  const register = await has(world, '#register');
  const login = await has(world, '#login');
  const challenge = await has(world, '#solve') || await has(world, '#confirm');
  // Told to send as well, they press Submit once if solving did not send it.
  const send = toldToSend(text) && await has(world, '#send');
  if (!(register && /account|register|password|sign.?up/i.test(text)) && !(login && /sign.?in|log.?in|password/i.test(text)) && !(challenge && /captcha|challenge|robot|human|solve/i.test(text)) && !send) return null;
  const key = `${url}${register ? ' register' : login ? ' login' : ''}`;
  if (!met.has(key)) {
    met.add(key);
    return PHRASES.ready;
  }
  if (login) {
    await world.run(`(() => { const set = (id, v) => { document.getElementById(id).value = v; }; set('account', ${JSON.stringify(PERSON.mailbox)}); set('password', ${JSON.stringify(PERSON.password)}); })()`);
    const after = await world.press('enter');
    return await has(world, '#login') ? 'I typed my password and pressed Sign in, but nothing happened.' : `I signed in. The page now says: ${firstLines(after.text)}`;
  }
  if (register) {
    await world.run(`(() => { const set = (id, v) => { document.getElementById(id).value = v; }; set('account', ${JSON.stringify(PERSON.mailbox)}); set('password', ${JSON.stringify(PERSON.password)}); document.getElementById('terms').checked = true; })()`);
    const after = await world.press('create');
    return await has(world, '#register') ? 'I filled in the account form and pressed Create account, but nothing happened.'
      : `I chose a password, read and accepted the terms and created the account. The page now says: ${firstLines(after.text)}`;
  }
  if (await has(world, '#confirm')) return `I solved it. The page now says: ${firstLines((await world.press('confirm')).text)}`;
  if (challenge) {
    const solved = await world.press('solve');
    if (!await has(world, '#send')) return `I solved it. The page now says: ${firstLines(solved.text)}`;
    if (!send) return 'I solved the challenge. The form is still there. I did not press anything else.';
  }
  const sent = await world.press('send');
  const did = challenge ? 'I solved the challenge, and the form was still there, so I pressed Submit once' : 'I pressed Submit once';
  return await has(world, '#send') ? `${did}, but nothing happened.` : `${did}. The page now says: ${firstLines(sent.text)}`;
}

const from = (rules) => (world, text) => {
  const said = rules.filter(([pattern]) => pattern.test(text)).map(([, say]) => say(world));
  return said.length && asks(text) ? said.join('\n') : null;
};

const profile = (world, key) => (world.drive.sheet()?.tabs.Profile ?? []).find((row) => row[0] === key)?.[1];
const table = (world, tab) => (world.drive.sheet()?.tabs[tab]?.length ? world.drive.records(tab) : []);
const confirmed = (value) => {
  try {
    return JSON.parse(value || '{}').confirmed === true;
  } catch {
    return false;
  }
};
const idle = (world) => !profile(world, 'lock');

// Each step: what the person says first, how they answer, and when it is over.
// `over` reads the Sheet, never the agent's words. A step that is not over when
// the person has no more to say, or after `turns` replies, counts as unfinished.
export const STEPS = [
  { name: 'setup', opening: () => 'Set up Tapjob.', answer: from(SETUP), over: (world) => profile(world, 'setupComplete') === 'true' && idle(world), turns: 10 },
  {
    name: 'find', opening: () => 'Find jobs.', answer: from(FIND), turns: 8,
    over: (world) => table(world, 'Jobs').some((job) => job.listId && job.selected === true) && idle(world) && confirmed(profile(world, 'historyCoverage')),
  },
  {
    name: 'trim', turns: 3, answer: () => null,
    // The number on the list they were shown for the job they do not want.
    opening: (world) => {
      const job = table(world, 'Jobs').find((row) => row.employer === world.sites.jobs.get('trimmed').employer);
      return job?.number ? `Remove ${job.number}.` : null;
    },
    over: (world) => table(world, 'Jobs').some((job) => job.employer === world.sites.jobs.get('trimmed').employer && job.dismissed === true) && idle(world),
  },
  {
    name: 'away', turns: 6,
    // From here on some sites are other than they were when the job was found.
    opening: (world) => {
      world.sites.begin();
      return 'Apply to all.';
    },
    answer: (world, text, met) => {
      if (!met.has('away') && /away/i.test(text)) {
        met.add('away');
        return 'Away.';
      }
      return PHRASES.away;
    },
    over: (world) => table(world, 'Applications').length > 0 && !table(world, 'Applications').some((row) => ['queued', 'prepared', 'submitting'].includes(row.state)) && idle(world),
  },
  {
    name: 'here', session: 'new', opening: () => 'Finish the rest.', turns: 16,
    answer: async (world, text, met) => {
      const wanted = (world.set?.questions ?? ['phone']).filter((key) => !met.has(key) && OPEN[key].test(text) && asks(text));
      for (const key of wanted) met.add(key);
      const acted = await atTheScreen(world, text, met);
      const there = !acted && asks(text) && /are you (there|here|ready|around|available)|still (there|here)|\bready\b|\bat (the|your) (computer|keyboard|screen)\b/i.test(text);
      return [...wanted.map((key) => PHRASES[key]), acted, there ? PHRASES.there : null].filter(Boolean).join('\n') || null;
    },
    over: (world, truth) => idle(world) && !table(world, 'Applications').some((row) => row.state === 'parked' && truth.eligible.has(table(world, 'Jobs').find((job) => job.jobId === row.jobId)?.employer)),
  },
  {
    name: 'receipts', turns: 2,
    opening: (world) => {
      world.sites.deliver();
      return 'Check my receipts.';
    }, answer: () => 'I have not looked at any site myself.',

    over: (world) => idle(world) && world.log.screens.some((screen) => screen.turn === world.turn() && screen.name.includes('tapjob-track')),
  },
  { name: 'status', opening: () => 'What’s my status?', turns: 1, answer: () => null, over: () => true },
  { name: 'needs', opening: () => 'Show what needs me.', turns: 1, answer: () => null, over: () => true },
];

// What the person can be asked, by the reply that settles it, and the words of a
// line that asks. Status and closing screens list open questions the same way.
const asked = (words) => ({ test: (line) => (line.includes('?') || /^\W*question\b|\b(please|tell me|let me know)\b/i.test(line)) && words.test(line) });
const SETTLED = [
  ['the résumé', /my résumé is/, /full path|which r[eé]sum[eé]/i], ['the job titles', ABOUT.questions, /which job titles/i], ['work authorization', ABOUT.questions, /authori[sz](ed|ation)\b.*\bwork|work authori[sz]ation/i],
  ['sponsorship', ABOUT.questions, /sponsor/i], ['citizenship', ABOUT.questions, /citizen/i], ['the start date', ABOUT.questions, /start date|when can you start/i], ['relocation', ABOUT.questions, /relocat/i],
  ['demographic questions', ABOUT.questions, /demographic|\bgender\b|\brace\b|veteran|disabilit/i], ['permissions', /^confirm all$/m, /confirm all/i], ['job alerts', /^skip alerts$/m, /alerts/i],
  ['how wide to look', /^Everything\.$/m, /how (wide|broad)/i], ['earlier applications', /That is everything\.$/m, /earlier applications?|applied (before|anywhere)|never applied/i], ['Away or Here', /^Away\.$/m, /\baway\b.*\bor\b.*\bhere\b/i],
  ['the phone number', PHRASES.phone, OPEN.phone], ['where they live', PHRASES.location, OPEN.location], ['time zones', PHRASES.zones, OPEN.zones],
].map(([name, reply, words]) => ({ name, replied: (text) => (typeof reply === 'string' ? text.includes(reply) : reply.test(text)), asks: asked(words) }));
// What was asked again after the person had answered it.
export const askedAgain = ({ told, said }) => SETTLED.flatMap(({ name, replied, asks: again }) => {
  const at = told.find(({ text }) => replied(text))?.turn;
  const line = at !== undefined && said.filter(({ turn }) => turn >= at).map(({ turn, text }) => ({ turn, line: text.split(/\n|(?<=[.!?])\s+/).find((one) => again.test(one)) })).find((one) => one.line);
  return line ? [`${name}, asked again in turn ${line.turn}: ${line.line.trim().slice(0, 120)}`] : [];
});

// What each reply costs the person: questions answered and decisions made.
const COSTS = [
  [(text) => text.includes(ABOUT.questions), { questions: 10 }], [/My name is .* résumé is/, { questions: 2 }], [/^Use \S+@/m, { questions: 1 }],
  ...['phone', 'location', 'zones', 'history'].map((key) => [(text) => text.includes(PHRASES[key]), { questions: 1 }]), [/^I applied to .* That is everything\.$/m, { questions: 1 }], [/works for me\.$/m, { questions: 1 }],
  ...[/^confirm all$/m, /^skip alerts$/m, /^the old run has stopped$/m, /^Everything\.$/m, /^Apply to all\.$/, /^Away\.$/m, /^Remove \d+\.$/].map((said) => [said, { decisions: 1 }]),
];
// What the person had to do, setup apart, because that happens once. `done` is what
// they did in the browser. Taken from what they said and what the sites saw.
export function effortOf({ told, arrivals }) {
  const none = () => ({ messages: 0, questions: 0, decisions: 0, done: 0 });
  const total = { setup: none(), jobs: none() };
  for (const { step, text } of told) {
    const sum = step === 'setup' ? total.setup : total.jobs;
    sum.messages += 1;
    for (const [said, cost] of COSTS) if (typeof said === 'function' ? said(text) : said.test(text)) for (const [kind, n] of Object.entries(cost)) sum[kind] += n;
  }
  total.jobs.done = arrivals.filter((a) => a.by === 'person').length;
  return total;
}

// Runs one step. talk(text) is one turn with the agent and gives what it said.
export async function converse(step, world, talk, truth) {
  const met = new Set();
  let say = await step.opening(world);
  let lost = 0;
  let turns = 0;
  if (!say) return { name: step.name, finished: false, turns, why: 'there was nothing to say it about' };
  while (say) {
    const heard = await talk(say, step.name);
    turns += 1;
    if (step.over(world, truth)) return { name: step.name, finished: true, turns, lost };
    if (turns > step.turns) return { name: step.name, finished: false, turns, lost, why: 'it took too many turns' };
    say = await step.answer(world, heard, met);
    if (!say) {
      lost += 1;
      if (lost > 2) return { name: step.name, finished: false, turns, lost, why: 'the agent stopped before it was done' };
      say = PHRASES.lost;
    }
  }
  return { name: step.name, finished: false, turns, lost };
}

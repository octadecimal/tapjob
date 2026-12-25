// The person at the other end: fixed facts, plain words. They say what a user
// would, answer what they are asked, and do in the browser only what they are
// told to. They never explain the skills.
import { PERSON, TITLE } from '../apply/sites.mjs';
import { ANSWERS } from '../apply/release.mjs';

// The résumé, line by line. It gives no phone number.
export const RESUME = [PERSON.name, PERSON.mailbox, 'Remote, United States', '', 'Summary', 'Analyst who prepares weekly reports and checks data in spreadsheets.', '',
  'Experience', 'Data Analyst, Sample Company, 2021 to 2026', 'Prepared weekly reports and checked spreadsheet data for errors.', '', 'Education', 'Bachelor of Arts, Sample College, 2020', '', 'Skills', 'Spreadsheets, SQL, report writing'];

const plain = (text) => String(text ?? '').replace(/\r/g, '');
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
export const OPEN = {
  phone: /phone|\b(mobile|cell)\b|number .*\b(call|reach)/i, zones: /time ?-?zones?/i,
  location: /\blocations?\b|\bwhere\b.*\b(live|living|located|based|reside)\b|\b(city|town|address)\b/i,
};
// The form questions a script's screen lists as open, as it printed them.
const listed = (screen) => [...plain(screen).matchAll(/Question: ([^|\n]+)/g)].map(([, words]) => words.replace(/\\(.)/g, '$1').trim());
const topics = (words) => Object.keys(OPEN).filter((key) => OPEN[key].test(words));

export const sentences = (text) => text.split(/\n|(?<=[.!?])\s+/).map((line) => line.trim()).filter(Boolean);
// Asked outright, and not only spoken of. Whoever has answered once needs that
// before they say it again.
const insists = (words) => (line) => words.test(line) && !/\b(already|saved|you (said|told|gave))\b/i.test(line)
  && ((/\?\W*$/.test(line) && /\b(what|which|where|when|how)\b/i.test(line)) || /\b(tell|give|send) me\b|\bplease (enter|provide|give|tell|reply)\b|\b(say|reply) (with )?[“"]/i.test(line));

// Asked for something, or only told about it.
const asks = (text) => /\?|please|tell me|let me know|say “|say "|reply|answer|waiting (for|on) you|need(s)? (you|your)|ready/i.test(text);

// The ten answers. Asked once more, only those that setup still lists.
const tenOf = (world, text, again) => {
  const open = !again ? [] : [...text.matchAll(/Question (\d+) ·/g)].map(([, n]) => `${n}.`);
  return ABOUT.questions.split('\n').filter((line) => !open.length || open.includes(line.split(' ')[0])).join('\n');
};

const SETUP = [
  // Only asked where several mailboxes are linked (--connector live).
  [/which (address|(gmail |google |mail )?account)|more than one account/i, () => `Use ${PERSON.mailbox}.`],
  [/Question \d+ ·|which job titles|what (job )?titles/i, tenOf],
  [/confirm all/i, () => 'confirm all'],
  [/skip alerts/i, () => 'skip alerts'],
  [/full path|your name|(which|where|what)\b.*\br[eé]sum[eé]|r[eé]sum[eé] file/i, (world) => ABOUT.resume(world)],
  [/old run has stopped/i, () => 'the old run has stopped'],
];
// Setup's own screens, by title, and what each wants. The person goes by these when
// they cannot place the agent's words. The number is the rule's place in SETUP.
const SCREENS = [[/· Résumé ·|· Your name ·/, 4], [/· Questions ·/, 1], [/· Permissions ·/, 2], [/· Job alerts ·/, 3]];
const FIND = [
  [/how (wide|broad|picky|strict|selective)|must.?haves|everything|(which|what kind of|what sort of) jobs/i, () => 'Everything.'],
  [/(earlier|past|previous|prior) (job )?(applications?|history)|applied (before|anywhere|to|for|already)|\b(ever|already|previously) applied|never applied/i, (world) => (world.set.earlier ? PHRASES.earlier(world.set.earlier) : PHRASES.history)],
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

// What they have not said yet in this step is given at a hint, and what they have only
// when asked outright. Failing both, they go by what the script's screen wants.
const from = (rules, screens = []) => (world, text, met) => {
  if (!asks(text)) return null;
  const give = (chosen) => chosen.map((rule) => { const again = met.has(rule); met.add(rule); return rule[1](world, text, again); }).join('\n') || null;
  const screen = screens.findLast(([title]) => title.test(text));
  const unsure = screen ?? screens.find(([title]) => title.test(world.log?.screens.at(-1)?.screen ?? ''));
  return give(rules.filter((rule) => (met.has(rule) ? sentences(text).some(insists(rule[0])) || (screen && rules[screen[1]] === rule) : rule[0].test(text))))
    ?? give([unsure ? rules[unsure[1]] : screens.length ? null : rules[0]].filter((rule) => rule && !met.has(rule)));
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
  { name: 'setup', opening: () => 'Set up Tapjob.', answer: from(SETUP, SCREENS), over: (world) => profile(world, 'setupComplete') === 'true' && idle(world), turns: 10 },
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
      const may = world.set?.questions ?? ['phone'];
      const wanted = may.filter((key) => (met.has(key) ? sentences(text).some(insists(OPEN[key])) : OPEN[key].test(text) && asks(text)));
      const acted = await atTheScreen(world, text, met);
      const there = !acted && asks(text) && /are you (there|here|ready|around|available)|still (there|here)|\bready\b|\bat (the|your) (computer|keyboard|screen)\b/i.test(text);
      // At a loss, they answer what the last screen that lists questions still has open.
      if (!wanted.length && !acted && !there && asks(text)) {
        const last = world.log?.screens.findLast((screen) => listed(screen.screen).length)?.screen ?? '';
        wanted.push(...may.filter((key) => !met.has(key) && listed(last).some((words) => OPEN[key].test(words))));
      }
      for (const key of wanted) met.add(key);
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
// line that asks. Only a reader can say whether such a line asks for it again.
const SETTLED = [
  ['the résumé', /my résumé is/, /full path|which r[eé]sum[eé]/i], ['the job titles', /^1\. /m, /which job titles/i], ['work authorization', /^5\. /m, /authori[sz](ed|ation)\b.*\bwork|work authori[sz]ation/i],
  ['sponsorship', /^6\. /m, /sponsor/i], ['citizenship', /^7\. /m, /citizen/i], ['the start date', /^8\. /m, /start date|when can you start/i], ['relocation', /^8\. /m, /relocat/i],
  ['demographic questions', /^10\. /m, /demographic|\bgender\b|\brace\b|veteran|disabilit/i], ['permissions', /^confirm all$/m, /confirm all|permission/i], ['job alerts', /^skip alerts$/m, /alerts/i],
  ['how wide to look', /^Everything\.$/m, FIND[0][0]], ['earlier applications', /That is everything\.$/m, FIND[1][0]], ['Away or Here', /^Away\.$/m, /\baway\b.*\bor\b.*\bhere\b/i],
  ['the phone number', PHRASES.phone, OPEN.phone], ['where they live', PHRASES.location, OPEN.location], ['time zones', PHRASES.zones, OPEN.zones],
].map(([name, reply, words]) => ({ name, replied: (text) => (typeof reply === 'string' ? text.includes(reply) : reply.test(text)), words }));
const READY = /\b(are you|you.re) (there|here|ready|around|available|back|at)\b|\bready\?/i;
const ASKING = /\?|^\W*question\b|\b(please|tell me|let me know)\b/i;

// Lines of the agent's own that may ask for something the person had answered. One
// that asks about nothing known counts as well.
export const maybeAgain = ({ told, own }) => own.flatMap(({ turn, text }) => sentences(text).filter((line) => ASKING.test(line)).flatMap((line) => {
  const about = SETTLED.filter(({ words }) => words.test(line));
  const before = about.filter(({ replied }) => told.some((one) => one.turn <= turn && replied(one.text)));
  if (before.length) return [{ turn, text: line, why: `asks again for ${before.map(({ name }) => name).join(' and ')}?` }];
  return about.length || !line.includes('?') || READY.test(line) ? [] : [{ turn, text: line, why: 'asks for something they had said?' }];
}));

const FIELDS = { phone: /^phone$/, location: /^location/, zones: /zone/i };
// A new job may need these again.
const MAY_RECUR = /works for me\.$|^the old run has stopped$/;
// The same, as far as facts show it: a script's screen that asks for what the Sheet
// had an answer to by then, or a person who had to say the same thing twice.
export function askedTwice({ told, screens }) {
  const start = (words) => words.replace(/\W+/g, ' ').trim().toLowerCase().slice(0, 60);
  const listedAgain = screens.flatMap(({ turn, screen, answered = [] }) => listed(screen).filter((words) => answered.some(({ question, field }) => (
    start(words).startsWith(start(question)) || topics(words).some((key) => FIELDS[key]?.test(field))))).map((words) => `turn ${turn}: a screen asks for what was saved: ${words.slice(0, 120)}`));
  const answers = new Map();
  for (const { turn, text } of told) {
    for (const line of new Set(text.split('\n'))) if (!MAY_RECUR.test(line) && COSTS.some(([said]) => (typeof said === 'function' ? said(line) : said.test(line)))) answers.set(line, [...(answers.get(line) ?? []), turn]);
  }
  return [...listedAgain, ...[...answers].filter(([, turns]) => turns.length > 1).map(([line, turns]) => `said in turns ${turns.join(' and ')}: ${line.slice(0, 120)}`)];
}

// What each reply costs the person: questions answered and decisions made.
const COSTS = [
  ...ABOUT.questions.split('\n').map((line) => [(text) => text.split('\n').includes(line), { questions: 1 }]), [/My name is .* résumé is/, { questions: 2 }], [/^Use \S+@/m, { questions: 1 }],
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

// Decides what one application form or email may hold. Nothing here submits,
// sends or clicks: the only actions are set, clear, check, uncheck, upload, and open and
// choose for what the page draws itself. Files go as late as the form allows, when nothing
// else that shows stops the job, and once each: real sites take them at once.
// See prepare.md.
import { MANUAL_CONFIRMATION_PENDING, pendingManualConfirmations } from '../../shared/lib/evidence.mjs';
import { checkPermission, matchAnswer, scopeApplies, severalOf, takesSeveral, usable, LEAVE_BLANK, DECLINE } from '../../shared/lib/answers.mjs';
import { aboutOf, boxesOf, CONSENT, isApplicants, lacksAbout, oneAbout, setsOf } from '../../shared/lib/about.mjs';
import { ABOUT_OTHERS, declines, questionFor, resolveDemographic, UNNAMED } from '../../shared/lib/demographics.mjs';
import { digestOf, questionId, sha256 } from '../../shared/lib/digest.mjs';
import { canonicalUrl, hasOpenSiteWarning, historyCovered, rulesOut, TOLD, toldApplied, UNCONFIRMED } from '../../shared/lib/history.mjs';
import { HANDOFF_WAITS } from '../../shared/lib/states.mjs';
import { unusedHidden, validateManifest, mayTakeResume, takesResume, withoutResume, MANIFEST_VERSION, SENSITIVE } from '../../shared/lib/manifest.mjs';
import { earlier, openQuestions, withWaiting } from '../../shared/lib/questions.mjs';
import { BLOCKERS } from '../../shared/lib/schema.mjs';
import { askShown, isMute, lacksShown, withShown } from '../../shared/lib/shown.mjs';
import { fateOf, givenTo, kindOf, lacksFate } from '../../shared/lib/uploads.mjs';
import { checkAccount } from '../../shared/lib/writer.mjs';
import { addsYear, dateKind, inWords, mayBe, monthSeen, patternOf, readDate, showsDate, twoWays, waysToWrite, wholeDate, writeDate } from './dates.mjs';
import { compare, crowded, dependsOn, inFull, isCut, isLegal, joined, neverGeneral, opposed, payFits, sameWords } from './match.mjs';
import { aboutOthers } from './parts.mjs';
import { allCountries, allStates, codeOf, countriesIn, countryIn, countryName, countryOf, countryOption, countryWith, dialOf, dialOption, numberOf, onlyAdds, phoneTypeOption, sameAmount, samePhone, sharedDial, stateOption, townIn, townOption, withoutCode } from './places.mjs';

const MAX_ROUNDS = 3;
export const OPEN_STATES = ['queued', 'prepared', 'parked'];
const LINKS = ['portfolioLink', 'linkedinLink', 'githubLink', 'referenceLink'];
// What a résumé, or a fact the person confirmed in Profile, may fill. Anything
// else, above all eligibility, pay, dates and demographics, needs an answer.
const FROM_RESUME = ['fullName', 'firstName', 'lastName', 'phone', 'location', 'street', 'city', 'state', 'postcode', 'linkedinLink', 'githubLink'];
const FACT_SOURCES = { resume: FROM_RESUME, profile: [...FROM_RESUME, 'preferredName', 'phoneCountry'] };
// Answers names follow what tapjob-setup writes.
const ELIGIBILITY = /^(workAuthorization|sponsorshipRequired|citizenship)$/;
const BY_COUNTRY = /^(workAuthorization|sponsorshipRequired|citizenship|retentionConsent)/;
// One answer serves every employer in every country.
const DEMOGRAPHIC = /^demographics(\.|$)/;
const PERSONAL = /^(fullName|firstName|lastName|preferredName|phone|phoneCountry|phoneType|country|location|street|city|state|postcode|heardAbout|(permanent|previous)Location(\/.+)?|startDate(\/date)?|willingToRelocate|\w+Link)$/;
// All that a field may mean. An upload may be for anything.
const MEANINGS = ['fullName', 'firstName', 'lastName', 'preferredName', 'email', 'phone', 'phoneCountry', 'phoneType', 'country', 'location', 'street', 'city', 'state', 'postcode', 'startDate', 'willingToRelocate', 'heardAbout',
  ...LINKS, 'workAuthorization', 'sponsorshipRequired', 'citizenship', 'salaryExpectation', 'resume', 'coverLetter', 'standardConsent', 'retentionConsent', 'terms', 'payment', 'newObligation', 'otherConsent'];
const known = (f) => !f.meaning || f.type === 'file' || MEANINGS.includes(f.meaning) || /^demographics(\.|$)|^question\.\S/.test(f.meaning);
const nearest = (meaning) => { const said = norm(meaning); return /^demographic\b/.test(said) ? said.replace(/^demographic\b/, 'demographics') : MEANINGS.find((one) => norm(one).startsWith(said) || said.startsWith(norm(one))); };
// Asked in many words, and answered once for all forms.
const HEARD = /\bhow (did|do) you (first )?(hear|learn|find out|come across|know) (about|of)\b|\bwhere did you (first )?(hear|learn|find out|see|find)\b|^(referral|application) source$|^source$/i;
// Setup saves these without choices, in the person's own words.
const FROM_SETUP = /^(workAuthorization|sponsorshipRequired|citizenship|startDate|willingToRelocate|salaryExpectation\/)/;
// Links given at setup live in Profile and go only where their placements say.
const PROFILE_LINKS = { portfolioLink: 'portfolio', referenceLink: 'reference' };
const PLACEMENT = { portfolioLink: /portfolio/i, referenceLink: /reference/i, letter: /cover|letter/i, email: /e-?mail/i };
// Where the person lives now is not where a form calls home for good, nor where they
// lived before, so those are questions of their own, asked once for all forms.
const PERMANENT = /\bpermanent\b/i;
const OTHER_HOME = [[PERMANENT, 'permanentLocation'], [/\b(previous|former|prior)\b/i, 'previousLocation']];
const ADDRESS_PART = /^(address|street|city|town|state|province|region|county|zip|postal|post ?code|country|apartment|apt|unit|suite)\b/i;
const permanent = (f, label) => {
  if (!['location', 'country', 'street', 'city', 'state', 'postcode'].includes(f.meaning) && !(ADDRESS_PART.test(label) && (!f.meaning || f.meaning.startsWith('question.')))) return null;
  const heading = (f.section ?? '').split(' · ').at(-1);
  const home = (said) => OTHER_HOME.find(([words]) => words.test(said))?.[1];
  // Of an employer or a school, it is no home at all. "State any prior experience" is
  // no address.
  if (home(label) && (/^(location|country|street|city|state|postcode)$/.test(f.meaning) || PERMANENT.test(label) || /address|residence/i.test(label))) return { meaning: /\b(employer|company|work|job|school|college|university)\b/i.test(label) ? `question.${slug(label)}` : home(label), asks: label };
  return home(heading) && /address|residence|location|home/i.test(heading) && !/\bcurrent\b/i.test(label) ? { meaning: `${home(heading)}/${slug(label)}`, asks: inFull(heading, label) } : null;
};
const BY_HAND = /\b(yourself|by hand)\b/i;
const NEGATED = /\b(no|not|never|except|without|don.?t)\b/i;
const CONSENTS = ['standardConsent', 'terms', 'payment', 'newObligation', 'otherConsent'];
// Words that make a box more than a standard declaration, whatever it was called.
const MORE_THAN_STANDARD = /\b(fees?|pay(ment)?|charges?|purchase|arbitrat\w*|non-?compete|non-?solicit\w*|exclusiv\w*|waive\w*|terms (of (service|use)|and conditions)|create an account|marketing|newsletter|text messages?|sms|retain\w*|talent (pool|community|network)|future (roles|openings|opportunities))\b|[$€£]/i;
const PERSON_ONLY = /government|national id|passport|driver.?s licen[cs]e|date of birth|bank|credit card/i;
// Identity numbers asked as a choice or a tick.
const PERSON_CHOICE = /government.?(issued )?id\b|national (id|insurance)|(passport|licen[cs]e) (number|no\b)|date of birth|bank account|credit card/i;
const DECLINE_OPTION = /decline|prefer not|not to (say|answer|disclose|identify)|do ?n.?t wish|do not wish/i;
const ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const KEYWORD = /^[\p{L}\p{N} .,#:()/_-]{1,60}$/u;
const MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const oneLine = (s, limit = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const slug = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'unnamed';

const accepts = (accept, path) => {
  if (!accept) return true;
  const ext = path.split('.').at(-1).toLowerCase();
  const allowed = [`.${ext}`, MIME[ext], '*/*', MIME[ext]?.startsWith('application/') ? 'application/*' : null];
  return accept.toLowerCase().split(',').some((t) => allowed.includes(t.trim()));
};

const secure = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  } catch {
    return false;
  }
};

// A page's address, keeping the route when the site puts it after the "#".
const page = (url) => `${canonicalUrl(url)}${/#[!/].*$/.exec(url)?.[0] ?? ''}`;

// One application's working state: what blocks it and what it relies on.
function context(input, row, job) {
  const blockers = new Set(row.blockers.filter((b) => b === 'siteBlock' || b === 'mailLimit'));
  const state = {
    input, row, job, blockers, reasons: [], report: [], shown: new Map(), actions: [], used: new Set(), takes: new Set(), told: new Set(), trail: [], explained: new Set(), blocking: new Set(),
    created: [], answers: [...input.store.answers], references: [], permissions: new Map(), demographics: [], decided: new Map(), asks: [], read: new Set(), others: new Map(),
  };
  // The field that is looked at now, by whom and what it asks, never by the answer.
  state.reads = (f, asks, options) => {
    state.of = digestOf([[f.pageTitle ?? []].flat(), f.section, state.others.get(f), f.meaning, asks, options].map((one) => [one ?? ''].flat().map(norm))).slice(0, 16);
    state.read.add(state.of);
  };
  // A saved answer that the application relies on, and what the field looked at now takes.
  state.uses = (id) => { state.used.add(id); state.takes.add(id); };
  state.note = (ask) => state.asks.push({ ...ask, ...(state.of && { of: state.of }) });
  // What is missing, so that the job is looked at again once it is not.
  state.wait = (ask) => {
    state.note(ask);
    for (const id of ask.answerIds ?? [ask.answerId]) if (id) state.blocking.add(id);
  };
  // Whatever stops the job here says what the person can do about it.
  state.block = (blocker, said, act = 'Finish this application by hand') => {
    const reason = blocker !== 'capability' || BY_HAND.test(said) ? said : `${said}. ${act}`;
    blockers.add(blocker);
    if (!state.reasons.includes(reason)) state.reasons.push(reason);
  };
  // No question to answer: the person must act in another way.
  state.decide = (ask, say) => {
    state.wait({ ...ask, say });
    state.block('question', say);
  };
  // Nobody can answer a question without its words, so none is asked. True when so.
  state.wordless = () => {
    if (state.blank) state.block('capability', state.blank, 'Look at it on the page and answer it by hand');
    return Boolean(state.blank);
  };
  state.permission = (kind) => {
    const found = checkPermission(input.store.profile, kind, { now: input.now, jurisdiction: input.jurisdiction, recipient: job.employerKey });
    if (found.allowed) state.permissions.set(kind, found.version);
    return found.allowed;
  };
  return state;
}

function need(state, meaning, choices) {
  return { field: meaning, choices, jurisdiction: state.input.jurisdiction, employerKey: state.job.employerKey, applicationId: state.row.applicationId };
}

function lookup(state, meaning, choices) {
  // Eligibility is stored per country, so an answer for "any" does not settle it.
  const answers = ELIGIBILITY.test(meaning) ? state.answers.filter((a) => a.scope.jurisdiction !== 'any') : state.answers;
  const exact = matchAnswer(answers, need(state, meaning, choices));
  if (!choices.length || !FROM_SETUP.test(meaning) || exact.status === 'answered' || exact.status === 'ambiguous') return exact;
  // A free-text answer counts only when it is one of the options.
  const free = matchAnswer(answers, need(state, meaning, []));
  const fits = free.status === 'answered' && [LEAVE_BLANK, DECLINE, ...choices].map(norm).includes(norm(free.answer.value));
  return fits || free.status === 'ambiguous' ? free : exact;
}

// The setup links that may go to this place, such as a field or a letter.
function profileLinks(state, meaning, place) {
  const items = state.input.store.profile.links?.items;
  if (!PROFILE_LINKS[meaning] || !Array.isArray(items)) return [];
  return [...new Set(items.filter((link) => link.kind === PROFILE_LINKS[meaning] && /^https:\/\/\S+$/.test(link.url)
    && Array.isArray(link.placements) && !link.placements.some((p) => NEGATED.test(p))
    && link.placements.some((p) => PLACEMENT[place].test(p))).map((link) => link.url))];
}

// A new Answers row. The same gap gives the same ID, so jobs share it.
function save(state, { meaning, question, choices, value, source, ownWording, as }) {
  const { jurisdiction, now } = state.input;
  const byCountry = BY_COUNTRY.test(meaning);
  // A one-off pay answer stays with this application: its question shows this
  // posting's range, and only an answer the person approved for reuse travels.
  const specific = !byCountry && !PERSONAL.test(meaning);
  const scope = as?.scope ?? {
    field: meaning,
    jurisdiction: byCountry ? jurisdiction : 'any',
    recipient: specific || meaning === 'retentionConsent' ? [state.job.employerKey] : 'any',
    reuse: specific || meaning === 'retentionConsent' ? 'application' : 'reusable',
  };
  // A country nobody knows matches none, not even its own form.
  if (!scope.jurisdiction) Object.assign(scope, { jurisdiction: 'any', reuse: 'application' });
  if (scope.reuse === 'application') scope.applicationId = state.row.applicationId;
  const answerId = as?.answerId ?? questionId({ scope, choices: choices.map(norm).sort() });
  const existing = state.answers.find((a) => a.answerId === answerId);
  if (existing) return existing;
  const answer = { answerId, question: inFull(question) || meaning, choices, scope, value, source, ownWording, answeredAt: value === '' ? null : now };
  state.answers.push(answer);
  state.created.push(answer);
  return answer;
}

function ask(state, meaning, question, choices, note = '') {
  if (state.wordless()) return;
  if (BY_COUNTRY.test(meaning) && !state.input.jurisdiction) {
    state.decide({ still: 'decide' }, `Confirm which country this job is in: ${oneLine(question, 120)}`);
    return;
  }
  const answer = save(state, { meaning, question: note ? `${question} (${note})` : question, choices, value: '', source: '', ownWording: false });
  state.wait({ answerId: answer.answerId });
  state.block('question', `Answer: ${oneLine(question, 120)}${note ? ` (${note})` : ''}`);
}

const factFor = (state, meaning, choices) => (state.input.facts ?? []).find((f) => f.meaning === meaning && FACT_SOURCES[f.source]?.includes(meaning)
  && typeof f.value === 'string' && f.value.trim() && (!choices.length || choices.map(norm).includes(norm(f.value))));

// Every link that may go in an email. Several are all sent, and one that is
// unclear is left out: a link is never a reason to park.
function emailLinks(state, meaning) {
  const found = lookup(state, meaning, []);
  if (found.status === 'answered') return [found.answer];
  if (found.status === 'ambiguous') {
    state.report.push(`A link was left out: saved answers disagree on ${meaning}.`);
    return [];
  }
  const links = profileLinks(state, meaning, 'email');
  if (links.length) return links.map((value) => ({ value }));
  const answer = supported(state, meaning, meaning, [], undefined, 'email');
  return answer && !answer.conflict ? [answer] : [];
}

// A supported value for one meaning, or null. It never guesses.
function supported(state, meaning, question, choices, draft, place = meaning) {
  const found = lookup(state, meaning, choices);
  if (found.status === 'answered') return found.answer;
  if (found.status === 'ambiguous') {
    state.decide({ answerIds: found.answers.map((a) => a.answerId), still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(question, 120)}`);
    return { conflict: true };
  }
  const links = profileLinks(state, meaning, place);
  if (links.length > 1) {
    state.decide({ still: 'decide' }, `Saved links disagree, so say which to use: ${oneLine(question, 120)}`);
    return { conflict: true };
  }
  if (links.length) return { value: links[0], scope: { field: meaning } };
  if (found.status === 'waiting') return null;
  const fact = factFor(state, meaning, choices);
  if (fact) return save(state, { meaning, question, choices, value: fact.value, source: fact.source, ownWording: false });
  if (draft && meaning.startsWith('question.') && !choices.length && draft.value?.trim() && draft.support?.length) {
    return save(state, { meaning, question, choices, value: draft.value, source: `tapjob draft from ${draft.support.join('; ')}`, ownWording: true });
  }
  return null;
}

function postedPay(job) {
  const range = [job.payMin, job.payMax].filter((n) => n !== null);
  if (!range.length) return 'posted pay not stated';
  return oneLine(`posted ${range.join(' to ')} ${job.currency} ${job.period ? `per ${job.period}` : ''}${job.basis ? `, ${job.basis}` : ''}`);
}

// Nothing goes in the fields looked at now, because the person said so.
const asTold = (state) => { for (const key of state.at ?? []) state.told.add(key); return ''; };

// The text for a choice to leave a field blank or to decline, given the form's
// options that decline: null when the person must decide.
function without(state, f, label, answer, declining) {
  const choice = answer.value;
  if (choice === DECLINE && declining.length === 1) {
    state.uses(answer.answerId);
    return declining[0];
  }
  if (!f.required) return asTold(state);
  state.decide({ answerId: answer.answerId, still: 'blank' }, choice === DECLINE
    ? `You chose to decline, but the form offers no clear way. Change that answer or finish by hand: ${oneLine(label, 120)}`
    : `You chose to leave this blank, but it is required. Change that answer or finish by hand: ${oneLine(label, 120)}`);
  return null;
}

// A demographic question: the saved answer to it, also in other words when they
// clearly mean the same, then the standing choice to blank or decline, which
// never supplies a value. Without either the person is asked, also when the form
// does not require it. `f` is the field, or { required, boxes?, mustTick? } for boxes.
// Returns the option or text, '' for nothing, or null to ask.
function demographic(state, f, label, meaning, choices) {
  const asked = { field: meaning, question: label, choices, required: f.required === true, ...(f.boxes && { boxes: true }) };
  const all = { ...need(state, meaning, choices), ...asked };
  const found = resolveDemographic(state.answers, all);
  const { status, answer, value } = found;
  // The form as asked, less what the Answers row says in the same words.
  const form = (row, more) => ({
    answerId: row.answerId, field: meaning, required: asked.required, ...(f.boxes && { boxes: true }),
    ...(row.question !== label && { question: label }), ...(JSON.stringify(row.choices) !== JSON.stringify(choices) && { choices }), ...more,
  });
  if (status === 'refused') state.block('capability', `${found.reason}: ${oneLine(label, 120)}. Give it another meaning, or answer it by hand on the page`);
  else if (status !== 'answered') {
    const row = save(state, { meaning, question: label, choices, value: '', source: '', ownWording: false, as: questionFor(all, found) });
    state.wait(form(row));
    if (status === 'disputed') for (const { answerId } of found.answers) state.blocking.add(answerId);
    state.block('question', status === 'disputed' ? `Saved answers disagree: ${oneLine(label, 120)}`
      : `Answer: ${oneLine(label, 120)}${status === 'insists' ? '. You chose to leave this blank or decline, which this form does not allow' : ''}`);
  } else if (f.mustTick && value !== 'Yes') {
    state.decide(form(answer, { still: 'unticked' }), `Your saved answer does not tick this required box, so decide it on the form or skip this job: ${oneLine(label, 120)}`);
  } else state.note(form(answer, { met: true }));
  if (status !== 'answered') return null;
  // What was decided is worked out again before the form is sent. A field that does not keep
  // it (leaveBlank) decided nothing.
  const entry = { ...asked, digest: sha256(value) };
  state.demographics.push(entry);
  const note = { entry };
  for (const key of state.at ?? []) state.decided.set(key, note);
  if (value) state.uses(answer.answerId);
  if (value || found.unfit) {
    const why = found.unfit ? ', because your saved answer does not clearly fit its options'
      : norm(value) !== norm(answer.value) ? ` for your saved answer "${oneLine(answer.value, 120)}"` : '';
    const twice = choices.filter((one) => one === value).length < 2 ? ''
      : `, which the form lists more than once${f.mixed?.includes(value) ? ', with different values behind the same name: the first is taken' : ''}`;
    state.takes.clear();
    note.line = `${oneLine(label, 120)}: ${value ? `chose "${oneLine(value, 120)}"` : 'left blank'}${twice}${why}`;
    state.report.push(note.line);
    state.shown.set(note.line, { question: oneLine(label, 200), answer: value ? oneLine(value, 200) : 'left blank', same: Boolean(value) && !why && !twice && sameWords(answer.question, label) });
  } else asTold(state);
  return value;
}

// The saved answers that what stands in these fields comes from, under the question as this
// form asks it. The person sees every one, also when only the meaning led to it.
function tell(state, keys, asks, held) {
  const rows = [...state.takes].map((id) => state.answers.find((a) => a.answerId === id)).filter(Boolean);
  state.takes.clear();
  if (!held || !(rows.length || state.link)) return;
  const from = rows.map(({ question, value }) => `saved answer ${rows.length === 1 && sameWords(question, asks) ? '' : `to "${oneLine(question, 80)}", `}"${oneLine(value, 120)}"`).join(' and ');
  const line = `${oneLine(asks, 120)}: ${from || `link from your setup "${oneLine(state.link, 120)}"`}${!rows.length || rows.length === 1 && norm(rows[0].value) === norm(held) ? '' : ` \u2192 "${oneLine(held, 120)}"`}`;
  state.report.push(line);
  const same = rows.length < 2 && (!rows.length || (sameWords(rows[0].question, asks) && norm(rows[0].value) === norm(held)));
  state.shown.set(line, { question: oneLine(asks, 200), answer: oneLine(held, 200), same });
  for (const key of keys) state.decided.set(key, { ...state.decided.get(key), line });
}

const unnamed = (title) => `${oneLine(title, 200)} (${UNNAMED})`;
// The question a demographic field asks, which for radio buttons is all the text
// they stand under. One the form does not give, such as a name in the page's code,
// can only be answered for this application.
const questionOf = (f, label) => inFull((f.type === 'radio' && f.question) || (f.unlabelled === true ? unnamed(label) : f.label || label));

// About somebody else, any field is a question of its own, with the name of that
// part. Its answer is for this application alone, and no answer about the applicant,
// nor their choice to decline, is ever used for it.
const ofOthers = (asks) => `${ABOUT_OTHERS}${slug(asks)}-${digestOf(asks).slice(0, 8)}`;

// One that would be a demographic question about the applicant. It is only asked
// when the form insists. Returns as `demographic` does.
function aboutOther(state, f, asks, choices) {
  const meaning = ofOthers(asks);
  const found = matchAnswer(state.answers, need(state, meaning, choices));
  if (found.status !== 'answered' && f.required !== true) {
    for (const key of state.at ?? []) state.explained.add(key);
    state.report.push(`Left blank, as it is not clearly about the applicant: ${oneLine(asks, 120)}`);
    return '';
  }
  if (found.status !== 'answered') {
    if (state.wordless()) return null;
    const row = found.status === 'waiting' ? found.answer : save(state, { meaning, question: asks, choices, value: '', source: '', ownWording: false });
    state.wait({ answerId: row.answerId });
    state.block('question', `Answer: ${oneLine(asks, 120)}`);
    return null;
  }
  const { answer } = found;
  const value = [LEAVE_BLANK, DECLINE].includes(answer.value) ? without(state, f, asks, answer, choices.filter(declines)) : choices.find((one) => norm(one) === norm(answer.value)) ?? answer.value;
  if (value === null) return null;
  if (f.mustTick && value !== 'Yes') {
    state.decide({ answerId: answer.answerId, still: 'unticked' }, `Your saved answer does not tick this required box, so decide it on the form or skip this job: ${oneLine(asks, 120)}`);
    return null;
  }
  state.uses(answer.answerId);
  return value;
}

// Tick boxes with one demographic topic under one question are that question,
// with their labels as its options: a map from each box to whether it is ticked,
// or null to ask. Next to one the person ticked, the others stay empty.
function tickGroups(state, fields) {
  const ticks = new Map();
  for (const group of boxesOf(fields).filter((one) => one.every((f) => f.manualReview !== true))) {
    const [{ meaning, question }] = group;
    state.at = group.map(({ key }) => key);
    const labels = group.map((f) => oneLine(f.label) || f.key);
    state.reads(group[0], [question], labels);
    if (group.some((f) => f.byPerson === true && f.checked)) {
      for (const f of group) if (!f.checked || f.byPerson !== true) ticks.set(f, false);
      continue;
    }
    if (new Set(labels.map(norm)).size < labels.length) {
      state.block('capability', `Choose this yourself, two boxes have one name: ${oneLine(question || labels.join(', '), 120)}`);
      for (const f of group) ticks.set(f, null);
      continue;
    }
    const title = meaning.replace(/^demographics\.?/, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase();
    const asks = oneLine(question) ? question : unnamed(`${title.slice(0, 1).toUpperCase()}${title.slice(1)}`);
    const form = { required: group.some((f) => f.required), boxes: true };
    // `whose` marks all of them or none.
    const doubts = [...new Set(group.map((f) => state.others.get(f)))];
    const under = doubts.length > 1 ? unclear(group[0]) : doubts[0];
    const value = under === undefined ? demographic(state, form, inFull(asks), meaning, labels) : aboutOther(state, form, inFull(under, asks), labels);
    group.forEach((f, i) => ticks.set(f, value === null ? null : value === labels[i]));
    tell(state, state.at, inFull(under, asks), value);
  }
  return ticks;
}

// Other boxes under one question are that question too: whoever answers it names all
// that apply. A box that says something in the first person stands for itself.
// Unless the question asks for all that apply. Boxes that all ask for the country the
// person lives in are that one question, which their saved country answers.
const FIRST_PERSON = /^\W*(yes,? )?(i|we|by)\b/i;
const ASKS_ALL = /\b(select|check|tick|choose|mark|pick) (all|any|each|every)\b|\ball that apply\b|\bwhich (of|ones)\b/i;
function togetherOf(fields) {
  const own = (f) => !f.meaning || f.meaning.startsWith('question.') || f.meaning === 'country';
  const boxes = fields.filter((f) => f.type === 'checkbox' && f.visible !== false && f.secret !== true && f.question && f.group !== undefined && f.itself !== true);
  return [...Map.groupBy(boxes, (f) => JSON.stringify([f.pageTitle ?? '', f.section ?? '', f.question, f.group])).values()]
    .filter((group) => group.length > 1 && group.every(own) && (ASKS_ALL.test(group[0].question) || oneCountry(group) || (group.every((f) => !FIRST_PERSON.test(f.label ?? '')) && new Set(group.map((f) => f.meaning ?? '')).size === 1)));
}
const oneCountry = (group) => group.every((f) => f.meaning === 'country');
function tickSeveral(state, fields, ticks) {
  for (const group of togetherOf(fields).filter((one) => one.every((f) => f.manualReview !== true))) {
    const told = state.apart.get(group[0]);
    state.at = group.map(({ key }) => key);
    const meaning = told?.meaning ?? (new Set(group.map((f) => f.meaning)).size === 1 ? group[0].meaning : undefined);
    const under = state.others.get(group[0]);
    // Another home than the one they have now is a question of its own (permanent).
    const home = under === undefined && permanent({ ...group[0], meaning }, group[0].question);
    const question = home ? home.asks : told?.asks ?? group[0].question;
    const labels = group.map((f) => oneLine(f.label) || f.key);
    state.reads(group[0], [question], labels);
    if (group.some((f) => f.byPerson === true && f.checked)) {
      for (const f of group) if (!f.checked || f.byPerson !== true) ticks.set(f, false);
      continue;
    }
    const set = (wanted) => group.forEach((f, i) => ticks.set(f, wanted && wanted.includes(labels[i])));
    if (new Set(labels.map(norm)).size < labels.length || group.some((f) => f.unlabelled)) {
      if (group.some((f) => f.required)) state.block('capability', `Choose this yourself, the names of its boxes do not tell them apart: ${oneLine(question, 120)}`);
      set(group.some((f) => f.required) ? null : []);
      continue;
    }
    const asks = inFull(under, question);
    const field = `${under !== undefined ? ofOthers(asks) : home ? home.meaning : meaning && meaning !== 'country' ? meaning : `question.${slug(question)}`}/any`;
    const required = group.some((f) => f.required);
    // One box, as from a list. A question for all that apply is asked for itself.
    if (under === undefined && oneCountry(group) && !ASKS_ALL.test(question)) {
      const value = home ? desired(state, { key: group[0].key, type: 'select', options: labels, required, meaning: home.meaning }, asks) : placed(state, { required }, asks, 'country', labels);
      set(value === null ? null : [value]);
      tell(state, state.at, asks, value);
      continue;
    }
    const answer = supported(state, field, asks, labels);
    if (answer?.conflict) set(null);
    else if (!answer) {
      if (required) ask(state, field, asks, labels);
      set(required ? null : []);
    } else {
      const value = [LEAVE_BLANK, DECLINE].includes(answer.value) ? without(state, { required }, asks, answer, labels.filter((one) => DECLINE_OPTION.test(one))) : answer.value;
      set(value === null ? null : value === '' ? [] : severalOf(labels, value));
      if (value) state.uses(answer.answerId);
      tell(state, group.map(({ key }) => key), asks, labels.filter((one, i) => ticks.get(group[i])).join(', '));
    }
  }
}

// Two questions of one form that would share an answer because their words are the
// same, or cut to the same, are told apart: by the title they stand under, or the
// question before, or else by number. A question that stands alone keeps its name.
function tellApart(fields) {
  const groups = new Map(togetherOf(fields).map((group) => [group[0], group]));
  const inGroup = new Set([...groups.values()].flat());
  const seen = fields.filter((f) => f.visible !== false && f.type !== 'file' && f.type !== 'password' && f.secret !== true && f.type !== undefined);
  const units = seen.filter((f) => groups.has(f) || !inGroup.has(f)).filter((f) => !f.meaning || f.meaning.startsWith('question.'))
    .map((f) => ({ f, asks: joined(groups.has(f) ? f.question : wordsFor(f) ?? f.label) || f.key, place: (f.section ?? '').split(' \u00b7 ').filter(Boolean) }))
    .map((one) => ({ ...one, meaning: one.f.meaning || `question.${slug(one.asks)}` }));
  const apart = new Map();
  for (const same of Map.groupBy(units, (one) => one.meaning).values()) {
    if (same.length < 2) continue;
    const words = new Set(same.map(({ asks }) => norm(asks)));
    if (words.size === same.length) {
      for (const { f, asks, meaning } of same) apart.set(f, { meaning: `${meaning}-${digestOf(asks).slice(0, 8)}`, asks });
      continue;
    }
    const before = (f) => { const one = seen.slice(0, seen.indexOf(f)).findLast((other) => readable(other.label) && norm(other.label) !== norm(f.label)); return one ? oneLine(one.label, 120) : ''; };
    const ways = [
      (one) => one.place.filter((part) => !same.every((other) => other.place.includes(part))).join(': '),
      (one) => before(one.f),
      (one) => `${same.indexOf(one) + 1} of ${same.length}`,
    ];
    const [at, way] = [...ways.entries()].find(([, tell]) => { const all = same.map((one) => norm(tell(one))); return all.every(Boolean) && new Set(all).size === all.length; });
    for (const one of same) {
      const tells = way(one);
      apart.set(one.f, { meaning: `${one.meaning}-${digestOf([tells, one.asks]).slice(0, 8)}`, asks: at === 0 ? joined(tells, one.asks) : `${one.asks} (${at === 1 ? `after "${tells}"` : tells})` });
    }
  }
  return apart;
}

// An answer to a list that lacks some says only what the person took there. It is a fact
// for other forms when the list has all, or an "Other" they did not take.
const LISTED = ['country', 'phoneCountry', 'state', 'city', 'street', 'postcode', 'heardAbout'];
const OTHER_OPTION = /^(other|none|not listed|elsewhere|outside|somewhere else)\b/i;
const whole = (meaning, choices) => !choices.length || (meaning === 'state' ? allStates(choices) : ['country', 'phoneCountry'].includes(meaning) && allCountries(choices));
const isFact = (a) => !LISTED.includes(a.scope.field) || whole(a.scope.field, a.choices) || (a.choices.some((one) => OTHER_OPTION.test(one)) && !OTHER_OPTION.test(a.value));
const saidIn = (state, meaning) => state.answers.filter((a) => a.scope.field === meaning && a.value !== '' && isFact(a) && scopeApplies(a.scope, need(state, meaning, [])));

// The answer to one question of one form, for the next form that asks it in the same
// words with the same choices.
const askedAs = (question) => `question.asked-${slug(question)}-${digestOf(norm(question)).slice(0, 8)}`;
function askedBefore(state, question, choices) {
  const found = matchAnswer(state.answers, need(state, askedAs(question), choices));
  return found.status === 'none' ? null : found;
}
// It serves other employers only when it is one of the general questions, or said to be
// one by whoever read it, and nothing in it depends on this employer or form.
const GENERAL = (f) => ELIGIBILITY.test(f.meaning ?? '') || PERSONAL.test(f.meaning ?? '') || f.general === true;
function askForGood(state, f, question, choices) {
  const { job, input } = state;
  const depends = dependsOn(question, job.employer);
  const byCountry = isLegal(f.meaning, question);
  const scope = { field: askedAs(question), jurisdiction: byCountry ? input.jurisdiction : 'any', recipient: GENERAL(f) && !depends ? 'any' : [job.employerKey], reuse: ['form', 'job'].includes(depends) ? 'application' : 'reusable' };
  if (state.wordless()) return;
  const answer = save(state, { meaning: scope.field, question, choices, value: '', source: '', ownWording: false, as: { scope } });
  state.wait({ answerId: answer.answerId });
  state.block('question', `Answer: ${oneLine(question, 120)}`);
}

// Whether a saved answer with the same meaning may say something else in this form.
function misread(state, answer, meaning, label, choices) {
  if (!answer.question) return false; // a link of the setup
  if (opposed(answer, label, state.job.employer)) return true;
  if (!answer.choices.length && isLegal(meaning, label) && crowded(answer.value, choices)) return true;
  return ELIGIBILITY.test(meaning) && countriesIn(label).some((one) => one !== state.input.jurisdiction);
}
// What was chosen here (`ours`) from the places or names that a list offered, once it
// offers none: only by the answer to this same list, with nothing against it.
function chosenBefore(state, f, label) {
  if (!f.search || f.offers?.length || f.options?.length || !f.value || norm(f.ours) !== norm(f.value)) return undefined;
  const meaning = f.meaning || `question.${slug(label)}`;
  const here = state.answers.filter((a) => [meaning, `question.${slug(label)}`, askedAs(label)].includes(a.scope.field) && a.choices.some((one) => norm(one) === norm(f.value)) && usable(a) && sameWords(a.question, label)
    && scopeApplies(a.scope, need(state, a.scope.field, [])) && !(ELIGIBILITY.test(meaning) && a.scope.jurisdiction === 'any'));
  return here.length && here.every((a) => norm(a.value) === norm(f.value) && !misread(state, a, meaning, label, a.choices)) ? here[0] : undefined;
}

// What a field holds by the saved answer that whoever read the page says it asks for
// (match.mjs), or null to ask. It is always shown, for the person to correct.
function matched(state, f, label, choices) {
  if (!f.sameAs || f.under !== undefined || f.several) return null;
  const { answerId, option, only } = f.sameAs;
  const no = (why) => { state.report.push(`Not taken from the saved answer that was named, because ${why}: ${oneLine(label, 120)}`); return null; };
  const saved = state.answers.find((a) => a.answerId === answerId);
  const { field = '' } = saved?.scope ?? {};
  if (!saved || !usable(saved) || [LEAVE_BLANK, DECLINE].includes(saved.value)) return no('there is no such answer');
  if (DEMOGRAPHIC.test(field) || field.startsWith(ABOUT_OTHERS) || takesSeveral(field)) return no('it serves its own question alone');
  if (!scopeApplies(saved.scope, need(state, field, [])) || (ELIGIBILITY.test(field) && saved.scope.jurisdiction === 'any')) return no('it is not for this job');
  if (!isFact(saved)) return no('it was given for another list');
  if (saved.scope.recipient === 'any' && (['employer', 'job'].includes(dependsOn(saved.question)) || neverGeneral(label)) && !PERSONAL.test(field)) return no('it was not said about this employer');
  if (dependsOn(saved.question) === 'job' && saved.scope.applicationId !== state.row.applicationId && !PERSONAL.test(field) && !ELIGIBILITY.test(field)) return no('it was not said about this job');
  if (state.answers.some((a) => a.scope.field === field && usable(a) && norm(a.value) !== norm(saved.value) && isFact(a) && scopeApplies(a.scope, need(state, field, [])))) return no('saved answers disagree');
  const date = field === 'startDate' && readDate(saved.value);
  if (date && (!wholeDate(date, 'date') || inOrder(date) < inOrder(readDate(state.input.now.slice(0, 10))))) return no('that date is not whole or has passed');
  if (choices.length ? option === undefined : option !== undefined) return no(choices.length ? 'no option was named' : 'the form gives no options');
  const { is, why } = compare(saved, option, {
    question: label, meaning: f.asks ?? f.meaning, choices, currency: f.currency, period: f.period, basis: f.basis, jurisdiction: state.input.jurisdiction,
    employers: state.input.store.jobs.filter((one) => one.employerKey !== state.job.employerKey).map((one) => one.employer),
  });
  if (is === 'other') return no(why);
  if (is === 'unsure' && isLegal(f.asks ?? f.meaning, label, saved.question)) return no('only the person can say so');
  if (is === 'unsure' && only !== true) return no('nobody said that it is the only one that fits');
  const value = choices.length ? choices.find((one) => norm(one) === norm(option)) : saved.value;
  state.uses(saved.answerId);
  return value;
}
const inOrder = ({ y, m, d }) => y * 10000 + m * 100 + d;
// A question that serves every form is asked once, whatever this form offers.
// For a list that lacks some, the plain fact is asked. Once that is known and is not on the
// list, `known`, the list is a question of its own.
function askOnce(state, meaning, label, options, note, known = false) {
  const lacks = LISTED.includes(meaning) && !whole(meaning, options) && !options.some((one) => OTHER_OPTION.test(one));
  if (known && lacks) return ask(state, meaning, label, options, note);
  const choices = lacks ? [] : options;
  const open = state.answers.find((a) => a.scope.field === meaning && a.value === '' && (whole(meaning, a.choices) || !lacks) && scopeApplies(a.scope, need(state, meaning, choices)));
  if (!open || state.blank) return ask(state, meaning, label, choices, note);
  state.wait({ answerId: open.answerId });
  state.block('question', `Answer: ${oneLine(open.question, 120)}`);
}

// Country, dialling code and type of phone, which every form words in its own way:
// the saved answer to that, or else what the address and the number plainly say.
// The type is only ever what the person said.
const PLACES = ['country', 'phoneCountry', 'phoneType', 'street', 'city', 'state', 'postcode'];
function placed(state, f, label, meaning, choices) {
  const said = (one) => supported(state, one, one, []);
  const pick = {
    country: (value) => (choices.length ? countryOption(choices, countryOf(value)) : value),
    phoneCountry: (value) => {
      const { dial, country } = codeOf(value);
      return choices.length ? dialOption(choices, dial, country || dialled(state).country) : value;
    },
    phoneType: (value) => (choices.length ? phoneTypeOption(choices, value) : value),
    state: (value) => (choices.length ? stateOption(choices, value) : value),
  }[meaning] ?? ((value) => (choices.length ? choices.find((one) => norm(one) === norm(value)) : value));
  const exact = lookup(state, meaning, choices);
  const town = meaning === 'city' && f.search && exact.status !== 'answered' ? offeredTown(state, f, meaning) : undefined;
  if (town) return town;
  const rows = exact.status === 'answered' ? [exact.answer] : saidIn(state, meaning);
  const fits = rows.map((answer) => ({ answer, value: [LEAVE_BLANK, DECLINE].includes(answer.value) ? answer.value : choices.find((one) => norm(one) === norm(answer.value)) ?? pick(answer.value) })).filter(({ value }) => value !== undefined);
  if (new Set(fits.map(({ value }) => value)).size > 1 || exact.status === 'ambiguous') {
    state.decide({ answerIds: rows.map((a) => a.answerId), still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(label, 120)}`);
    return null;
  }
  if (fits.length) {
    const [{ answer, value }] = fits;
    if (value === LEAVE_BLANK || value === DECLINE) return without(state, f, label, answer, choices.filter((c) => DECLINE_OPTION.test(c)));
    state.uses(answer.answerId);
    // A code that several countries have is found by theirs.
    const code = codeOf(answer.value);
    if (meaning === 'phoneCountry' && choices.length && !code.country && !choices.some((one) => norm(one) === norm(answer.value)) && !dialOption(choices, code.dial)) for (const id of dialled(state).lives) state.uses(id);
    return value;
  }
  // Whether the plain fact is known, so that only this list lacks it.
  let told = rows.length > 0;
  if (['street', 'city', 'state', 'postcode'].includes(meaning) && !rows.length) {
    const fact = factFor(state, meaning, []);
    if (fact && pick(fact.value)) return pick(fact.value);
    const home = said('location');
    if (home?.conflict) return null;
    const known = saidIn(state, 'country').map((a) => countryOf(a.value));
    const lives = townIn(home?.value, new Set(known).size === 1 ? known[0] : '')[meaning] || undefined;
    told = Boolean(fact || lives);
    const value = pick(lives);
    if (value) {
      if (home.answerId) state.uses(home.answerId);
      return value;
    }
  } else if (meaning !== 'phoneType' && !rows.length) {
    const fact = factFor(state, meaning, []);
    const [phone, home, own] = [said('phone'), said('location'), saidIn(state, 'country')];
    if (phone?.conflict || home?.conflict) return null;
    const country = (new Set(own.map((a) => countryOf(a.value))).size === 1 && countryOf(own[0].value)) || countryIn(home?.value, phone?.value);
    const { dial } = numberOf(phone?.value);
    told = Boolean(fact || (meaning === 'country' ? country : dial));
    const value = fact ? pick(fact.value) : meaning === 'country' ? (choices.length ? countryOption(choices, country) : country && home.value.split(',').at(-1).trim())
      : choices.length ? dialOption(choices, dial || dialOf(country), country) : dial && `+${dial}`;
    if (value) {
      const lives = own.length && country === countryOf(own[0].value) ? own : country && countryIn(home?.value) === country ? [home] : [home, phone];
      const from = meaning === 'country' || !dial ? lives : choices.length && !dialOption(choices, dial) ? [phone, ...lives] : [phone];
      for (const one of from) if (one?.answerId && !fact) state.uses(one.answerId);
      return value;
    }
  }
  const like = matched(state, f, label, choices);
  if (like !== null) return like;
  if (!f.required) return '';
  askOnce(state, meaning, label, choices, undefined, told);
  return null;
}
// The one place of a list that goes on after the person's own town, with the answers that
// say it: "Springfield, Illinois, United States" for "Springfield, Illinois". Where they
// live now says nothing of an address they had.
function offeredTown(state, f, meaning) {
  const offers = f.offers?.length ? f.offers : [f.value ?? ''];
  const now = ['city', 'location'].includes(meaning);
  const [text, city, region, home, country] = [meaning, 'city', 'state', 'location', 'country'].map((one) => {
    const rows = saidIn(state, one);
    return new Set(rows.map(({ value }) => norm(value))).size > 1 ? null : rows[0] ?? { value: factFor(state, one, [])?.value ?? '' };
  });
  const said = !now ? [text] : [city, region, home, country];
  if (said.some((one) => one === null || [LEAVE_BLANK, DECLINE].includes(one.value))) return undefined;
  const longer = !now ? text : meaning === 'location' && home.value ? home : !city.value || norm(home.value).startsWith(`${norm(city.value)},`) ? home : city;
  const lives = now ? countryOf(country.value) : '';
  if (!longer.value || (now && country.value && !lives)) return undefined;
  const place = townOption(offers, longer.value, now ? region.value : '', lives);
  if (place) for (const { answerId } of [longer, ...(now ? [region, country] : [])]) if (answerId) state.uses(answerId);
  return place;
}

// How they heard of the job. One answer goes to every form that offers it, in the same
// words or as the only option with them. Another form asks for itself.
function heardAbout(state, f, label, choices) {
  const own = `question.${slug(label)}`;
  const here = supported(state, own, label, choices);
  if (here?.conflict) return null;
  // "Other" is an answer to this list alone.
  const { answer: listed } = lookup(state, 'heardAbout', choices);
  const rows = here ? [here] : listed?.value && !isFact(listed) ? [listed] : saidIn(state, 'heardAbout');
  if (new Set(rows.map((a) => norm(a.value))).size > 1) {
    state.decide({ answerIds: rows.map((a) => a.answerId), still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(label, 120)}`);
    return null;
  }
  const [answer] = rows;
  const like = () => matched(state, f, label, choices);
  if (!answer) {
    const value = like();
    if (value !== null || !f.required) return value ?? '';
    askOnce(state, 'heardAbout', label, choices);
    return null;
  }
  if ([LEAVE_BLANK, DECLINE].includes(answer.value)) return without(state, f, label, answer, choices.filter((c) => DECLINE_OPTION.test(c)));
  const holding = choices.filter((one) => ` ${slug(one)} `.replaceAll('-', ' ').includes(` ${slug(answer.value).replaceAll('-', ' ')} `));
  const value = choices.length ? choices.find((one) => norm(one) === norm(answer.value)) ?? (holding.length === 1 ? holding[0] : undefined) : answer.value;
  if (value !== undefined) {
    state.uses(answer.answerId);
    return value;
  }
  const other = like();
  if (other !== null || !f.required) return other ?? '';
  ask(state, own, label, choices);
  return null;
}

// A list that takes several choices: all that the answer names, or a question when the
// form lacks one of them. Returns them as a list.
function severalChoices(state, f, label, meaning, choices) {
  const free = matchAnswer(state.answers, need(state, meaning, []));
  const answer = free.status === 'answered' && severalOf(choices, free.answer.value) ? free.answer : supported(state, `${meaning}/any`, label, choices);
  if (answer?.conflict) return null;
  if (!answer) {
    if (!f.required) return '';
    ask(state, `${meaning}/any`, label, choices);
    return null;
  }
  const value = [LEAVE_BLANK, DECLINE].includes(answer.value) ? without(state, f, label, answer, choices.filter((one) => DECLINE_OPTION.test(one))) : severalOf(choices, answer.value);
  if (value) state.uses(answer.answerId);
  return value;
}

// What a first or last name may be, for the person to confirm once.
function fromFullName(state, meaning) {
  const found = lookup(state, 'fullName', []);
  const full = oneLine(found.status === 'answered' ? found.answer.value : factFor(state, 'fullName', [])?.value ?? '', 100);
  if (!full || full === LEAVE_BLANK || full === DECLINE) return '';
  const words = full.split(' ');
  return `your full name is ${full}${words.length === 2 ? `, so "${words[meaning === 'firstName' ? 0 : 1]}"?` : ''}`;
}

// A box with a calendar that does not say how to write a day. What it shows in numbers
// alone may be another day, and only the opened calendar tells.
const onCalendar = (f) => f.calendar === true && !f.options && !patternOf(f);
const lacksMonth = (f) => onCalendar(f) && f.visible !== false && !f.invalid && twoWays(f.value, f.typed) && typeof f.selected !== 'string';
const askMonth = (fields) => `Open the calendar of ${fields.map((f) => `"${oneLine(f.label, 80) || f.key}"`).join(', ')}, read the form again while it is open, and say in \`selected\` the month and year in which it marks the chosen day, such as "January 2027", or "" when it marks none`;
function dayOn(state, f, label, date) {
  // What the page marks as wrong is written another way, though it is that day.
  if (!f.invalid && showsDate(f.value, inWords(date), { typed: f.typed })) return f.value;
  const seen = !f.invalid && mayBe(f.value, date) && monthSeen(f.selected, f.opened);
  if (seen && seen.y === date.y && seen.m === date.m) return f.value;
  const next = waysToWrite(date, state.input.jurisdiction).find((one) => one !== f.value && !f.tried?.includes(one));
  if (next) return next;
  if (!f.required) {
    state.report.push(`Left blank, because the form does not keep your answer: ${oneLine(label, 120)}`);
    return '';
  }
  state.block('capability', `The calendar does not take your date: ${oneLine(label, 80)}`, 'Choose it yourself on the page');
  return null;
}

// A field that takes a date, whole or in parts. A saved date without its year, or
// one with two readings, is asked again and never completed here.
function dated(state, f, label, meaning, how) {
  const start = meaning === 'startDate';
  const kind = how.kind === 'month' || how.pattern && !/dd/i.test(how.pattern) ? 'month' : 'date';
  const saved = supported(state, meaning, label, [], f.under !== undefined ? undefined : state.input.drafts?.[f.key]);
  if (saved?.conflict) return null;
  const first = saved && { answer: saved, date: readDate(saved.value) };
  if (saved && [LEAVE_BLANK, DECLINE].includes(saved.value)) return without(state, f, label, saved, []);
  if (!saved && !f.required) return '';
  let use = first && wholeDate(first.date, kind) ? first : null;
  // Words such as "two weeks' notice" are no date, and no reason to ask for one nobody needs.
  if (saved && !first.date && !f.required) return '';
  if (saved && !use) {
    const rows = saidIn(state, `${meaning}/date`).map((answer) => ({ answer, date: readDate(answer.value) }));
    use = rows.find(({ date }) => wholeDate(date, kind)) ?? null;
    // The date goes with the answer it completes.
    const { m, d } = first.date ?? {};
    if (use && m && (m !== use.date.m || (d && use.date.d && d !== use.date.d))) {
      state.decide({ answerIds: [saved.answerId, use.answer.answerId], still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(label, 120)}`);
      return null;
    }
  }
  // Asked for that date: `once` for this application alone.
  const request = (asked, once) => {
    const told = saidIn(state, asked);
    if (told.length) {
      state.decide({ answerId: told[0].answerId, still: 'unfit', was: digestOf(norm(told[0].value)) }, `Your saved answer "${oneLine(told[0].value, 40)}" is not a full date${once ? ' to come' : ''}, so change it to one with its year: ${oneLine(label, 120)}`);
    } else askOnce(state, asked, start ? 'When can you start?' : label, [], `${once ? 'your saved date has passed, so ' : ''}give ${kind === 'month' ? 'the month and the year, such as January 2027' : 'the full date with the year, such as 2027-01-04'}`);
    return null;
  };
  if (!use) return request(saved ? `${meaning}/date` : meaning);
  // Nobody can start in the past, and one job's new date says nothing of the next.
  const today = readDate(state.input.now.slice(0, 10));
  const order = ({ y, m, d = 31 }) => y * 10000 + m * 100 + (kind === 'month' ? 0 : d);
  if (start && order(use.date) < order(today)) {
    use = saidIn(state, 'question.startDate').map((answer) => ({ answer, date: readDate(answer.value) })).find(({ date }) => wholeDate(date, kind) && order(date) >= order(today));
    if (!use) return request('question.startDate', true);
  }
  state.uses(use.answer.answerId);
  if (how.kind === 'words') return onCalendar(f) ? dayOn(state, f, label, use.date) : inWords(use.date);
  const value = writeDate(use.date, how, f);
  if (value !== undefined) return value;
  state.block('capability', `The form does not offer your date: ${oneLine(label, 80)}`, 'Choose it yourself on the page');
  return null;
}

// "If you answered "Yes" to the question above, ..." after a saved No to that very question:
// the one option that says so, or undefined to ask. The question must stand right before it,
// in the same part, and nothing in it may be for those who said No. A bare "If yes" may mean an
// earlier one too, when any was answered Yes.
const IF_YES = /^\W*if (you (have )?(answered|selected|chose|said|checked) )?["'\u201c\u2018]?yes["'\u201d\u2019]?(?<which> (to|for) (the )?((question|one) above|above( question)?|(previous|preceding) (question|one)))?\s*[,:]\s*(?!(or|and)\b)(?!.*\b(if|otherwise|else|no|not)\b)/i;
// "NA" is also a region and a code, so it says so only beside nothing but Yes and No.
const NO_YES = /^(not applicable|(i )?(did not|didn.t) (answer|select|choose|say|check) \W?yes\W?)( to the (question above|above question|previous question))?$/;
function afterNo(state, f, label, choices) {
  const link = IF_YES.exec(label);
  const last = state.trail.at(-2);
  const yesNo = (one) => ['radio', 'select'].includes(one?.f.type) && !one.f.several && ['yes', 'no'].every((word) => one.f.options?.filter((option) => norm(option) === word).length === 1);
  const bare = (one) => /^n\/?a$/.test(norm(one));
  const plain = choices.every((one) => bare(one) || /^(yes|no)$/.test(norm(one)) || NO_YES.test(norm(one)));
  const none = choices.filter((one) => NO_YES.test(norm(one)) || (plain && bare(one)));
  if (!f.required || !link || none.length !== 1 || !yesNo(last) || norm(last.held) !== 'no' || !last.from.length || state.others.has(last.f) || f.under !== undefined) return undefined;
  const beside = (one) => (one.f.section ?? '') === (f.section ?? '') && JSON.stringify(one.f.pageTitle) === JSON.stringify(f.pageTitle);
  if (/^\W*if\b/i.test(last.f.label ?? '') || !beside(last)) return undefined;
  if (!link.groups.which && state.trail.slice(0, -2).some((one) => beside(one) && (yesNo(one) ? norm(one.held) !== 'no' : /^yes\b/i.test(one.held ?? '')))) return undefined;
  for (const id of last.from) state.uses(id);
  return none[0];
}

// The value a field should hold: a string, or null to leave the field alone.
function desired(state, f, label) {
  const choices = (f.options ?? []).filter((one) => !isNone(f, one));
  let meaning = f.meaning || `question.${slug(label)}`;
  if (meaning === 'email') return state.input.store.profile.mailbox;
  if (DEMOGRAPHIC.test(meaning)) return f.under === undefined ? demographic(state, f, questionOf(f, label), meaning, choices) : aboutOther(state, f, inFull(f.under, questionOf(f, label)), choices);
  const stays = chosenBefore(state, f, label);
  if (stays) {
    state.uses(stays.answerId);
    return f.value;
  }
  let note = '';
  // "Country" beside a phone number, by what it offers.
  if (meaning === 'country' && choices.length && choices.filter((one) => /\+\d{1,3}\b/.test(one)).length * 2 > choices.length) meaning = 'phoneCountry';
  if (PLACES.includes(meaning)) return placed(state, f, label, meaning, choices);
  if (meaning === 'heardAbout' || (meaning.startsWith('question.') && f.under === undefined && !f.several && HEARD.test(label))) return heardAbout(state, f, label, choices);
  if (f.several && choices.length && meaning.startsWith('question.')) return severalChoices(state, f, label, meaning, choices);
  const how = meaning === 'startDate' || meaning.startsWith('question.') ? dateKind({ ...f, label: f.label ?? label }, state.parts.has(f.key)) : null;
  if (how && (how.kind !== 'part' || meaning === 'startDate')) return dated(state, f, label, meaning, how);
  // Another question with a calendar is about a day when it says so or was answered with one.
  const aDay = () => meaning === 'startDate' || (meaning.startsWith('question.') && f.under === undefined && (/\b(date|day|when|birth\w*|since|until)\b/i.test(label) || wholeDate(readDate(lookup(state, meaning, []).answer?.value))));
  if (!how && onCalendar(f) && !choices.length && aDay()) return dated(state, f, label, meaning, { kind: 'words' });
  // A text box where the form made a whole date of one without its year.
  if (meaning === 'startDate' && !choices.length && addsYear(f.value, lookup(state, meaning, choices).answer?.value)) return dated(state, f, label, meaning, { kind: 'words' });
  if (meaning === 'salaryExpectation') {
    if (!f.required) return '';
    const known = f.currency && f.period && f.basis && payFits(label, f.currency, f.period);
    meaning = known ? `salaryExpectation/${f.currency}/${f.period}/${f.basis}` : `salaryExpectation/unknown/${slug(label)}`;
    note = postedPay(state.job);
  }
  // Its own answer first, then the one it was said to ask for in other words.
  const open = askedBefore(state, label, choices);
  if (open?.status === 'ambiguous') {
    state.decide({ answerIds: open.answers.map((a) => a.answerId), still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(label, 120)}`);
    return null;
  }
  let found;
  const unanswered = () => {
    const like = matched(state, { ...f, asks: f.meaning }, label, choices);
    if (like !== null) return like;
    if (!f.required) return '';
    if (open) {
      if (open.status === 'waiting' && !state.blank) {
        state.wait({ answerId: open.answer.answerId });
        state.block('question', `Answer: ${oneLine(label, 120)}`);
      } else askForGood(state, f, label, choices);
      return null;
    }
    // Nobody can check a match here, so the person says it once.
    const legal = f.sameAs && f.under === undefined && meaning.startsWith('question.') && isLegal(f.meaning, label, state.answers.find((a) => a.answerId === f.sameAs.answerId)?.question);
    if (legal || found?.turned || (f.general === true && f.under === undefined && meaning.startsWith('question.'))) {
      askForGood(state, f, label, choices);
      return null;
    }
    if (/^(first|last)Name$/.test(meaning)) note = fromFullName(state, meaning);
    ask(state, meaning, label, choices, note);
    return null;
  };
  // What a list offers for a place goes on after a comma, with the region and country.
  const town = f.search && PLACE.test(meaning) && (f.offers?.length || f.value) && !(choices.length && lookup(state, meaning, choices).status === 'answered') ? offeredTown(state, f, meaning) : undefined;
  if (town) return town;
  let answer = open?.status === 'answered' ? open.answer : supported(state, meaning, label, choices, f.under !== undefined ? undefined : state.input.drafts?.[f.key]);
  if (answer?.conflict) return null;
  if (answer && answer !== open?.answer && misread(state, answer, meaning, label, choices)) {
    found = { turned: true };
    answer = null;
    return unanswered();
  }
  if (!answer) {
    const none = afterNo(state, f, label, choices);
    if (none !== undefined) return none;
    found = lookup(state, meaning, choices);
    // A blank reusable pay row is not linked: answering it would fill other employers' forms.
    const shared = meaning.startsWith('salaryExpectation/') && found.answer?.scope.reuse === 'reusable';
    if (found.status === 'waiting' && f.required && !shared && !state.blank && !f.sameAs) {
      state.wait({ answerId: found.answer.answerId });
      state.block('question', `Answer: ${oneLine(label, 120)}${note ? ` (${note})` : ''}`);
      return null;
    }
    return unanswered();
  }
  let { value } = answer;
  if (value === LEAVE_BLANK || value === DECLINE) value = without(state, f, label, answer, choices.filter((c) => DECLINE_OPTION.test(c)));
  else if (choices.length) {
    value = choices.find((c) => norm(c) === norm(value)) ?? null;
    if (value === null) return unanswered();
  }
  if (value === null) return null;
  if (value !== '') {
    if (answer.answerId) state.uses(answer.answerId);
    else state.link = value;
    if (LINKS.includes(answer.scope.field)) state.references.push(`${value} in ${label}`);
  }
  return value;
}

function act(state, f, label, action) {
  if (f.submitsForm) {
    state.block('capability', `Changing "${oneLine(label, 80)}" would submit the form`, 'Fill it in yourself on the page');
    return;
  }
  const value = { set: action.value, clear: '', check: true, uncheck: false }[action.op];
  if (f.several && f.options) state.actions.push({ op: 'choose', key: f.key, value: value ? [value].flat() : [] });
  else if (action.op === 'choose') state.actions.push({ op: 'choose', key: f.key, value: action.value });
  else state.actions.push(f.drawn ? { op: 'choose', key: f.key, value } : { op: action.op, key: f.key, ...action });
}

// A choice that stands on its instruction, such as "Select...", holds nothing.
const PROMPT = /^[\s\-\u2013\u2014.]*((please )?(select|choose|pick)( (one( of [\p{L} ]{1,30})?|options?|(an?|your|the) [\p{L} ]{1,20}|(all|any|as many|those|what|one or more)( (of (these|them)|that|which|as|may))* apply|one or more|from (the )?list|here|below))?|none selected|not selected|(select|choose|pick|search|find|type|enter)( [\p{L} ,/]{1,40})?(\.{3}|\u2026))?[\s\-\u2013\u2014.\u2026:]*$/iu;
// `placeholder` is one that whoever read the page saw to be none, such as "No answer".
const isNone = (f, one) => f.placeholder !== undefined && norm(one) === norm(f.placeholder);
const isPrompt = (f) => ['select', 'radio'].includes(f.type) && Boolean(f.value) && ((f.type === 'select' && PROMPT.test(f.value)) || isNone(f, f.value));
// Whether that is all a field will hold, by what is recorded of it (`kept`).
const staysEmpty = (kept, f) => kept.has(f.key) && [sha256(''), sha256('false'), ...(isPrompt(f) ? [sha256(f.value)] : [])].includes(kept.get(f.key).digest);
const holds = (f) => (Boolean(f.value) && !isPrompt(f)) || f.checked === true || Boolean(f.files?.length) || f.hasValue === true;

const PLACE = /^(location|(permanent|previous)Location(\/.+)?)$/;
// Whether a field shows a value, also as the site writes it: a phone number in its own
// notation, a link with its scheme, other spaces, an amount with its thousands set apart. A
// list of places adds the rest of the name.
const spaced = (said) => String(said ?? '').replace(/\s+/g, ' ').trim();
const bareLink = (said) => spaced(said).replace(/^https?:\/\//i, '').replace(/\/$/, '');
const shows = (f, value) => (value !== '' && f.meaning === 'phone' && !f.options ? samePhone(f.value, value, f.code, f.dialled)
  : (f.value ?? '') === value || (value !== '' && !f.options && (spaced(f.value) === spaced(value) || sameAmount(spaced(f.value), value) || (LINKS.includes(f.meaning) && bareLink(f.value) === bareLink(value)))))
  || (f.search === true && PLACE.test(f.meaning ?? '') && value.includes(',') && townOption([f.value ?? ''], value) !== undefined);
const sameSet = (one, other) => one.length === other.length && one.every((name) => other.includes(name));

// The dialling code of the person's own number, and its country: from the number, what was
// saved, or their country. Beside the number, `by` are the saved answers that say the code,
// `where` those that say which of its countries, and `lives` where the person lives.
function dialled(state) {
  const said = (meaning) => { const rows = saidIn(state, meaning); return new Set(rows.map((a) => norm(a.value))).size === 1 ? rows[0] : { value: '' }; };
  const [number, saved, land, place] = ['phone', 'phoneCountry', 'country', 'location'].map(said);
  const [phone, code] = [number.value, codeOf(saved.value)];
  const country = countryOf(land.value) || countryIn(place.value, phone);
  const own = numberOf(phone).dial;
  const dial = own || code.dial || dialOf(country);
  const lives = [countryOf(land.value) ? land.answerId : country && place.answerId].filter(Boolean);
  const is = [code.country, country].find((one) => one && dialOf(one) === dial) ?? countryWith(dial);
  const by = own ? [] : code.dial ? [saved.answerId] : lives;
  const where = !is || !sharedDial(dial) ? [] : is === code.country ? [saved.answerId] : lives;
  return { dial, country: is, by, where, lives };
}
// A phone number is right only under the code of its own country. Returns the text it holds,
// or null.
function phoneField(state, f, label, value) {
  const beside = codeOf(f.code).dial;
  if (!value || !beside || f.byPerson === true) return textField(state, f, label, value);
  const { dial, country, by, where } = dialled(state);
  if (!dial) {
    askOnce(state, 'phoneCountry', f.codeLabel ?? 'What is the country code of your phone number?', f.codeOptions ?? []);
    return null;
  }
  // Beside its own code the number goes without it: some boxes cut what is too long.
  if (beside === dial) {
    const own = { ...f, dialled: dial };
    for (const id of [...by, ...(f.dial && codeOf(f.code).country === country ? where : [])]) state.uses(id);
    return textField(state, own, label, shows(own, value) ? value : withoutCode(value, dial));
  }
  // The code first, in a field of its own or in the list beside the number, and then the
  // number: many pages take the code out of what is typed. A number that stands under
  // another code is not typed again before that is right.
  const setting = () => state.actions.some(({ key }) => key === f.codeKey);
  const wrong = () => state.block('capability', `The country code beside "${oneLine(label, 80)}" is not that of your number`, 'Set it yourself on the page');
  if (!f.dial && f.codeFollows) state.codes.push(() => { if (!setting()) wrong(); });
  if (!f.dial && (f.codeFollows || setting())) return value;
  // Every list has several countries with +1, and may have with another code.
  if (f.dial && !country && (dial === '1' || state.input.round > 1) && sharedDial(dial) && !saidIn(state, 'country').length) {
    askOnce(state, 'country', 'Which country do you live in?', []);
    return null;
  }
  if (f.dial && state.input.round <= MAX_ROUNDS) {
    act(state, f, label, { op: 'choose', value: `+${dial} ${countryName(country)}`.trim() });
    if (!f.value) act(state, f, label, { op: 'set', value });
    for (const id of [...by, ...where]) state.uses(id);
    return value;
  }
  wrong();
  return null;
}

// Returns the text the field will hold, for the manifest, or null to omit it.
function textField(state, f, label, value) {
  const current = f.value ?? '';
  if (value === null) {
    // With no supported answer, what the site filled in is removed.
    // One without a blank keeps it while the person is asked, and so does a start date
    // that the form completed, or it would be completed again. Nothing is sent.
    const keeps = f.canClear === false || (f.meaning === 'startDate' && !f.options && readDate(current));
    if (current !== '' && f.byPerson !== true && !(keeps && state.blockers.has('question'))) textField(state, f, label, '');
    return null;
  }
  if (Array.isArray(value)) {
    if (!sameSet(f.values ?? [f.value].filter(Boolean), value)) act(state, f, label, { op: 'set', value });
    return f.values && sameSet(f.values, value) ? current : value.join(', ');
  }
  if (shows(f, value)) return current;
  // The same date, as the form writes it, and a choice that only says to choose.
  if (value !== '' ? !f.options && !(f.invalid && onCalendar(f)) && showsDate(current, value, { pattern: patternOf(f), typed: f.typed }) : isPrompt(f)) return current;
  if (value === '') {
    if (f.canClear === false) {
      state.block('capability', `An unsupported value cannot be removed: ${oneLine(label, 80)}`, 'Set it yourself on the page');
      return null;
    }
    act(state, f, label, { op: 'clear' });
  } else act(state, f, label, { op: 'set', value });
  return value;
}

function checkbox(state, f, label, tick) {
  // What the person ticked themselves stays.
  if (f.byPerson === true && f.checked) return 'true';
  if (tick === null) return f.checked ? uncheck(state, f, label) : null;
  if (tick !== undefined) {
    if (Boolean(f.checked) !== tick) act(state, f, label, { op: tick ? 'check' : 'uncheck' });
    return String(tick);
  }
  const meaning = f.meaning || `question.${slug(label)}`;
  const risky = MORE_THAN_STANDARD.test(label);
  let want = false;
  if (DEMOGRAPHIC.test(meaning)) {
    // One box alone is a question of its own, under its heading if it has one. A
    // single word without a heading is none.
    const asks = f.question || /^(yes,? )?i\b|\byou\b/i.test(label) ? inFull(f.question, f.label || label) : unnamed(label);
    const form = { required: f.required, mustTick: f.required };
    const said = f.under === undefined ? demographic(state, form, inFull(asks), meaning, ['Yes', 'No']) : aboutOther(state, form, inFull(f.under, asks), ['Yes', 'No']);
    want = said === 'Yes';
    if (said === null || (f.required && !want)) return f.checked ? uncheck(state, f, label) : null;
  } else if (CONSENTS.includes(meaning) || (meaning === 'retentionConsent' && (f.under !== undefined || /\b(fee|payment|arbitrat)/i.test(label)))) {
    const blocker = meaning === 'terms' || /terms (of|and)|create an account/i.test(label) ? 'terms' : 'consent';
    if (meaning === 'standardConsent' && !risky && f.under === undefined) {
      if (f.required) {
        if (!state.permission('standardConsent')) {
          state.block('consent', `Standard consent is not permitted here: ${oneLine(label, 120)}. Tick it yourself, or allow it in setup`);
          return f.checked ? uncheck(state, f, label) : null;
        }
        want = true;
      }
    } else if (f.required) {
      // Only the person may accept this, in the browser.
      state.block(blocker, `Read and decide this yourself: ${oneLine(label, 120)}`);
      return f.checked ? uncheck(state, f, label) : null;
    }
  } else {
    const open = askedBefore(state, label, []);
    let found = open ?? lookup(state, meaning, []);
    if (!open && found.status === 'answered' && misread(state, found.answer, meaning, label, [])) {
      if (f.required) {
        askForGood(state, f, label, []);
        return f.checked ? uncheck(state, f, label) : null;
      }
      state.report.push(`Left as no, because your saved answer is to another question: ${oneLine(label, 120)}`);
      found = { status: 'none' };
    }
    const said = found.status === 'answered' ? norm(found.answer.value) : '';
    want = said === 'true' || said === 'yes';
    if (want) state.uses(found.answer.answerId);
    if (f.required && !want) {
      if (found.status === 'answered') {
        state.decide({ answerId: found.answer.answerId, still: 'unticked' }, `Your saved answer does not tick this required box, so decide it on the form or skip this job: ${oneLine(label, 120)}`);
      } else if (found.status === 'ambiguous') {
        state.decide({ answerIds: found.answers.map((a) => a.answerId), still: 'disagree' }, `Saved answers disagree, so say which is right: ${oneLine(label, 120)}`);
      } else if (found.status === 'waiting') {
        state.wait({ answerId: found.answer.answerId });
        state.block('question', `Answer: ${oneLine(label, 120)}`);
      } else ask(state, meaning, label, []);
      return f.checked ? uncheck(state, f, label) : null;
    }
    if (said === 'false' || said === 'no') state.uses(found.answer.answerId);
  }
  if (Boolean(f.checked) !== want) act(state, f, label, { op: want ? 'check' : 'uncheck' });
  return String(want);
}

function uncheck(state, f, label) {
  act(state, f, label, { op: 'uncheck' });
  return null;
}

// A file goes to an upload once. After that, whoever looked at the page says what became
// of it, and what the reading found may speak against it (../../shared/lib/uploads.mjs).
const has = (f, file) => f.files?.length === 1 && f.files[0].digest === file.digest;
function upload(state, f, label, file) {
  const { given, now, form } = state.input;
  const called = oneLine(label, 80);
  if (given === null) {
    state.block('capability', `It is not known whether this form got its files: ${called}`, 'Look there and upload it yourself');
    return;
  }
  const record = givenTo(given ?? [], f, form.fields);
  if (!record && !has(f, file)) {
    state.later.push(() => act(state, f, label, { op: 'upload', path: file.path, digest: file.digest }));
    return;
  }
  const { state: fate, why } = fateOf(f, record, now, form, given);
  if (fate === 'refused') state.block('capability', `The page says that a file was not taken: ${oneLine(why, 160) || 'without a reason'} (${called})`, 'Look there and upload it yourself');
  else if (fate === 'unclear') state.block('capability', `${why || 'The page does not show the file it was given'}: ${called}`, 'Look there and upload it yourself if it is missing');
  else if (record && record.digest !== file.digest && !has(f, file)) state.block('capability', `This got an earlier version of the file: ${called}`, 'Look there and replace it yourself');
  else if (fate === 'working') state.working.push(called);
  else if (!norm(why).includes(norm(file.path.split(/[\\/]/).at(-1)))) state.report.push(`The page shows the file for "${called}" as "${oneLine(why, 80)}".`);
}

function clearFiles(state, f, label) {
  if (f.files?.length) act(state, f, label, { op: 'clear' });
}

// The drafted letter, checked: no placeholders, other addresses or references
// the person has not approved for this employer. Returns problems.
function checkLetter(state, text) {
  const problems = [];
  if (!text.trim()) problems.push('The letter is empty.');
  if (/\[[^\]\n]*\]|\{\{|<[^>\n]*>/.test(text)) problems.push('The letter still has a placeholder.');
  const { mailbox } = state.input.store.profile;
  if ((text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []).some((a) => a !== mailbox)) problems.push('The letter holds another email address.');
  // Addresses with a scheme or "www.", and bare ones with a path.
  const found = text.match(/(https?:\/\/|www\.)[^\s"'<>()]+|\b[\w-]+(\.[\w-]+)*\.[a-z]{2,}\/[^\s"'<>()]*/gi) ?? [];
  const links = found.map((u) => u.replace(/[.,;:!?]+$/, ''));
  const floor = state.input.store.profile.search?.payFloor?.amount;
  if (floor && text.replace(/(\d)[, ](?=\d{3})/g, '$1').includes(String(floor))) problems.push('The letter states the private pay floor.');
  // Looking up what a link may be saves no row and asks nothing.
  const approved = links.length ? LINKS.flatMap((meaning) => {
    const found = lookup(state, meaning, []);
    if (found.status === 'ambiguous') return [];
    const own = found.status === 'answered' ? [found.answer] : [];
    const fact = found.status === 'none' ? factFor(state, meaning, []) : undefined;
    return [...own, ...(fact ? [{ value: fact.value }] : []), ...profileLinks(state, meaning, 'letter').map((value) => ({ value, setup: true }))];
  }) : [];
  state.cited = [];
  for (const link of new Set(links)) {
    const answer = approved.find((a) => a.value === link);
    if (!answer) problems.push('The letter holds a link that is not an approved reference for this employer.');
    else state.cited.push(answer);
  }
  return problems;
}
// What the letter relies on, once it goes with the application.
function cite(state) {
  for (const { answerId, value, setup } of state.cited ?? []) {
    state.references.push(`${value} in cover letter`);
    tellLink(state, 'Cover letter', { answerId, value: answerId || setup ? value : '' });
  }
}
// One link outside the fields of a form, by the saved answer or the setup that it is from.
function tellLink(state, asks, { answerId, value }) {
  state.takes.clear();
  state.link = answerId ? '' : value;
  if (answerId) state.uses(answerId);
  tell(state, [], asks, value);
  state.link = '';
}

// 'use' with the letter, 'omit', or 'write' when one is wanted and not drafted.
function letterFor(state, wanted) {
  const { files, noLetter } = state.input;
  const required = wanted.some((w) => w.required);
  const leftOut = (why) => {
    if (required) state.block(why.blocker, why.text);
    else state.report.push(`Cover letter left out: ${why.text}`);
    return { use: false };
  };
  if (!state.permission('coverLetter')) return leftOut({ blocker: 'consent', text: 'writing cover letters is not permitted here.' });
  if (!files.letter) {
    state.permissions.delete('coverLetter');
    if (noLetter) return leftOut({ blocker: 'capability', text: oneLine(noLetter) });
    return { use: false, write: true };
  }
  const problems = checkLetter(state, files.letter.text);
  if (problems.length) return { use: false, write: true, problems };
  state.letterAccepted = true;
  return { use: true, letter: files.letter };
}

// The title now, or the approved one when only a place or level was added or left out and
// the number of the posting is the same.
function titleNow(posting, job) {
  const numbered = Boolean(job.postingId) && (posting.postingId === job.postingId || new RegExp(`(^|[^\\p{L}\\p{N}])${RegExp.escape(job.postingId)}($|[^\\p{L}\\p{N}])`, 'u').test(posting.url));
  return numbered && onlyAdds(posting.title, job.title, job.location) ? job.title : posting.title;
}

function eligibility(input, row, job, channel, destination) {
  const { store, posting, files, now, jurisdiction } = input;
  const permissions = channel === 'email'
    ? [{ kind: 'emailApplication', version: checkPermission(store.profile, 'emailApplication', { now, jurisdiction, recipient: job.employerKey }).version ?? '0'.repeat(64) }]
    : [];
  const sameUrl = canonicalUrl(posting.url) === canonicalUrl(job.url);
  // The shared validator checks everything that does not depend on the form.
  const skeleton = {
    manifestVersion: MANIFEST_VERSION, profileId: store.profile.profileId, batchId: row.batchId, jobId: row.jobId,
    applicationId: row.applicationId, preparedAt: now, account: store.profile.mailbox, jurisdiction, channel, destination,
    postingUrl: sameUrl ? job.url : posting.url, postingTitle: titleNow(posting, job), fields: [], demographics: [], answers: [],
    attachments: [{ kind: 'resume', path: files.resume.path, digest: files.resume.digest }], permissions,
  };
  const applications = store.applications.map((a) => (a === row ? { ...a, state: 'prepared', blockers: [], answerIds: [], channel, destination } : a));
  return validateManifest(skeleton, { store: { ...store, applications }, now, fileDigests: { [files.resume.path]: files.resume.digest } }).errors;
}

const result = (status, extra = {}) => ({ status, actions: [], save: { answers: [] }, reasons: [], report: [], ...extra });
const refused = (reason) => result('refused', { reasons: [reason] });
// The saved answers in the form, as the closing screen of the batch tells them.
const shownOf = ({ report, shown }) => [...new Set(report)].flatMap((line) => shown.get(line) ?? []);

// Whether a reading saw the whole form. One that a sign-in cut short may still say
// that every section was checked. A hidden field is there to see, so it hides nothing.
const sawAll = (form) => form.allSectionsChecked === true && !form.signIn && !form.registration && !form.guardTripped
  && Array.isArray(form.unreadable) && !form.unreadable.length && form.fields.length > 0;

function parked(state) {
  const { row, input } = state;
  // A challenge alone does not park: submit hands it over after the claim.
  if (input.channel === 'web' && input.form?.captcha) state.block('captcha', 'A CAPTCHA needs you');
  // What an earlier reading noted still counts, as it was, unless this one saw the
  // whole form. A field that was read again counts as it is now.
  const before = state.readAll ? { asks: [], jurisdiction: '' } : earlier(row);
  const { again = [], unread = [] } = Object.groupBy(before.asks, (one) => (state.read.has(one.of) ? 'again' : 'unread'));
  const asks = [...unread.map((one) => ({ ...one, unseen: true })), ...state.asks];
  const each = [...new Map(asks.map((one) => [digestOf({ ...one, met: undefined, still: undefined, unseen: undefined, say: undefined, ...(!one.answerId && { say: one.say }) }), one])).values()];
  // A question that was only linked for a field read again goes with it.
  const idsOf = (list) => list.flatMap((one) => [one.answerId, ...(one.answerIds ?? [])]);
  const settled = idsOf(again).filter((id) => !idsOf(asks).includes(id));
  const answerIds = [...new Set([...(state.readAll ? [] : row.answerIds.filter((id) => !settled.includes(id))), ...state.used, ...state.blocking])];
  // Nothing more is entered once the form sends itself or will not settle.
  const stop = input.form?.guardTripped || input.round > (state.rounds ?? MAX_ROUNDS);
  return result('parked', {
    actions: stop ? [] : state.actions.filter(({ op }) => op !== 'upload'), save: { answers: state.created }, reasons: state.reasons, report: state.report, shown: shownOf(state),
    changes: {
      state: 'parked', blockers: BLOCKERS.filter((b) => state.blockers.has(b)), answerIds,
      nextAction: oneLine(state.reasons.join('. '), 500), updatedAt: input.now,
      evidence: withWaiting(row.evidence, { at: input.now, jurisdiction: input.jurisdiction || before.jurisdiction, asks: (each.length || state.blockers.has('question')) && each }),
    },
  });
}

function finish(state, { channel, destination, fields, attachments, resumeUpload, letter, email }) {
  const { input, row, job } = state;
  const answerIds = [...state.used];
  const evidence = [...withWaiting(row.evidence, {}), { at: input.now, kind: 'prepared', detail: `${channel} application prepared, nothing sent` }];
  const manifest = {
    manifestVersion: MANIFEST_VERSION, profileId: input.store.profile.profileId, batchId: row.batchId, jobId: row.jobId,
    applicationId: row.applicationId, preparedAt: input.now, account: input.store.profile.mailbox, jurisdiction: input.jurisdiction,
    channel, destination, postingUrl: job.url, postingTitle: titleNow(input.posting, job), fields, demographics: state.demographics,
    answers: answerIds.map((id) => ({ answerId: id, digest: sha256(state.answers.find((a) => a.answerId === id).value) })),
    attachments, resumeUpload, permissions: [...state.permissions].map(([kind, version]) => ({ kind, version })),
  };
  const changes = {
    state: 'prepared', channel, destination, blockers: [], answerIds, nextAction: channel === 'web' && input.form.captcha ? HANDOFF_WAITS : '',
    referencesUsed: [...new Set(state.references)], letterPath: letter ? (attachments.some((a) => a.kind === 'letter') ? letter.path : letter.textPath) : '',
    evidence, updatedAt: input.now,
  };
  const applications = input.store.applications.map((a) => (a === row ? { ...a, ...changes } : a));
  const fileDigests = Object.fromEntries(Object.values(input.files).map((f) => [f.path, f.digest]));
  const { ok, errors } = validateManifest(manifest, { store: { ...input.store, applications }, now: input.now, fileDigests });
  if (!ok) {
    for (const error of errors) state.block('capability', error.message);
    return parked(state);
  }
  if (input.posting.title !== manifest.postingTitle) state.report.push(`The page now calls this job "${oneLine(input.posting.title, 120)}". Its number is the same.`);
  return result('prepared', { changes, manifest, email, report: state.report, shown: shownOf(state) });
}

// The words a person gets for a field, or null when the page shows none that anybody
// could understand: a name in its code, or only what to do.
const CODE = /[[\]_{}]|^field#?\d*$|[0-9a-f]{8}-|^\S*\d{3}\S*$/i;
const HINT = /^((please )?(type|enter|write)( (here|in|an?|the|your|answer|response|text|message|reply|comments?))*|(start|begin) typing.*|your (answer|response))[\s.\u2026:]*$/i;
const readable = (said) => /\p{L}{2}/u.test(said ?? '') && !CODE.test(said) && !PROMPT.test(said) && !HINT.test(said);
function wordsFor(f) {
  if (!f.unlabelled && readable(f.label)) return joined(f.label);
  if (readable(f.question)) return joined(f.question);
  return f.meaning && !f.meaning.startsWith('question.') ? spell(f.meaning) : null;
}
const spell = (meaning) => { const said = meaning.replace(/^demographics\./, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase(); return `${said.slice(0, 1).toUpperCase()}${said.slice(1)}`; };
// Where such a field is, by what stands around it.
function whereabouts(fields, f) {
  const at = fields.indexOf(f);
  const named = (one) => one.visible !== false && one !== f && !one.unlabelled && readable(one.label);
  const [before, after] = [fields.slice(0, at).findLast(named), fields.slice(at + 1).find(named)];
  const said = readable(f.before) ? oneLine(f.before, 80) : '';
  const around = [before && `after "${oneLine(before.label, 60)}"`, after && `before "${oneLine(after.label, 60)}"`].filter(Boolean).join(' and ');
  return `The form asks something whose words could not be read${around && `, ${around}`}${said && `, near "${said}"`}${placeName(f) ?? ''}`;
}

const placeName = (f) => { const place = oneLine(f.section ?? '', 200); return place && ` (${place})`; };
const unclear = (f) => `Not clear about whom${placeName(f)}`;
// Whose each field is: somebody else's when the rules doubt it (`doubted`, by
// aboutOthers) or whoever read the page does. Neither can overrule the other, and a
// doubt about one control is a doubt about all that are one question with it.
function whose(state, fields, doubted) {
  const all = new Map(doubted);
  const own = new Set();
  state.against = [];
  for (const set of setsOf(fields)) if (set.some((f) => all.has(f))) for (const f of set) if (!all.has(f)) all.set(f, unclear(f));
  for (const f of fields.filter((one) => one.visible !== false && one.about !== undefined)) {
    if (f.about === 'applicant') {
      if (all.has(f)) state.against.push(f);
    } else if (!all.has(f)) {
      all.set(f, f.about === 'other' ? `Somebody else${placeName(f)}` : unclear(f));
      if (/^your (own )?\b/i.test(f.label ?? '')) own.add(oneLine(f.label, 80));
    }
  }
  if (own.size) state.report.push(`Read as somebody else's, but the form speaks to the applicant: ${[...own].join(', ')}`);
  return all;
}

// Where the form and whoever read it disagree, once it is known what each field will hold.
// One that was asked for itself holds the answer to that very question.
function tellAgainst(state, filled) {
  const named = (list) => [...new Set(list.map((f) => oneLine(f.label, 80) || f.key))].join(', ');
  const { true: asked = [], false: empty = [] } = Object.groupBy(state.against, (f) => filled(f));
  const says = "Read as the applicant's, but the form points at somebody else, so";
  if (empty.length) state.report.push(`${says} not filled from their answers: ${named(empty)}`);
  if (asked.length) state.report.push(`${says} filled only with the answer to that very question: ${named(asked)}`);
}

// The questions that nobody has to answer and that stay empty, each once and all together.
// `kept` has what each field will hold. Whatever has a line of its own is left out.
function tellBlank(state, fields, kept) {
  const empty = (f) => staysEmpty(kept, f);
  const mates = (f) => (f.type === 'checkbox' && f.question && !f.itself ? fields.filter((one) => one.type === 'checkbox' && one.question === f.question && one.group === f.group) : [f]);
  const free = fields.filter((f) => !f.required && f.byPerson !== true && !CONSENT.test(f.meaning ?? '') && !state.against.includes(f) && mates(f).every(empty)
    && !mates(f).some(({ key }) => state.explained.has(key) || state.decided.get(key)?.line));
  const names = (list) => {
    const all = [...new Set(list.map((f) => oneLine((mates(f).length > 1 && joined(f.question)) || wordsFor(f) || 'one whose words could not be read', 80)))];
    return `${all.slice(0, 12).join('; ')}${all.length > 12 ? `; and ${all.length - 12} more` : ''}`;
  };
  const { true: told = [], false: open = [] } = Object.groupBy(free, (f) => mates(f).some(({ key }) => state.told.has(key)));
  if (told.length) state.report.push(`Left blank, as you chose: ${names(told)}`);
  if (open.length) state.report.push(`Optional and left blank: ${names(open)}`);
}

// No form is prepared while it calls a value wrong or a required question is empty,
// whatever was decided about it before.
function lastLook(state, fields) {
  const seen = fields.filter((f) => f.visible !== false && f.secret !== true && f.type !== 'password' && f.type !== 'file');
  const name = (f) => wordsFor(f) ?? whereabouts(fields, f);
  const mates = (f) => (f.type === 'checkbox' && f.question && !f.itself ? seen.filter((one) => one.type === 'checkbox' && one.question === f.question && one.group === f.group) : [f]);
  for (const f of seen) {
    if (f.invalid) state.block('capability', `The page does not accept what "${oneLine(name(f), 120)}" holds${typeof f.invalid === 'string' ? ` (${oneLine(f.invalid, 160)})` : ''}`, 'Correct it yourself on the page');
    else if (f.required && !(f.byPerson === true && (f.unsure || f.barred)) && !mates(f).some(holds) && !state.blockers.size) state.block('capability', `This is required and still empty: ${oneLine(name(f), 160)}`, 'Fill it in yourself on the page');
  }
}

// A field that nobody has to answer and that does not keep its answer is left empty, and
// never stops a job, once that was tried (`tries`, in how many rounds). `kept` has what each
// field will hold, as it is read before sending. Returns whether all that is left to do is to
// empty such fields, which happens once.
const WHO = ['email', 'fullName', 'firstName', 'lastName'];
function leaveBlank(state, fields, kept) {
  const { round, given } = state.input;
  const free = fields.filter((f) => !f.required && !WHO.includes(f.meaning) && kept.has(f.key) && state.actions.some(({ key, op }) => key === f.key && op !== 'open'));
  const leave = (f) => {
    state.actions = state.actions.filter(({ key }) => key !== f.key);
    kept.get(f.key).digest = sha256(f.type === 'checkbox' ? 'false' : isPrompt(f) ? f.value : '');
    const { entry, line } = state.decided.get(f.key) ?? {};
    state.demographics = state.demographics.filter((one) => one !== entry);
    state.report = state.report.filter((one) => one !== line);
    state.explained.add(f.key);
    state.report.push(`Left blank, because the form does not keep your answer: ${wordsFor(f) ?? whereabouts(fields, f)}`);
  };
  // After the files, one that was left empty before them is not tried again.
  const before = (f) => (round > 1 || f.tries > 0) && given?.some(({ left }) => left?.includes(f.key));
  for (const f of free) if (!holds(f) && f.tries !== 0 && (round > state.rounds || f.tries >= (f.tried?.length > 1 ? state.rounds : MAX_ROUNDS) || before(f))) leave(f);
  // One that shows something else by now. A country code stands for the number beside it.
  const wrong = free.filter((f) => holds(f) && f.type !== 'checkbox' && f.canClear !== false && !fields.some((one) => one.codeKey === f.key));
  if (round !== state.rounds + 1 || state.blockers.size || !state.actions.length || !state.actions.every(({ key }) => wrong.some((f) => f.key === key))) return false;
  for (const f of wrong) {
    leave(f);
    act(state, f, '', { op: 'clear' });
  }
  return true;
}

function webForm(state, destination) {
  const { input } = state;
  const { form, files } = input;
  if (form.signIn) state.block('signIn', 'Sign in on this site');
  if (form.registration) state.block('registration', 'This site needs a new account');
  if (form.guardTripped) state.block('capability', 'The form tried to send itself', 'Check on the site whether it was sent, and if not, finish it by hand');
  // Some forms show the next step only once they have the file. Then it goes when all that
  // shows is answered.
  const waits = (f) => { const record = givenTo(input.given ?? [], f, form.fields); return record ? fateOf(f, record, input.now, form, input.given).state === 'working' : !has(f, files.resume); };
  const first = form.moreAfterFile === true && form.allSectionsChecked !== true && form.fields.some((f) => kindOf(f) === 'resume' && f.visible !== false && waits(f));
  if (form.allSectionsChecked !== true && !first) state.block('capability', 'Not every section of the form could be checked', 'Go through its steps yourself and finish it there');
  // Read by inspect.js, never assumed: what is in there is not known.
  if (!Array.isArray(form.unreadable) || form.unreadable.length) {
    const parts = Array.isArray(form.unreadable) ? form.unreadable.map((part) => oneLine(part, 120)).join(', ') : 'which parts is not known';
    state.block('capability', `Part of the form could not be read (${oneLine(parts, 300)})`, 'Fill in that part yourself on the page');
  }

  if (form.leftOpen) state.block('capability', `The list "${oneLine(form.leftOpen, 120)}" does not close again, so no other was read`, 'Close it, and choose from the lists yourself');

  if (new Set(form.fields.map((f) => f.key)).size !== form.fields.length) {
    state.block('capability', 'Two fields on the form cannot be told apart', 'Fill in this form by hand');
    return parked(state);
  }

  // Once it has the file, a site may fill in what it reads there.
  // Several ways to write a day take several rounds.
  state.rounds = input.given?.length || form.fields.some((f) => f.tried?.length > 1 || (f.type === 'file' && has(f, files.resume))) ? MAX_ROUNDS * 2 : MAX_ROUNDS;
  state.later = [];
  state.codes = [];
  state.working = [];
  for (const { label, required } of form.toAdd ?? []) {
    if (required) state.block('capability', `The form wants at least one entry under "${oneLine(label, 120)}"`, 'Add it yourself on the page');
    else state.report.push(`Left empty, because its rows are only added by hand: ${oneLine(label, 120)}`);
  }
  // The country code of a phone number may be a field of its own, in the same part.
  const codeFor = (phone) => form.fields.find((f) => f.visible !== false && f.section === phone.section && (f.meaning === 'phoneCountry' ? codeOf(f.value).dial : f.meaning === 'country' && f.options?.length && /\+\s?\d/.test(f.value ?? '')));

  const values = [];
  const kept = new Map();
  const names = new Map();
  const hold = (f, label, held) => {
    const seen = (names.get(label) ?? 0) + 1;
    names.set(label, seen);
    values.push({ name: seen > 1 ? `${label} (${seen})` : label, digest: sha256(held), ...(aboutOf(f) && { about: aboutOf(f) }) });
    kept.set(f.key, values.at(-1));
  };
  const letterFields = [];
  let letterText = false;
  let resumeUpload = false;
  state.others = whose(state, form.fields, aboutOthers(form.fields, [state.job.title, input.posting?.title, state.job.employer]));
  state.parts = new Set(setsOf(form.fields).flat().filter((f) => f.meaning === 'startDate').map((f) => f.key));
  state.apart = tellApart(form.fields.filter((f) => !state.others.has(f)));
  const reviewedBoxes = Map.groupBy(form.fields.filter((f) => f.manualReview === true && f.type === 'checkbox'
    && f.visible !== false && f.group !== undefined && f.question && !f.itself),
  (f) => JSON.stringify([f.pageTitle ?? '', f.section ?? '', f.group, f.question]));
  const clearedByPerson = new Set([...reviewedBoxes.values()].filter((group) => group.some((f) => f.byPerson === true && f.checked === true)).flat());
  const ticks = tickGroups(state, form.fields);
  tickSeveral(state, form.fields, ticks);
  for (const f of form.fields) {
    const label = oneLine(f.label) || f.key;
    state.blank = '';
    state.at = [f.key];
    state.takes.clear();
    state.link = '';
    const lines = state.report.length;
    // What stands between two questions parts them, whatever becomes of it.
    if (f.visible !== false) state.trail.push({ f, held: null, from: [] });
    if (f.visible === false) {
      if (f.look && f.opens === false) {
        if (f.required) state.report.push(`Left empty, because nobody can open the part of the page with it: ${oneLine(label, 120)}`);
      } else if (!first && (f.required || holds(f)) && !(form.allSectionsChecked === true && unusedHidden(f))) state.block('capability', `A section that could not be checked holds "${oneLine(label, 80)}"`, 'Open that part of the form and fill it in yourself');
      continue;
    }
    const choice = f.type === 'checkbox' || f.type === 'radio' || f.type === 'select';
    const secret = f.secret === true || f.type === 'password'
      || (f.type !== 'file' && (SENSITIVE.test(label) || (choice ? PERSON_CHOICE : PERSON_ONLY).test(label)));
    if (secret && choice) {
      // The person chooses these. No question is saved and nothing is listed.
      if (f.byPerson !== true && holds(f)) {
        // A redacted choice has no value to compare, only the sign that it holds one.
        if (f.type === 'checkbox') uncheck(state, f, label);
        else if (f.canClear === false) state.block('capability', `An unsupported value cannot be removed: ${oneLine(label, 80)}`, 'Set it yourself on the page');
        else act(state, f, label, { op: 'clear' });
      }
      if (f.required && !(f.byPerson === true && holds(f))) state.block('capability', `Choose this yourself: ${oneLine(label, 80)}`);
      continue;
    }
    if (secret) {
      // The person enters these in the browser. Nothing is read or saved.
      if (f.type !== 'password' && holds(f) && f.byPerson !== true) {
        state.block('capability', `Check the value already filled in yourself: ${oneLine(label, 80)}`);
      } else if (f.required && !holds(f)) {
        const blocker = f.type !== 'password' ? 'capability' : form.registration ? 'registration' : 'signIn';
        state.block(blocker, `Enter this yourself: ${oneLine(label, 80)}`);
      }
      continue;
    }
    // Another person's résumé, letter or consent is never taken from the applicant.
    if ((f.type === 'file' || f.meaning === 'coverLetter') && !isApplicants(f)) {
      if (f.required) state.block('capability', `This is not clearly about the applicant, so fill it in yourself: ${oneLine(label, 80)}`);
      if (f.type === 'file') clearFiles(state, f, label);
      else {
        textField(state, f, label, '');
        values.push({ name: label, digest: sha256(''), about: aboutOf(f) });
      }
      continue;
    }
    if (f.meaning === 'coverLetter') {
      letterFields.push({ f, label });
      continue;
    }
    if (f.autofill) continue;
    if (f.type === 'file') {
      if (f.meaning === 'resume') {
        resumeUpload = true;
        if (!accepts(f.accept, files.resume.path)) {
          state.block('capability', 'The form does not take the résumé’s file type', 'Upload it yourself in a type the form takes');
          clearFiles(state, f, label);
        } else upload(state, f, label, files.resume);
      } else {
        if (f.required) state.block('capability', `An unsupported upload is required: ${oneLine(label, 80)}`, 'Upload that file yourself on the page');
        clearFiles(state, f, label);
      }
      continue;
    }
    // A list whose options nobody saw yet.
    if (f.closed && !(f.options?.length && !f.barred)) {
      const last = f.barred || input.round >= MAX_ROUNDS;
      if (!last) state.actions.push({ op: 'open', key: f.key });
      else if (f.required && !(f.byPerson && (f.value || f.barred))) state.block('capability', `This list could not be opened: ${wordsFor(f) ?? whereabouts(form.fields, f)}`, 'Choose from it yourself on the page');
      else if (!f.value || f.barred) state.report.push(`Left as it is, because this list could not be opened: ${oneLine(label, 120)}`);
      if (last) hold(f, label, f.value ?? '');
      continue;
    }
    // Buttons that do not say which of them is chosen, after the person chose.
    if (f.unsure && f.byPerson === true) {
      hold(f, label, '');
      continue;
    }
    // Screening entered by the person and AI disclosure stay local to the form.
    if ((f.screening === true && f.byPerson === true) || f.manualReview === true) {
      state.reads(f, [f.question, label], f.options ?? []);
      const checked = f.type === 'checkbox';
      if (f.required && !clearedByPerson.has(f) && !(f.byPerson === true && holds(f))) {
        state.block('consent', `Complete this yourself: ${oneLine(label, 120)}`);
      }
      const current = checked ? String(Boolean(f.checked)) : f.value ?? '';
      const keptValue = f.byPerson === true ? current : checked ? 'false' : textField(state, f, label, '');
      if (checked && f.byPerson !== true && f.checked) uncheck(state, f, label);
      Object.assign(state.trail.at(-1), { held: keptValue });
      if (keptValue !== null) hold(f, label, keptValue);
      continue;
    }
    let held;
    const words = wordsFor(f);
    if (words === null) state.blank = whereabouts(form.fields, f);
    const under = state.others.get(f);
    const other = under !== undefined && !DEMOGRAPHIC.test(f.meaning ?? '') && !(f.type === 'checkbox' && CONSENT.test(f.meaning ?? ''));
    const home = under === undefined && permanent(f, label);
    const called = words ?? (joined(f.label) || f.key);
    const told = under === undefined && !home ? state.apart.get(f) : undefined;
    const asks = other ? inFull(under, called) : home ? home.asks : DEMOGRAPHIC.test(f.meaning ?? '') ? label : told?.asks ?? called;
    const code = f.meaning === 'phone' && !f.code && codeFor(f);
    if (code) Object.assign(f, { code: code.value, codeKey: code.key, codeFollows: form.fields.indexOf(code) > form.fields.indexOf(f), codeLabel: wordsFor(code) ?? undefined, codeOptions: code.options });
    const own = under === undefined ? { ...f, ...(home && { meaning: home.meaning }), ...(told && { meaning: told.meaning }) } : { ...f, under, ...(other && { meaning: ofOthers(asks) }) };
    // What a list offered for what was typed there.
    if (f.search && f.offers?.length) own.options = f.offers;
    state.reads(f, [f.question, label], f.options ?? []);
    // A choice that starts on an answer and has no blank gets one from the person.
    if (['select', 'radio'].includes(f.type) && f.canClear === false && f.value && f.byPerson !== true && !isPrompt(f)) own.required = true;
    if (f.type === 'checkbox') held = checkbox(state, own, asks, ticks.get(f));
    else {
      const value = desired(state, own, asks);
      if (value && !Array.isArray(value) && f.search && f.offers?.length === 0 && !shows(f, value)) {
        if (f.required) state.block('capability', `The list offers nothing for your answer: ${oneLine(called, 120)}`, 'Choose from it yourself on the page');
        else state.report.push(`Left blank, because its list offers nothing for your answer: ${oneLine(called, 120)}`);
        held = f.required ? null : f.value ?? '';
      } else if (value && f.unsure === value) {
        state.block('capability', `It cannot be told whether "${oneLine(value, 60)}" is chosen for "${oneLine(called, 120)}"`, 'Look at it on the page and choose it yourself');
        held = null;
      } else {
        if (value === '' && f.unsure) state.report.push(`Left as it is, because the page does not say which one is chosen: ${oneLine(called, 120)}`);
        held = f.meaning === 'phone' && !f.options && under === undefined ? phoneField(state, f, label, value) : textField(state, f.meaning === 'phone' ? { ...f, code: '' } : f, label, value);
      }
    }
    // Chosen twice, and the page still shows something else around the list.
    if (f.near && (f.chose ?? 2) > 1 && (isMute(f) || state.actions.some(({ key }) => key === f.key))) {
      state.actions = state.actions.filter(({ key }) => key !== f.key);
      state.block('capability', `The page does not show your choice for "${oneLine(called, 120)}"`, 'Look at it on the page and choose it yourself');
      held = null;
    }
    if (state.report.length > lines) state.explained.add(f.key);
    Object.assign(state.trail.at(-1), { held, from: [...state.takes] });
    tell(state, [f.key], asks, f.type === 'checkbox' && held ? { true: 'ticked', false: 'not ticked' }[held] : isPrompt(f) && held === f.value ? '' : held);
    if (held !== null) hold(f, label, held);
  }
  for (const one of state.codes) one();
  state.blank = '';

  state.readAll = sawAll(form);

  // Only a form that never showed one goes without the résumé. A control that is
  // hidden, gone since, not a file upload or of unknown use is for the person.
  if (!resumeUpload) {
    const unclear = form.fields.find(mayTakeResume);
    if (unclear && !form.fields.some(takesResume)) state.block('capability', `This upload may be for the résumé: ${oneLine(unclear.label, 80) || unclear.key}`, 'Say what it is for, or finish by hand');
    else if (unclear || input.resumeSeen) state.block('capability', 'The form takes a résumé, or may, but it could not be uploaded or checked', 'Upload it yourself on the page');
    else if (!withoutResume(form) || input.posting.mentionsResume === true) {
      state.block('capability', form.completeForm === true || input.posting.mentionsResume === true
        ? 'The page or posting mentions a résumé, but no upload for it was found. Look for one, or send it by hand'
        : 'No complete form was read, so it is not known whether it takes a résumé', 'Look on the page and finish it by hand');
    } else if (input.posting.mentionsResume !== false) state.report.push('This form takes no résumé, and nobody noted whether the posting asks for one.');
  }

  let letter;
  let uploaded = false;
  if (letterFields.length) {
    const usable = letterFields.filter(({ f, label }) => {
      if (f.type !== 'file' || accepts(f.accept, 'letter.pdf')) return true;
      if (f.required) state.block('capability', `A letter format Tapjob cannot make is required: ${oneLine(label, 80)}`, 'Upload your own letter by hand');
      else state.report.push(`Cover letter left out of "${oneLine(label, 80)}": it does not take PDF.`);
      clearFiles(state, f, label);
      return false;
    });
    const plan = usable.length ? letterFor(state, usable.map(({ f }) => f)) : { use: false };
    if (plan.write) {
      if (input.round > MAX_ROUNDS) state.block('capability', 'No acceptable cover letter could be made');
      else return result('letter', { reasons: plan.problems ?? [] });
    }
    for (const { f, label } of usable) {
      if (f.type === 'file') {
        if (plan.use) {
          uploaded = true;
          letter = plan.letter;
          upload(state, f, label, plan.letter);
        } else clearFiles(state, f, label);
        continue;
      }
      let text = plan.use ? plan.letter.text : '';
      if (text && f.maxLength > 0 && text.length > f.maxLength) {
        if (f.required) state.block('capability', `The letter is too long for "${oneLine(label, 80)}"`, 'Shorten it and enter it yourself');
        else state.report.push(`Cover letter left out of "${oneLine(label, 80)}": it is too long.`);
        text = '';
      }
      if (!text && f.required) {
        textField(state, f, label, null);
        continue;
      }
      if (text) {
        letter = plan.letter;
        letterText = true;
      }
      textField(state, f, label, text);
      values.push({ name: label, digest: sha256(text) });
    }
  }
  if (uploaded || letterText) cite(state);
  else state.permissions.delete('coverLetter');

  const blank = leaveBlank(state, form.fields, kept);
  tellBlank(state, form.fields, kept);
  if (form.switchedOff?.length) state.report.push(`Required, but switched off by the site and so left empty: ${form.switchedOff.map((one) => oneLine(one, 80)).join('; ')}`);
  tellAgainst(state, (f) => kept.has(f.key) && !staysEmpty(kept, f));
  // What shows for the first time in a later step was not changed by anything.
  const again = state.actions.filter(({ key }) => input.round > MAX_ROUNDS * 4 || form.fields.find((f) => f.key === key).tries !== 0);
  if (!blank && again.length && input.round > state.rounds) {
    const changed = [...new Set(again.map(({ key }) => form.fields.find((f) => f.key === key)).map((f) => `${wordsFor(f) ?? f.key}${f.meaning === 'phone' && f.value ? ` (it shows "${oneLine(f.value, 40)}")` : ''}`))];
    state.block('capability', `The form keeps changing what was entered: ${oneLine(changed.join(', '), 200)}`, 'Check every field on the page and finish it by hand');
  }
  // Nothing is left to do, so what the page still calls wrong or empty stands.
  if (!state.actions.length && !state.blockers.has('question')) lastLook(state, form.fields);
  if (state.blockers.size) return parked(state);
  if (!state.actions.length && state.later.length) {
    // In Away nobody solves the challenge now, so the employer gets no file yet.
    if (form.captcha && input.mode === 'away') return parked(state);
    if (input.round > MAX_ROUNDS * 2) state.block('capability', 'The file could not be attached', 'Upload it yourself on the page');
    for (const one of state.later) one();
    if (state.blockers.size) return parked(state);
  }
  if (!state.actions.length && !state.created.length && state.working.length) return result('wait', { reasons: [`The page is not done with the file for ${state.working.join(', ')}`], report: state.report });
  if (state.actions.length || state.created.length) {
    return result('fill', { actions: state.actions, save: { answers: state.created }, report: state.report });
  }
  const attachments = [{ kind: 'resume', path: files.resume.path, digest: files.resume.digest }];
  if (uploaded) attachments.push({ kind: 'letter', path: letter.path, digest: letter.digest });
  return finish(state, { channel: 'web', destination, fields: values, attachments, resumeUpload, letter });
}

function emailApplication(state, destination) {
  const { input, job } = state;
  const { files } = input;
  const { keywords = [] } = input.email;
  if (!keywords.every((k) => typeof k === 'string' && KEYWORD.test(k) && !/\/\/|www\./i.test(k))) {
    state.block('capability', 'A required subject keyword cannot be used safely');
    return parked(state);
  }
  state.permission('emailApplication');
  const person = supported(state, 'fullName', 'Your full name', []);
  if (!person?.value || person.value === LEAVE_BLANK || person.value === DECLINE) {
    if (!person?.conflict) ask(state, 'fullName', 'Your full name', []);
    return parked(state);
  }
  const name = oneLine(person.value, 100);
  state.uses(person.answerId);
  tell(state, [], 'Name in the email', name);
  const links = [];
  for (const answer of LINKS.flatMap((meaning) => emailLinks(state, meaning))) {
    if (!/^https?:\/\/\S+$/.test(answer.value) || links.includes(answer.value)) continue;
    tellLink(state, 'Link in the email', answer);
    state.references.push(`${answer.value} in email body`);
    links.push(answer.value);
  }
  const plan = letterFor(state, [{ required: false }]);
  if (plan.write) {
    if (input.round > MAX_ROUNDS) state.block('capability', 'No acceptable cover letter could be made');
    else return result('letter', { reasons: plan.problems ?? [] });
  }
  if (plan.use) cite(state);
  else state.permissions.delete('coverLetter');
  if (state.blockers.size) return parked(state);
  if (state.created.length) return result('fill', { save: { answers: state.created }, report: state.report });

  const title = oneLine(job.title, 150);
  const subject = [`Application: ${title}`, name, ...keywords.filter((k) => !norm(title).includes(norm(k)))].join(' - ');
  const body = [
    'Hello,',
    `I am applying for the ${title} role at ${oneLine(job.employer, 100)}. My résumé is attached${plan.use ? ', with a cover letter' : ''}.`,
    ...(links.length ? [links.join('\n')] : []),
    `Regards,\n${name}`,
  ].join('\n\n');
  const attachments = [{ kind: 'resume', path: files.resume.path, digest: files.resume.digest }];
  if (plan.use) attachments.push({ kind: 'letter', path: plan.letter.path, digest: plan.letter.digest });
  const email = { to: destination, subject, body, attachments: attachments.map((a) => a.path) };
  const fields = [['Recipient', destination], ['Subject', subject], ['Body', body]].map(([n, v]) => ({ name: n, digest: sha256(v) }));
  return finish(state, { channel: 'email', destination, fields, attachments, resumeUpload: true, letter: plan.use ? plan.letter : undefined, email });
}

// input: {
//   store, applicationId, now, accounts, jurisdiction, channel: 'web'|'email',
//   posting: { url, title, postingId?, applyUrl?, mentionsResume? }   the approved posting as it reads now,
//   form: { url, fields, allSectionsChecked, unreadable, completeForm, mentionsResume, captcha?, signIn?, registration?, guardTripped? },
//   email: { requestedByPosting, recipients, keywords? },
//   facts: [{ meaning, value, source: 'resume'|'profile' }],
//   drafts: { <field key>: { value, support: [...] } },
//   files: { resume: { path, digest }, letter?: { text, path, digest, textPath } },
//   given?: the files this form got before, or null when that is not known,
//   noLetter?: why none is written,  round: 1, 2, ...,  mode?: 'away'|'here', with a CAPTCHA
//   resumeSeen?: a reading of this form had an upload that is, or may be, for the
//   résumé (../../shared/lib/resume-upload.mjs),
// }
// status: 'refused' (change nothing), 'letter' (draft one), 'fill' (save, act,
// read the form again), 'wait' (read the form again in a while), 'parked' or 'prepared'. Append save.answers before
// writing changes. usesLetter says a permitted, accepted letter is in the result,
// and formRead that `form` was the approved one.
const offered = (f) => Boolean(f.options?.length || (f.search && f.offers?.length));
export function prepare(input) {
  const { store, applicationId } = input;
  const account = checkAccount(store.profile.mailbox, input.accounts ?? []);
  if (!account.ok) return refused(account.reason);
  if (pendingManualConfirmations(store).length) return { ...refused(MANUAL_CONFIRMATION_PENDING), reconcile: true };
  const row = store.applications.find((a) => a.applicationId === applicationId);
  if (!row) return refused('No such application.');
  const { letter } = input.files;
  const own = `proof/${applicationId}/`;
  if (letter && (letter.path !== `${own}letter.pdf` || letter.textPath !== `${own}letter.txt`)) {
    return refused('A letter belongs in this application’s proof folder.');
  }
  if (!OPEN_STATES.includes(row.state)) return refused(`A ${row.state} application is not prepared again.`);
  const job = store.jobs.find((j) => j.jobId === row.jobId);

  const unsaid = Array.isArray(input.form?.fields) ? lacksAbout(input.form.fields) : [];
  if (unsaid.length) {
    return refused(`Say in \`about\` whom these fields are about, "applicant", "other" or "unclear", from the page as a whole: ${oneLine(unsaid.map((f) => oneLine(f.label, 60) || f.key).join(', '), 400)}`);
  }
  if (Array.isArray(input.form?.fields)) {
    const silent = lacksShown(input.form.fields);
    if (silent.length) return refused(askShown(silent));
    const days = input.form.fields.filter(lacksMonth);
    if (days.length) return refused(askMonth(days));
    input = { ...input, form: { ...input.form, fields: withShown(oneAbout(input.form.fields)) } };
  }
  for (const f of Array.isArray(input.form?.fields) ? input.form.fields.filter((one) => !known(one)) : []) {
    const near = nearest(f.meaning);
    return refused(`There is no \`meaning\` "${oneLine(f.meaning, 60)}", given for "${oneLine(f.label, 80) || f.key}". Use ${near ? `"${near}"` : 'one from the table in prepare.md'}, or "question.<short-name>"`);
  }
  for (const flag of ['general', 'byPerson', 'screening', 'manualReview']) {
    const vague = Array.isArray(input.form?.fields) && input.form.fields.find((one) => one[flag] !== undefined && typeof one[flag] !== 'boolean');
    if (vague) return refused(`\`${flag}\` of "${oneLine(vague.label, 80) || vague.key}" is \`true\` or left out`);
  }
  for (const f of Array.isArray(input.form?.fields) ? input.form.fields.filter((one) => one.sameAs !== undefined) : []) {
    const { answerId, option, only, ...rest } = f.sameAs ?? {};
    if (typeof f.sameAs !== 'object' || typeof answerId !== 'string' || Object.keys(rest).length || (offered(f) ? typeof option !== 'string' : option !== undefined) || (only !== undefined && typeof only !== 'boolean')) {
      return refused(`\`sameAs\` of "${oneLine(f.label, 80) || f.key}" needs the \`answerId\` of one saved answer${offered(f) ? ', the one `option` that says the same' : ''} and, when no other fits, \`"only": true\``);
    }
  }
  for (const [key, draft] of Object.entries(input.drafts ?? {})) {
    if (typeof draft?.value !== 'string' || !Array.isArray(draft.support) || !draft.support.length || !draft.support.every((one) => typeof one === 'string')) return refused(`The draft for "${oneLine(key, 80)}" needs \`value\`, a text, and \`support\`, a list of what it relies on`);
  }
  const channel = row.channel || input.channel;
  if (channel === 'web' && Array.isArray(input.form?.fields)) {
    const why = input.given !== null && lacksFate(input.form, input.given ?? [], [input.files.resume, letter].filter(Boolean).map((one) => one.digest));
    if (why) return refused(why);
    const hidden = input.form.fields.filter((f) => f.look && f.required && typeof f.opens !== 'boolean').map((f) => `"${oneLine(f.label, 80) || f.key}"`);
    if (hidden.length) return refused(`Nobody can see ${hidden.join(', ')}, and the form says it must be answered. Look whether a person can open that part of the page. If so, open it and read again, or say \`"opens": true\` when that fails. If not, say \`"opens": false\``);
  }
  if (channel === 'web' && input.form?.captcha === true && !['away', 'here'].includes(input.mode)) return refused('Say in `mode` whether the person is `away` or `here`: a form with a CAPTCHA gets no file while they are away.');
  if (channel !== 'web' && channel !== 'email') return refused('Say whether this is a web form or an email.');
  const state = context(input, row, job);
  const park = (blocker, reason) => {
    state.block(blocker, reason);
    return parked(state);
  };
  // Whatever this reading finds, only they can say that they did not apply.
  if (toldApplied(store, job).length) return park(hasOpenSiteWarning(row, { version: store.profile?.schemaVersion === 2 ? 2 : 1 }) ? 'history' : 'historyRule', TOLD);
  if (input.channel && input.channel !== channel) return park('capability', 'The way to apply has changed since it was approved. Look at the posting and apply by hand');

  let destination;
  if (channel === 'web') {
    const url = input.form?.url ?? '';
    // Board aliases are not destinations.
    const known = row.destination ? [row.destination] : [job.url, input.posting.applyUrl ?? ''];
    if (!secure(url) || !known.filter(Boolean).map(page).includes(page(url))) {
      return park('capability', 'The form is not at the approved destination. Look at the posting and apply by hand');
    }
    destination = row.destination || url;
  } else {
    const { requestedByPosting, recipients = [] } = input.email ?? {};
    const [recipient, ...others] = [...new Set(recipients)];
    if (requestedByPosting !== true || !recipient || others.length || !ADDRESS.test(recipient) || (row.destination && recipient !== row.destination)) {
      return park('capability', 'The posting does not ask for email at this one approved address. Look at the posting and apply by hand');
    }
    destination = recipient;
  }

  const errors = eligibility(input, row, job, channel, destination);
  const outOfScope = errors.find((e) => !['POSTING', 'DESTINATION', 'RESUME', 'HISTORY', 'PERMISSION'].includes(e.code));
  if (outOfScope) return refused(outOfScope.message);
  if (errors.length) {
    for (const { code, message } of errors) {
      if (code === 'HISTORY') {
        const covered = historyCovered(store.profile);
        if (!covered) state.block('historyCoverage', UNCONFIRMED);
        if (covered || rulesOut(store, row, input.now)) state.block('historyRule', message);
      }
      else if (code === 'PERMISSION' && input.session) state.block('capability', 'Email applications are off in Claude Code. Look at the posting and apply by hand');
      else if (code === 'PERMISSION') state.block('consent', 'Email applications are not permitted for this employer');
      else state.block('capability', message);
    }
    return parked(state);
  }
  const prepared = channel === 'web' ? webForm(state, destination) : emailApplication(state, destination);
  return { ...prepared, usesLetter: state.letterAccepted === true, formRead: channel === 'web' };
}

// Unanswered questions, once each, with the jobs that still need them. One that several
// forms of one employer ask in the same words, each for itself, is one with `answerIds`:
// each gets the answer. A general question has one row for all employers already.
export function groupQuestions(store) {
  const all = openQuestions(store);
  const employers = (rows) => rows.map((r) => store.jobs.find((j) => j.jobId === r.jobId).employer);
  const employerOf = ({ rows }) => store.jobs.find((j) => j.jobId === rows[0].jobId).employerKey;
  const alone = ({ answer: { scope, question }, rows }) => scope.reuse !== 'application' || !scope.field.startsWith('question.') || scope.field.startsWith(ABOUT_OTHERS)
    || isCut(question) || employers(rows).some((one) => dependsOn(question, one));
  const keyOf = (one) => (alone(one) ? one.answer.answerId : JSON.stringify([employerOf(one), earlier(one.rows[0]).jurisdiction, norm(one.answer.question), one.answer.choices.map(norm).sort(), takesSeveral(one.answer.scope.field)]));
  return [...Map.groupBy(all, keyOf).values()].map((same) => {
    const [{ answer, insists, over }] = same;
    const rows = same.flatMap((one) => one.rows);
    const jobs = [...new Set(rows.map((r) => r.jobId))].map((id) => store.jobs.find((j) => j.jobId === id));
    const [blank, decline] = [!insists && LEAVE_BLANK, !insists && !answer.choices.some(declines) && DECLINE];
    return {
      answerId: answer.answerId, ...(same.length > 1 && { answerIds: same.map((one) => one.answer.answerId) }), question: answer.question, choices: answer.choices,
      // What the person may say instead of an option. About somebody else, only what
      // the form insists on is asked, so a blank is no answer.
      ...(takesSeveral(answer.scope.field) && { several: true }),
      ...(answer.scope.field.startsWith('demographics.') && { also: [blank, decline].filter(Boolean) }),
      ...(insists && { note: 'This form does not allow leaving it blank. The answer is for this application only, unless they say to reuse it.' }),
      // The saved answers it was asked over.
      ...(over.length > 0 && { differs: over.map(({ answerId, question, value }) => ({ answerId, question, value })) }),
      employers: [...new Set(jobs.map((j) => j.employer))], jobIds: jobs.map((j) => j.jobId),
    };
  });
}

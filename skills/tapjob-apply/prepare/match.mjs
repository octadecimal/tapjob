// Whether a saved answer settles a question that a form asks in other words. Whoever
// read the page names the answer and the one option that says the same. Here that is
// held against what can be checked: numbers, currency, period, place, time zone, yes
// and no. It never finds a match itself, and there is no list of words that mean the
// same: what cannot be checked is only as good as whoever said it.
import { digestOf } from '../../shared/lib/digest.mjs';
import { countriesIn, countryOf, regionOf, townIn } from './places.mjs';

const same = (one, other) => plain(one) === plain(other);
const plain = (said) => String(said ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

// A whole question in the length that is saved. One that is cut keeps its end and a
// mark of all of it, so it is never taken for another that begins the same.
export const joined = (...parts) => parts.map((part) => String(part ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(': ');
export const inFull = (...parts) => {
  const said = joined(...parts);
  return said.length > 300 ? `${said.slice(0, 190)} \u2026 ${said.slice(-95)} #${digestOf(said).slice(0, 8)}` : said;
};
// Whether some of it is missing. Nobody can tell what that said.
export const isCut = (said) => / \u2026 .* #[0-9a-f]{8}$/.test(String(said ?? '')) || String(said ?? '').length === 300;

// Only yes or no alone says it. "Yes, with a visa" says more, and nobody here can tell what.
const bare = (said) => /^\W*(yes|no)\W*$/.exec(plain(said))?.[1] ?? '';
const begins = (said) => /^\W*(yes|no)(?=$|\W)(?! (answer|response|selection)\b)/.exec(plain(said))?.[1] ?? '';
// Whether several options begin with the same one as this.
export const crowded = (option, choices) => begins(option) !== '' && choices.filter((one) => begins(one) === begins(option)).length > 1;
// A word that turns a text round, so that yes and no change places. Where it stands, and
// whether another one turns it back, is never worked out.
const TURNED = /\b(no|not|nor|never|none|nothing|nobody|cannot|without|except\w*|unless|neither|exempt\w*|other than|rather than|instead|lack\w*|prohibit\w*|prevent\w*|restrict\w*|un(able|authori[sz]ed|willing|available|fit|likely|eligible|lawful\w*)|in(eligible|capable|valid)|fail\w*|refus\w*|declin\w*|object\w*|oppos\w*|deni\w*|deny|bar(red|s)?|free (of|from)|outside|false|untrue|incorrect)\b|n['\u2019]?t\b(?<=\b(do|does|did|is|are|was|were|has|have|had|ca|wo|would|could|should|must|need|ai)n['\u2019]?t)/;
const turned = (said) => TURNED.test(plain(said));
// "Answer no if you need it."
const TELLS_HOW = /\b(answer|select|choose|say|mark|tick|check)\W+(yes|no)\W+(if|when|only|unless)\b/;
const words = (said) => plain(said).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const sameWords = (one, other) => words(one) === words(other) || words(inFull(one)) === words(inFull(other));
// Whether one of two questions may be the other turned round: any such word in either is
// enough, unless they are the same text. So is one that was cut.
const reversed = (one, other) => !sameWords(one, other) && [one, other].some((said) => isCut(said) || turned(said) || TELLS_HOW.test(plain(said)));
const NO_CHOICE = /^(no|not) (answer|answered|response|selection|selected)$/;

// The numbers of a text, also "45k", "1M" and "45,000", or null when one is not understood.
const NUMBER = /\d{1,3}(?:[.,\u00a0\u202f' ]\d{3})+(?!\d)|\d+(?:\.\d+)?/g;
const TIMES = [[/^\s?(k|thousand)\b/i, 1000], [/^\s?(m|mm|mio|mil|millions?)\b/i, 1000000]];
const BEHIND = /^(st|nd|rd|th|hrs?|yrs?|mos?|wks?)\b/i;
const isCode = (said) => CURRENCIES.includes(said.toUpperCase());
function numbersIn(said) {
  // "2) $40k" is the second option.
  const text = String(said ?? '').replace(/^\s*\(?\d{1,2}[).:]\s+(?=.*\d)/, '');
  if (/\d,\d{1,2}(?!\d)/.test(text)) return null;
  const all = [...text.matchAll(NUMBER)].map(({ 0: one, index }) => {
    const rest = text.slice(index + one.length);
    const times = TIMES.find(([words]) => words.test(rest))?.[1];
    return { n: Number(/^\d{1,3}([.,\u00a0\u202f' ]\d{3})+$/.test(one) ? one.replace(/\D/g, '') : one), times, odd: !times && /^[a-z]/i.test(rest) && !BEHIND.test(rest) && !isCode(/^[a-z]+/i.exec(rest)[0]), from: index, to: index + one.length };
  });
  if (all.some(({ odd }) => odd)) return null;
  // "40-50k" means both.
  const last = all.at(-1);
  const values = all.map(({ n, times }) => n * (times ?? (last.times && n < last.n ? last.times : 1)));
  values.between = all.length === 2 ? text.slice(all[0].to, all[1].from) : '';
  return values;
}
const RANGE = /^\s?(k|m|mm|thousand|millions?)?[^\p{L}\p{N}<>]*(-|\u2013|\u2014|\bto\b|\band\b|\bthrough\b)[^\p{L}\p{N}<>]*$/iu;
// Whether an option such as "$40,000 - $50,000", "5+" or "Under 2" holds a number: null when
// it names none, and false also when it is not understood.
function holds(option, n) {
  const all = numbersIn(option);
  if (all && !all.length) return null;
  if (!all || turned(option) || all.length > 2) return false;
  if (all.length === 2) return RANGE.test(all.between.replace(/\b[A-Z]{3}\b/g, ' ')) && all[0] <= n && n <= all[1];
  const ways = [
    [/\b(or|and) (more|above|over|greater|up|older)\b|\bat least\b|\bminimum\b|\d\s?(k|m)?\s?\+|>\s?=|\u2265/i, n >= all[0]], [/\b(or|and) (less|below|under|fewer|younger)\b|\bup to\b|\bat most\b|\bmaximum\b|<\s?=|\u2264/i, n <= all[0]],
    [/\b(more|greater|higher|older|over|above)\b|>/i, n > all[0]], [/\b(less|fewer|lower|younger|under|below)\b|</i, n < all[0]],
  ];
  const way = ways.find(([words]) => words.test(option));
  return way ? way[1] : n === all[0];
}
// "other" is one that is none of these, such as "bi-weekly".
const PERIODS = { hour: /\b(hour(s|ly)?|hrs?)\b|\/ ?h\b/, day: /\b(days?|daily)\b/, week: /\b(week(s|ly)?|wks?)\b/, month: /\b(month(s|ly)?|mos?|mths?)\b/, year: /\b(years?|yearly|annual(ly)?|annum|yrs?)\b|\bp\.a\b/, other: /\b(bi|semi|twice)[- ]?(week|month|annual|year)|\bfortnight|\bquarter|\bper (shift|project|contract|visit|call|sale)\b/ };
// "Salary (or hourly rate)" names the year too.
const OR_SALARY = /(?<!(hourly|daily|weekly|monthly) )\bsalary\W+or\b|\bor\W+salary\b/;
const periodsIn = (said) => { const text = plain(said); return Object.keys(PERIODS).filter((one) => PERIODS[one].test(text) || (one === 'year' && OR_SALARY.test(text))); };
const otherPeriod = (periods, period) => periods.length > 0 && (periods.includes('other') || !periods.includes(period));

// A saved answer that is one number, with what it counts behind it at most.
function numeric(said) {
  const all = numbersIn(said);
  const rest = plain(said).replace(NUMBER, ' ').replace(/(?<=\s|^)(k|m)\b/g, ' ').split(/[^a-z+<>]+/).filter(Boolean);
  return all?.length === 1 && rest.every((one) => /^(per|an?|of|experience|old)$/.test(one) || isCode(one) || periodsIn(one).length) ? all[0] : null;
}

const PAY = /\b(salar\w+|pay|paid|compensat\w+|wages?|rates?|earn\w*|income|remunerat\w+|currency)\b/i;
const CURRENCIES = Intl.supportedValuesOf('currency');
const partOf = (currency, currencyDisplay, n = 1) => new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay, maximumFractionDigits: 0 }).formatToParts(n).find(({ type }) => type === 'currency').value;
const spaced = (said) => ` ${plain(said).replace(/\bu\.s\./g, 'us').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
// "Canadian dollars", and "dollars" for all that are called so.
const [CALLED, SHORT] = [new Map(), new Map()];
for (const code of CURRENCIES) {
  for (const name of new Set([1, 2].map((n) => spaced(partOf(code, 'name', n))))) {
    CALLED.set(name, code);
    const short = ` ${name.trim().split(' ').at(-1)} `;
    SHORT.set(short, new Set([...SHORT.get(short) ?? [], code]));
  }
}
const SIGNS = /(?<![A-Za-z])([A-Z]{0,3})([$\u00a3\u00a5\u20a0-\u20cf])/g;
// The currencies a text can mean, or null when it names none. `said` is true when it names
// them itself, and not by a sign or a word that several have.
function currenciesIn(said) {
  const [text, words] = [String(said ?? ''), spaced(said)];
  const named = new Set([...CURRENCIES.filter((code) => new RegExp(`(?<![A-Z])${code}(?![A-Z])`).test(text)), ...[...CALLED].filter(([name]) => words.includes(name)).map(([, code]) => code)]);
  if (named.size) return { codes: [...named], said: true };
  const signs = [...text.matchAll(SIGNS)].map(([, before, sign]) => CURRENCIES.filter((code) => partOf(code, 'narrowSymbol') === sign && (!before || code.startsWith(before) || partOf(code, 'symbol') === before + sign)));
  const all = [...signs, ...[...SHORT].filter(([name]) => name.trim().length > 3 && words.includes(name)).map(([, codes]) => [...codes])];
  return all.length ? { codes: all.reduce((one, other) => one.filter((code) => other.includes(code))), said: false } : null;
}
// Whether the words of a form speak against pay in this currency and for this period.
export const payFits = (question, currency, period) => {
  const named = currenciesIn(question);
  return !(named && (!named.codes.includes(currency) || (named.said && named.codes.length > 1))) && !otherPeriod(periodsIn(question), period);
};
const EURO = 'AT BE HR CY EE FI FR DE GR IE IT LV LT LU MT NL PT SK SI ES'.split(' ');
const spentIn = (code, country) => (code === 'EUR' ? EURO.includes(country) : code.slice(0, 2) === country);

// What the clocks of one zone are called, in summer and in winter.
const ZONES = new Map(['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'].flatMap((timeZone) => ['long', 'short', 'longGeneric', 'shortGeneric'].flatMap((timeZoneName) => [0, 6].map((month) => {
  const name = plain(new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName }).formatToParts(new Date(Date.UTC(2026, month, 15))).find(({ type }) => type === 'timeZoneName').value);
  return [name, timeZone];
}))).flatMap(([name, zone]) => [[name, zone], [name.replace(/ (standard |daylight )?time$/, ''), zone]]));
const zonesIn = (said) => new Set([plain(said), ...plain(said).split(/[^a-z]+/)].map((one) => ZONES.get(one)).filter(Boolean));

// What may bind or incriminate somebody. Only the answer to the same topic settles it.
const LEGAL = /\b(authori[sz]\w*|(eligible|right|able|permitted|allowed|legally) to work|work permits?|visas?|sponsor\w*|citizen\w*|immigration|resident status|green card|convict\w*|crim\w*|felon\w*|misdemeano\w*|arrest\w*|offen[cs]es?|probation|parole|conflicts? of interest|(non ?-?)?compet(e|es|ition)|non-?compet\w*|non-?solicit\w*|agreements?|covenants?|contractual\w*|obligations?|relatives?|(you|are) related|lawsuits?|litigation|legal(ly)?|certify|attest|declare|sanction\w*|debar\w*|export control|clearance)\b/i;
const ELIGIBLE = /^(workAuthorization|sponsorshipRequired|citizenship)$/;
export const isLegal = (meaning, ...said) => ELIGIBLE.test(meaning ?? '') || said.some((one) => LEGAL.test(one ?? ''));

// What depends on who asks, on the job or on the office, and what follows on another
// question of the form. An answer serves other employers only when the question has one
// of the general meanings, or whoever read it says that it stands alone. These never do.
const FOR_JOB = /\b(this|the) (new |current )?(role|position|job|opportunity|opening|vacancy|posting|office|site|location)\b/;
const FOR_THEM = /\b(us|we|our|ours|here)\b|\b(this|the) (new |current )?(company|employer|organi[sz]ation|firm|business|team|industry)\b|\byour (company|organi[sz]ation|firm|business|team|office)\b/;
const NEVER_GENERAL = /\bconflicts?\b.*\binterests?\b|\bappl(y|ied|ying|ications?)\b|\brefer(red|ral|rals|s)?\b|\bcommut\w*|\bon-?site\b|\bhybrid\b|\brelatives?\b|\bemployees?\b/;
export const neverGeneral = (question) => NEVER_GENERAL.test(plain(question));
const FOLLOWS = /^\W*(if|when|since when)\b|\bif (yes|no|so|not|other|applicable)\b|\b(above|below)\b|\b(previous|preceding|following|earlier|last) (question|answer|statement|response)s?\b/;
export const dependsOn = (question, employer) => {
  // "US" is no "us".
  const text = plain(String(question ?? '').replace(/\b(US|U\.S\.)(?=\W|$)/g, ' '));
  // "Please explain." alone says nothing.
  if (FOLLOWS.test(text) || text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length < 4) return 'form';
  if (FOR_JOB.test(text)) return 'job';
  return FOR_THEM.test(text) || NEVER_GENERAL.test(text) || (employer && text.includes(plain(employer))) ? 'employer' : '';
};

// Whether a saved answer may say the opposite of what this question, with other words and
// the same meaning, would get.
const SPONSOR_NOTICE = /^(.+) is unable to provide (?:visa )?sponsorship(?: or transfer (?:a )?visa)?: (will you (?:now or in the future )?require (?:visa )?sponsorship(?: \(e\.g\., [^()]*\))?\?)$/;
export function opposed(saved, question, employer) {
  if (!(begins(saved.value) || /^(question\.|willingToRelocate|workAuthorization|sponsorshipRequired|citizenship)/.test(saved.scope.field))) return false;
  if (saved.scope.field === 'sponsorshipRequired' && employer && !isCut(question) && !sameWords(saved.question, question)) {
    const notice = SPONSOR_NOTICE.exec(plain(question));
    // The named employer's policy introduces the question about the applicant.
    if (notice?.[1] === plain(employer)) return reversed(saved.question, notice[2]);
  }
  return reversed(saved.question, question);
}

// Answers that may serve a question in other words, and what each of them is about. A
// name, a phone number or a street is nobody's answer to anything else.
const ABOUT = { country: 'place', state: 'place', city: 'place', location: 'place', workAuthorization: 'work', sponsorshipRequired: 'work', citizenship: 'work', startDate: 'start', willingToRelocate: 'move', heardAbout: 'heard', salaryExpectation: 'pay' };
const kindOf = (field) => (field.startsWith('question.') ? 'question' : /Link$/.test(field) ? 'link' : ABOUT[field.split('/')[0]] ?? '');
// What asks for more than a yes or no.
const OPEN = /^\W*((if|when) [^,?]*, *)?(please )?(what|how|why|which|when|where|who|describe|tell|list|explain|share|name|give)\b/;

// saved: { question, value, scope: { field } }. option: the one it was matched with, or
// undefined for text. asked: { question, meaning, choices, currency?, period?, basis?,
// jurisdiction, employers: the other ones }. Returns { is: 'same' | 'unsure' | 'other', why? }.
export function compare(saved, option, asked) {
  const { value, question, scope: { field } } = saved;
  const other = (why) => ({ is: 'other', why });
  const all = [asked.question, option ?? ''].join(' ');
  const [from, to] = [kindOf(field), kindOf(asked.meaning || 'question.')];
  if (!from || (to !== 'question' && from !== 'question' && from !== to) || (to === 'pay' && from !== 'pay')) return other('it is about something else');
  if (option !== undefined) {
    if (asked.choices.filter((one) => same(one, option)).length !== 1) return other('that is not one option of the form');
    if (!option.trim() || NO_CHOICE.test(plain(option))) return other('that option is no answer');
  }
  const named = asked.employers.find((one) => plain(one).length > 2 && ` ${plain(question)} `.replace(/[^\p{L}\p{N}]+/gu, ' ').includes(` ${plain(one).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `));
  if (named) return other('it was asked about another employer');
  if (reversed(question, asked.question)) return other('one of the two questions may be the other way round');
  let sure = option !== undefined && same(option, value);

  const topic = same(question, asked.question) || field === asked.meaning;
  const [pay, currency, period, basis] = field.split('/');
  if (pay === 'salaryExpectation') {
    if (!currency || !period || pay === currency || currency === 'unknown') return other('its currency or period is not known');
    if (asked.meaning !== 'salaryExpectation' && !PAY.test(all)) return other('it is about pay');
    // Wherever a currency is named, it must be this one.
    const here = currenciesIn(option);
    const named = [asked.currency && { codes: [asked.currency] }, here, currenciesIn(asked.question)].filter(Boolean);
    const given = named.length ? named : [currenciesIn(asked.choices.join(' '))].filter(Boolean);
    if (given.some(({ codes }) => !codes.includes(currency))) return other('that is another currency');
    const exact = given.some(({ codes }) => codes.length === 1);
    if (!exact && given.some(({ said }) => said)) return other('the form names several currencies');
    if (!exact && !spentIn(currency, asked.jurisdiction)) return other('the form does not say its currency, and the job is in another country');
    const within = periodsIn(option);
    const periods = within.length ? within : asked.period ? [asked.period] : periodsIn(asked.question);
    if (otherPeriod(periods, period) || (!within.length && otherPeriod(periodsIn(asked.question), period))) return other('that is for another period');
    if ((asked.basis && basis && asked.basis !== basis) || (basis === 'base' && /\b(total|overall) (comp\w*|pay|cash|rewards?|package)\b|\bOTE\b|\bon[- ]target\b/i.test(asked.question))) return other('that is not the same part of the pay');
    if (option !== undefined && numbersIn(option)?.length === 0) sure = (exact && here !== null) || within.length === 1;
    else sure = exact && periods.length === 1 && option !== undefined;
  }

  const n = numeric(value);
  if (n !== null && option !== undefined) {
    const fits = holds(option, n);
    if (fits === false) return other('the number is not in that range');
    if (fits && asked.choices.filter((one) => holds(one, n)).length > 1) return other('the number is in more than one range');
    if (fits && pay !== 'salaryExpectation') {
      const [mine, theirs] = [periodsIn(`${question} ${value}`), periodsIn(all)];
      if (mine.length && theirs.length && !mine.some((one) => theirs.includes(one))) return other('that counts something else');
      sure ||= topic;
    }
  }

  if (option !== undefined) {
    // Places, by what they are.
    const [lives, offered] = [countryOf(value), countryOf(option)];
    if (lives && offered) {
      if (lives !== offered) return other('that is another country');
      sure = true;
    }
    const [home, there] = [regionOf(value) || regionOf(townIn(value).state), regionOf(option)];
    if (home && there) {
      if (home !== there) return other('that is another state');
      sure = true;
    }
    if (/\btime ?-?zone\b/i.test(`${question} ${asked.question} ${field.replaceAll('-', ' ')}`)) {
      const [mine, theirs] = [zonesIn(value), zonesIn(option)];
      if (mine.size && theirs.size) {
        if (mine.size > 1 || theirs.size > 1 || !theirs.has([...mine][0])) return other('that is another time zone');
        sure = true;
      }
    }
    if (n === null && !sure && pay !== 'salaryExpectation' && numbersIn(option)?.length !== 0) return other('the numbers cannot be compared');
  } else if (begins(value) && [plain(asked.question), ...plain(asked.question).split(/[.?!:] /)].some((one) => OPEN.test(one))) return other('the question asks for more than yes or no');

  // Yes and no, where they stand alone.
  const [was, now] = [bare(value), option === undefined ? '' : bare(option)];
  if (begins(value) || begins(option)) {
    if (begins(value) && begins(option) && begins(value) !== begins(option)) return other('that is the opposite');
    if (begins(option) === 'no' && !begins(value) && !turned(value)) return other('the saved answer says that there is one');
    // "I do not" beside a saved yes, and "I do" beside a saved no.
    if (begins(value) && option !== undefined && !begins(option) && turned(option) !== (begins(value) === 'no') && !/^(n\/?a|not applicable)$/.test(plain(option))) return other('that option may say the opposite');
    const numbers = numbersIn(`${question} ${value}`);
    const theirs = numbersIn(asked.question);
    if (!numbers || !theirs || theirs.some((one) => !numbers.includes(one))) return other('the question names another number');
    sure = Boolean(was && now) && topic && !crowded(option, asked.choices);
  }
  const places = countriesIn(`${question} ${value}`);
  if (countriesIn(asked.question).some((one) => !places.includes(one)) && (begins(value) || begins(option))) return other('the question names another country');
  if (isLegal(asked.meaning, asked.question, question) || ELIGIBLE.test(field)) sure &&= topic;
  return { is: sure ? 'same' : 'unsure' };
}

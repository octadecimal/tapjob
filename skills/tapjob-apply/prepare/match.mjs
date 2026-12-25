// Whether a saved answer settles a question that a form asks in other words. Whoever
// read the page names the answer and the one option that says the same. Here that is
// held against what can be checked: numbers, currency, period, place, time zone, yes
// and no. It never finds a match itself, and there is no list of words that mean the
// same: what cannot be checked is only as good as whoever said it.
import { countriesIn, countryOf, regionOf, townIn } from './places.mjs';

const same = (one, other) => plain(one) === plain(other);
const plain = (said) => String(said ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

const YES_NO = /^(yes|no)(?=$|\W)(?! (answer|response|selection)\b)/;
const polar = (said) => YES_NO.exec(plain(said))?.[1] ?? '';
// A question or an option that is turned round, so that yes and no change places.
const TURNED = /\b(no|not|never|cannot|without|except|unless|neither|none|other than|lack\w*|prohibit\w*|prevent\w*|restrict\w*|unable|ineligible|fail\w*|refuse\w*|decline\w*|free (of|from)|outside)\b|n['\u2019]t\b/;
// What a text asks, without the sentences around it.
const asksIn = (said) => (plain(said).match(/[^.?!]*\?/g) ?? [plain(said)]).join(' ');
const turned = (said) => TURNED.test(asksIn(said).replace(/\bwith (or|and) without\b|\b(whether )?or not\b/g, ' '));
// "Answer no if you need it."
const TELLS_HOW = /\b(answer|select|choose|say|mark|tick|check)\W+(yes|no)\W+(if|when|only|unless)\b/;
const NO_CHOICE = /^(no|not) (answer|answered|response|selection|selected)$/;

// The numbers of a text, also "45k" and "45,000".
const NUMBER = /\d{1,3}(?:[.,\u00a0\u202f' ]\d{3})+(?!\d)|\d+(?:\.\d+)?/g;
function numbersIn(said) {
  const all = [...String(said ?? '').matchAll(NUMBER)].map(({ 0: text, index }) => ({
    n: Number(/^\d{1,3}([.,\u00a0\u202f' ]\d{3})+$/.test(text) ? text.replace(/\D/g, '') : text), k: /^\s?k\b/i.test(said.slice(index + text.length)),
  }));
  // "40-50k" means both.
  return all.map(({ n, k }) => (k || (all.at(-1).k && n < all.at(-1).n) ? n * 1000 : n));
}
// Whether an option such as "$40,000 - $50,000", "5+" or "Under 2" holds a number: null when
// it names none.
function holds(option, n) {
  const all = numbersIn(option);
  if (!all.length) return null;
  if (all.length > 2) return false;
  if (all.length === 2) return all[0] <= n && n <= all[1];
  if (/\b(or|and) (more|above|over|greater|up|older)\b|\bat least\b|\bminimum\b|\d\s?k?\s?\+/i.test(option)) return n >= all[0];
  if (/\b(or|and) (less|below|under|fewer|younger)\b|\bup to\b|\bat most\b|\bmaximum\b/i.test(option)) return n <= all[0];
  if (/\b(more|greater|higher|older|over|above)\b/i.test(option)) return n > all[0];
  if (/\b(less|fewer|lower|younger|under|below)\b/i.test(option)) return n < all[0];
  return n === all[0];
}
// A saved answer that is one number, with a word or two behind it at most.
const numeric = (said) => (/^\W*\d[\d.,'\s]*k?\+?(\s*[a-z/]+){0,3}\W*$/i.test(said) && numbersIn(said).length === 1 ? numbersIn(said)[0] : null);

const PERIODS = { hour: /\b(hour(s|ly)?|hr)\b/, day: /\b(day|days|daily)\b/, week: /\bweek(s|ly)?\b/, month: /\bmonth(s|ly)?\b/, year: /\b(years?|yearly|annual(ly)?|annum)\b/ };
// "Salary (or hourly rate)" names the year too.
const OR_SALARY = /(?<!(hourly|daily|weekly|monthly) )\bsalary\W+or\b|\bor\W+salary\b/;
const periodsIn = (said) => { const text = plain(said); return Object.keys(PERIODS).filter((one) => PERIODS[one].test(text) || (one === 'year' && OR_SALARY.test(text))); };

const PAY = /\b(salar\w+|pay|paid|compensat\w+|wages?|rates?|earn\w*|income|remunerat\w+|currency)\b/i;
const CURRENCIES = Intl.supportedValuesOf('currency');
const currencyName = new Intl.DisplayNames(['en'], { type: 'currency', fallback: 'none' });
const symbolOf = (code) => new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(1).find(({ type }) => type === 'currency').value;
const SIGNS = /[$\u00a3\u00a5\u20a0-\u20cf]/g;
// The currencies a text can mean, or null when it names none.
function currenciesIn(said) {
  const text = String(said ?? '');
  const named = CURRENCIES.filter((code) => new RegExp(`\\b${code}\\b`).test(text) || plain(text).startsWith(plain(currencyName.of(code) ?? '\n')));
  if (named.length) return named;
  const signs = text.match(SIGNS);
  return signs && CURRENCIES.filter((code) => signs.includes(symbolOf(code)));
}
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

// What depends on who asks, or on another question of the form.
const FOR_THEM = /\b(us|we|our|ours|here)\b|\b(this|the|your) (new |current )?(company|employer|organi[sz]ation|firm|business|team|role|position|job|opportunity|opening|vacancy|posting|industry)\b/;
const FOR_FORM = /\b(above|below|previous|preceding|following|earlier|last) (question|answer|statement|response)s?\b|\b(question|answer|statement)s? (above|below)\b/;
export const dependsOn = (question, employer) => {
  // "US" is no "us".
  const text = plain(String(question ?? '').replace(/\b(US|U\.S\.)(?=\W|$)/g, ' '));
  return FOR_FORM.test(text) ? 'form' : FOR_THEM.test(text) || (employer && text.includes(plain(employer))) ? 'employer' : '';
};

// Whether yes and no trade places between a question that was answered and this one.
export const opposed = (saved, question, choices) => Boolean(polar(saved.value)) && choices.some(polar) && (turned(saved.question) !== turned(question) || (TELLS_HOW.test(plain(question)) && !same(saved.question, question)));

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
  let sure = option !== undefined && same(option, value);

  const topic = same(question, asked.question) || field === asked.meaning;
  const [pay, currency, period, basis] = field.split('/');
  if (pay === 'salaryExpectation') {
    if (!currency || !period || pay === currency || currency === 'unknown') return other('its currency or period is not known');
    if (asked.meaning !== 'salaryExpectation' && !PAY.test(all)) return other('it is about pay');
    const given = asked.currency ? [asked.currency] : currenciesIn(option) ?? currenciesIn(asked.question) ?? currenciesIn(asked.choices.join(' '));
    if (given && !given.includes(currency)) return other('that is another currency');
    const exact = given?.length === 1;
    if (!exact && !spentIn(currency, asked.jurisdiction)) return other('the form does not say its currency, and the job is in another country');
    const within = periodsIn(option);
    const periods = within.length ? within : asked.period ? [asked.period] : periodsIn(asked.question);
    if (periods.length && !periods.includes(period)) return other('that is for another period');
    if ((asked.basis && basis && asked.basis !== basis) || (basis === 'base' && /\b(total|overall) (comp\w*|pay|cash|rewards?|package)\b|\bOTE\b|\bon[- ]target\b/i.test(asked.question))) return other('that is not the same part of the pay');
    if (option !== undefined && !numbersIn(option).length) sure = (exact && currenciesIn(option) !== null) || within.length === 1;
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
    if (n === null && !sure && pay !== 'salaryExpectation' && numbersIn(option).length) return other('the numbers cannot be compared');
  } else if (polar(value) && OPEN.test(asksIn(asked.question).trim())) return other('the question asks for more than yes or no');

  const [was, now] = [polar(value), option === undefined ? '' : polar(option)];
  if (was || now) {
    if (turned(question) !== turned(asked.question)) return other('the question is the other way round');
    if (TELLS_HOW.test(plain(asked.question))) return other('the form says how to answer');
    if (was && now && was !== now) return other('that is the opposite');
    if (now === 'no' && !was && !turned(value)) return other('the saved answer says that there is one');
    // "I do not" beside a saved yes, and "I do" beside a saved no.
    if (was && option !== undefined && !now && turned(option) !== (was === 'no') && !/^(n\/?a|not applicable)$/.test(plain(option))) return other('that option may say the opposite');
    const numbers = numbersIn(`${question} ${value}`);
    if (numbersIn(asked.question).some((one) => !numbers.includes(one))) return other('the question names another number');
    sure = Boolean(was && now) && topic;
  }
  const places = countriesIn(`${question} ${value}`);
  if (countriesIn(asked.question).some((one) => !places.includes(one)) && (was || now)) return other('the question names another country');
  if (isLegal(asked.meaning, asked.question, question) || ELIGIBLE.test(field)) sure &&= topic;
  return { is: sure ? 'same' : 'unsure' };
}

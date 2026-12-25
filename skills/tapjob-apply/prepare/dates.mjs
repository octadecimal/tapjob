// Dates as people write them and as forms take them. A date is used only when it
// is whole and can be read in one way.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthOf = (said) => {
  const word = said.toLowerCase().replace(/\.$/, '');
  return word.length < 3 ? 0 : MONTHS.findIndex((one) => one === word || one.slice(0, 3) === word || (word === 'sept' && one === 'september')) + 1;
};
const real = ({ y = 2000, m, d = 1 }) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const NAME = '([a-z]{3,9}\\.?)';
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?';

// { y, m, d }, less what is not said, or null. One in numbers that has two readings
// comes with both in `either`.
export function readDate(said) {
  const text = String(said ?? '').trim().replace(/\s+/g, ' ').replace(/^(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?,? /i, '').replace(/^(on|from|by) /i, '');
  const number = (one) => (one === undefined ? undefined : Number(one));
  const kept = (date) => (real(date) ? Object.fromEntries(Object.entries(date).filter(([, value]) => value !== undefined)) : null);
  let found = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2})(?:T[\d:.]+Z?)?)?$/.exec(text);
  if (found) return kept({ y: +found[1], m: +found[2], d: number(found[3]) });
  found = new RegExp(`^${NAME} ${DAY}(?:,? (\\d{4}))?$`, 'i').exec(text);
  if (found) return kept({ y: number(found[3]), m: monthOf(found[1]), d: +found[2] });
  found = new RegExp(`^${DAY}(?: of)?[ -]${NAME}(?:,?[ -](\\d{4}))?$`, 'i').exec(text);
  if (found) return kept({ y: number(found[3]), m: monthOf(found[2]), d: +found[1] });
  found = new RegExp(`^${NAME},? (\\d{4})$`, 'i').exec(text);
  if (found) return kept({ y: +found[2], m: monthOf(found[1]) });
  found = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (found) {
    const [y, a, b] = [+found[4], +found[1], +found[3]];
    const ways = [{ y, m: a, d: b }, { y, m: b, d: a }].filter(real);
    if (ways.length < 2 || a === b) return ways[0] ?? null;
    return found[2] === '.' ? { y, m: b, d: a } : { either: ways };
  }
  found = /^(\d{1,2})\/(\d{4})$/.exec(text);
  return found ? kept({ y: +found[2], m: +found[1] }) : null;
}
export const wholeDate = (date, kind = 'date') => Boolean(date?.y && date.m && (date.d || kind === 'month'));
const same = (a, b) => a.y === b.y && a.m === b.m && a.d === b.d;
// Whether what a control shows is that date, in any way of writing it. One in numbers
// with two readings is none, unless the pattern of the control says which part is which,
// or the form made it of that date when it was `typed` in words.
export const showsDate = (shown, value, { pattern = '', typed = '' } = {}) => {
  const [now, wanted] = [readDate(shown), readDate(value)];
  if (!wholeDate(wanted) || !now) return false;
  const order = /^(mm|dd)\W+(mm|dd)\W+yyyy$/i.exec(pattern);
  if (now.either && !order) return Boolean(readDate(typed) && !readDate(typed).either) && same(readDate(typed), wanted) && now.either.some((one) => same(one, wanted));
  return same(now.either ? now.either[/^mm/i.test(pattern) ? 0 : 1] : now, wanted);
};

// Whether a form made a whole date of one that was given without its year.
export const addsYear = (shown, value) => {
  const [now, given] = [readDate(shown), readDate(value)];
  return Boolean(now && given?.m && given.d && !given.y) && (now.either ?? [now]).some((one) => one.y && one.m === given.m && one.d === given.d);
};

// How a control wants a date: a native one by its type, a text box by the pattern
// it shows, or one part of it: one of several `together`, or a list of months, days or
// years. Null when it takes any text.
const PATTERN = /\b(mm|dd|yyyy|yy)([/.\- ]+)(mm|dd|yyyy|yy)(?:\2(mm|dd|yyyy|yy))?\b/i;
export const patternOf = (f) => PATTERN.exec(f.format ?? '')?.[0] ?? PATTERN.exec(f.label ?? '')?.[0];
const PART = [['month', /\b(month|mm)$/i], ['day', /\b(day|dd)$/i], ['year', /\b(year|yyyy)$/i]];
export function dateKind(f, together = false) {
  if (f.type === 'date' || f.type === 'month') return { kind: f.type };
  if (['checkbox', 'radio', 'file'].includes(f.type)) return null;
  const pattern = patternOf(f);
  if (pattern && f.type !== 'select') return { kind: /dd/i.test(pattern) ? 'date' : 'month', pattern };
  const label = String(f.label ?? '').replace(/[*:\s]+$/, '');
  const part = PART.find(([, words]) => words.test(label))?.[0];
  const listed = f.options?.length > 1 && f.options.every((one) => (part === 'month' && monthOf(/\p{L}+/u.exec(one)?.[0] ?? '') > 0) || /^\s*\d+(st|nd|rd|th)?\s*$/i.test(one));
  return part && (together || listed) ? { kind: 'part', part } : null;
}

const two = (n) => String(n).padStart(2, '0');
// The text or option for a whole date, or undefined when the control has none.
export function writeDate({ y, m, d }, { kind, part, pattern }, f) {
  if (pattern) return pattern.replace(/yyyy|yy/i, (one) => (one.length === 2 ? two(y % 100) : y)).replace(/mm/i, two(m)).replace(/dd/i, two(d));
  if (kind !== 'part') return kind === 'month' ? `${y}-${two(m)}` : `${y}-${two(m)}-${two(d)}`;
  const value = { month: m, day: d, year: y }[part];
  if (!f.options) return part === 'year' ? (f.maxLength === 2 ? two(y % 100) : String(y)) : two(value);
  const says = (option) => {
    const text = option.trim();
    if (part === 'month' && monthOf(/\p{L}+/u.exec(text)?.[0] ?? '') === m) return true;
    return Number(/^\d+(?=(st|nd|rd|th)?$)/i.exec(text)?.[0] ?? NaN) === value;
  };
  const fits = f.options.filter(says);
  return fits.length === 1 ? fits[0] : undefined;
}
export const inWords = ({ y, m, d }) => `${MONTHS[m - 1].replace(/^./, (one) => one.toUpperCase())} ${d}, ${y}`;

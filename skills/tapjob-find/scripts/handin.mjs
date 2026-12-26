// What the agent hands to `plan`, made whole before the Sheet is looked at. A posting from
// an employer's own list comes as its `ref`, and its facts from what lists.mjs kept.
// Everything that is wrong is named in one answer. The rest is kept in the run's record
// (kept.mjs) until it is put right, so only the corrections are typed again. What became of a
// posting counts once the Sheet shows it.
import { canonicalUrl } from '../../shared/lib/history.mjs';
import { isDate, isTime } from '../../shared/lib/values.mjs';
import { payFaults, wordFaults, unread, FITS, WIDTHS } from './leads.mjs';
import { changeLists, changeSearch, dropLists, listsOf, searchOf } from './kept.mjs';
import { byRef, firstOf, freshOf, hiddenIn, isOut, isRead, isRef, isShown, knownOf, lineOf, linesOf, listedPosting, notShown, readSaved, undecided } from './lists.mjs';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const text = (v, most = 80) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, most) : '');
const has = (v) => typeof v === 'string' && /[\p{L}\p{N}]/u.test(v);
const sameRef = (a, b) => isRef(a) && isRef(b) && a.trim().toLowerCase() === b.trim().toLowerCase();
export const sourceName = (v) => (typeof v === 'string' ? v : '').trim().slice(0, 500).replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const passOf = (pass) => `Pass ${pass?.pass} of ${sourceName(pass?.source)}`;

// Kept this long for a correction. Later the person's own words may have changed.
const KEPT_MINUTES = 30;
const MOST_NAMED = 40;
const isEnough = (v) => Number.isInteger(v) && v >= 1;
const isDay = (v) => isDate(v) || isTime(v);

// ---- With what is kept ----

// The same posting: by its `ref`, or else by its address or its employer's number for it.
const isSame = (a, b) => (a?.ref !== undefined || b?.ref !== undefined ? sameRef(a?.ref, b?.ref)
  : (has(a?.url) && has(b?.url) && canonicalUrl(a.url) === canonicalUrl(b.url)) || (has(a?.postingId) && a.postingId === b?.postingId && text(a.employer) === text(b?.employer)));

// What is sent again takes the place of what was there: `leftOut` as a whole, a candidate or
// a pass by what names it. `corrected` changes only what it says of a candidate. Of a pass
// that is sent again its time and its end hold no more: they are said again or left out.
export function merged(saved, given) {
  const { corrected, drop, candidates: whole, ...all } = given;
  const rest = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined && value !== null));
  const faults = [];
  const before = list(saved.candidates).map((lead) => (isObject(lead) ? { ...lead } : lead));
  const candidates = [...before];
  const find = (one) => (one?.ref !== undefined ? before.find((lead) => sameRef(lead?.ref, one.ref)) : Number.isInteger(one?.candidate) ? before[one.candidate - 1] : undefined);
  for (const one of list(corrected)) {
    const lead = find(one);
    const { candidate, ...changes } = isObject(one) ? one : {};
    if (isObject(lead)) Object.assign(lead, changes);
    // One more that fits, with everything it needs.
    else if (isObject(one) && candidate === undefined) candidates.push(changes);
    else faults.push(`\`corrected\`: no candidate ${candidate ?? '(without `ref` or `candidate`)'} was handed in.`);
  }
  const gone = new Set();
  const undone = [];
  for (const one of list(drop)) {
    const lead = isObject(one) ? find(one) : find(isRef(one) ? { ref: one } : { candidate: one });
    if (lead) gone.add(lead);
    else if (isObject(one) && list(saved.passes).some((pass) => passOf(pass) === passOf(one))) undone.push(passOf(one));
    else faults.push(`\`drop\`: ${isObject(one) ? passOf(one) : text(String(one), 20)} was not handed in.`);
  }
  for (const one of list(whole)) {
    const at = candidates.findIndex((lead) => isSame(lead, one));
    if (at < 0) candidates.push(one);
    else candidates[at] = one;
  }
  const passes = list(saved.passes).filter((pass) => !undone.includes(passOf(pass))).map((pass) => ({ ...pass }));
  for (const pass of list(given.passes)) {
    const known = passes.find((one) => passOf(one) === passOf(pass));
    if (known) {
      for (const what of ['searchedAt', 'exhausted']) delete known[what];
      Object.assign(known, pass);
    } else passes.push(pass);
  }
  return {
    faults, input: {
      ...saved, ...rest, passes, candidates: saved.candidates || candidates.length || Array.isArray(whole) ? candidates.filter((lead) => !gone.has(lead)) : undefined,
      ...((saved.history || given.history) && { history: { ...saved.history, ...given.history } }),
    },
  };
}

// ---- One candidate ----

// Pay that only the text states is typed, so its figures have to be in that text.
function figuresIn(words) {
  const found = new Set();
  for (const [, digits, k] of words.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi)) {
    const value = Number(digits.replace(/,/g, ''));
    found.add(value);
    if (k) found.add(value * 1000);
  }
  return found;
}
// The line of a posting that says what it pays, when its list does not. Sums for something
// else, such as an allowance or what the employer raised, are none.
const PAID = /salary|\bpay\b|\bpays\b|compensation|\bwages?\b|\brate\b|\bearn|\bOTE\b|hourly|annual|(?:per|an?|\/)\s?(?:hour|hr|year|yr|month|week|day)\b/i;
const NO_PAY = /stipend|raised|funding|allowance|reimburs|budget|valuation|revenue|book of business/i;
// Beside one sum alone, these say that it is that sum. Beside a range they only come with it.
const NO_SUM = /bonus|insurance|million|billion|401|referral|equity|benefit|discount|customers|savings|[$€£]\s?\d[\d.,]*\s?(?:m|b|mm|bn)\b/i;
const SUM = '(?:[$€£]|\\b(?:USD|CAD|AUD|EUR|GBP)\\s?)\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s?(k\\b)?';
const RANGE = new RegExp(`${SUM}(?:\\s?(?:/|per |an? )\\w+| ?(?:USD|CAD|AUD))?\\s*(?:-|–|—|to|and)\\s*(?:up to )?(?:${SUM}|(\\d[\\d,]*(?:\\.\\d+)?)\\s?(k\\b)?)`, 'i');
// A line that is a range and nothing else, or that ends in a range with its currency named.
const ONLY = new RegExp(`^\\W*${RANGE.source}\\s*(?:USD|CAD|AUD|EUR|GBP)?\\W*$|: ?${RANGE.source}\\s*(?:USD|CAD|AUD|EUR|GBP)\\W*$`, 'i');
// A range with its currency behind it.
const BEHIND = /(?<![$€£\d.,]\s?)\b(\d[\d,.]*k?\s*(?:-|–|—|to)\s*\d[\d,.]*k?)\s*(USD|CAD|AUD|EUR|GBP)\b/gi;
function payLine(words) {
  for (const said of words.split(/\n|(?<=[a-z)][.!])\s/)) {
    const line = said.replace(BEHIND, '$2 $1');
    // Between the pay of an hour and that of a month there is only that of a day or a week.
    const isLong = (sum) => sum <= 1_000_000 && (sum >= 1000 || (sum > 250 && /\b(?:day|daily|week|weekly)\b/i.test(line)));
    const sums = [...line.matchAll(new RegExp(SUM, 'gi'))].map(([, digits, k]) => Number(digits.replace(/,/g, '')) * (k ? 1000 : 1));
    if (!sums.some((sum) => isLong(sum) || (sum >= 2 && sum <= 250)) || NO_PAY.test(line)) continue;
    const isRange = RANGE.test(line);
    if (ONLY.test(line) || (PAID.test(line) && (isRange || (!NO_SUM.test(line) && (sums.some(isLong) || /hour|\bhr\b|^\W*(pay|rate|wage|compensation)/i.test(line)))))) return said.trim().slice(0, 160);
  }
  return '';
}
// Hours of a day that are fewer than a full one, such as "12:00 PM to 6:00 PM".
function shortShift(words) {
  for (const [whole, h1, m1 = '0', half1, h2, m2 = '0', half2] of words.matchAll(/\b(\d{1,2})(?::(\d\d))?\s*([ap])?\.?m?\.?\s*(?:-|–|—|to|until|till)\s*(\d{1,2})(?::(\d\d))?\s*([ap])\.?m\b/gi)) {
    if (Number(h1) > 12 || Number(h2) > 12) continue;
    const at = (h, m, half) => (Number(h) % 12) + Number(m) / 60 + (/p/i.test(half) ? 12 : 0);
    const long = (at(h2, m2, half2) - at(h1, m1, half1 ?? half2) + 24) % 24;
    if (long >= 3 && long < 7.5) return whole.trim();
  }
  return '';
}

// What it pays: as the list has it, and only what the list lacks as it was typed.
function payOf(typed, row) {
  const faults = [];
  const given = isObject(typed) ? typed : {};
  const own = Object.fromEntries(Object.entries(row.pay ?? {}).filter(([, value]) => !['', null, undefined].includes(value)));
  const figures = figuresIn(row.text);
  const wrong = ['min', 'max'].filter((what) => own[what] === undefined).map((what) => given[what]).filter((n) => Number.isFinite(n) && !figures.has(n));
  if (wrong.length) faults.push(`\`pay\`: ${wrong.join(' and ')} is not in the posting. Give the figures as posted, or \`"pay": "none"\``);
  const line = !row.pay && typed === undefined ? payLine(row.text) : '';
  if (line) faults.push(`\`pay\`: the posting says “${line}”. Give it, or \`"pay": "none"\` if that is not what the job pays`);
  const type = /part/i.test(row.type) ? 'part' : /full/i.test(row.type) ? 'full' : undefined;
  const pay = { ...given, ...own, ...((given.hours ?? type) !== undefined && { hours: given.hours ?? type }) };
  const paid = [pay.min, pay.max].some(Number.isFinite);
  const shift = paid && pay.period === 'hour' && !Number.isFinite(pay.hours) ? shortShift(row.text) : '';
  if (shift) faults.push(`\`pay\`: the posting says “${shift}”. Give \`hours\`, the number of hours a week its shifts come to, or 40 if that is no shift`);
  return { faults, pay: paid ? pay : undefined };
}

// The candidate with what the list says of it, and what is wrong in it.
function fromList(lead, file, now) {
  const { row, from, key, where, fault } = listedPosting(file, lead.ref, now);
  if (fault) return { lead: { ...lead, employer: from?.employer ?? lead.employer, title: row?.title }, row, faults: [fault] };
  const { faults, pay } = payOf(lead.pay, row);
  if (from.unnamed && !has(lead.employer)) faults.push(`needs \`employer\`: its list says only \`${key.slice(key.indexOf('/') + 1)}\``);
  if (!['yes', 'near', 'no'].includes(lead.titleMatch)) faults.push('needs `titleMatch`: `yes`, `near` or `no`');
  if (!['yes', 'no', 'unknown'].includes(lead.locationMatch)) faults.push('needs `locationMatch`: `yes`, `no` or `unknown`');
  const out = lead.titleMatch === 'no' || lead.locationMatch === 'no';
  if (!out && !FITS.includes(lead.fit)) faults.push(`needs \`fit\`: ${FITS.map((fit) => `\`${fit}\``).join(', ')}`);
  const left = out ? [] : unread(lead);
  if (left.length) faults.push(`\`requirements\` says nothing of ${left.map((name) => `\`${name}\``).join(', ')}. Give what it asks, or \`"rest": "none"\``);
  const { postedAt: _, sender: __, thread: ___, lookedUp: ____, pay: _____, ...judged } = lead;
  return {
    faults, row, lead: {
      ...judged, sourceKind: 'careers', employer: from.unnamed ? lead.employer : from.employer, title: row.title, location: where, postingId: row.id, url: row.url, aliases: [],
      checkedAt: from.readAt, ...(row.posted && { postedAt: row.posted }), destination: { trusted: true, open: true }, openSign: 'it is on the employer’s own list today', ...(pay && { pay }),
    },
  };
}

// Where a candidate or a pass has no source or number of its own: of the one pass it can be.
function withPass(lead, passes) {
  const [only, ...others] = passes.filter((pass) => !['alerts', 'thread'].includes(sourceName(pass?.source)) && (lead.source === undefined || sourceName(lead.source) === sourceName(pass?.source)));
  return only && !others.length ? { ...lead, source: lead.source ?? only.source, pass: lead.pass ?? only.pass } : lead;
}

// ---- What is left out ----

// Each says how many and why, in one line for the person. A `ref` stands for the whole line it
// was shown in: the same job in its other places is left out with it.
// One that says something else since it was shown is not among them: nobody judged that yet.
const isSeen = (row) => !row.shown || isShown(row);
function leaving(entries, file, lines) {
  const faults = [];
  const rows = new Map();
  const told = [];
  for (const one of list(entries)) {
    const why = text(one?.why, 120);
    if (!has(why)) {
      faults.push('`leftOut`: each needs its `why`, in a few words for the person.');
      continue;
    }
    if (Array.isArray(one.refs)) {
      for (const ref of one.refs) {
        const { row } = byRef(file, ref) ?? {};
        if (row && !row.gone && !isShown(row)) faults.push(`\`leftOut\`: ${row.ref} says something else than when it was shown. Read it with \`lists.mjs postings\` first, then judge it.`);
        else if (row) for (const other of [row, ...(lineOf(lines, row)?.open ?? []).filter(isSeen)]) rows.set(other, { why, own: other === row || rows.get(other)?.own });
        else faults.push(`\`leftOut\`: ${text(String(ref), 20)} is no \`ref\` of this run.`);
      }
    } else if ([one.list].flat().some(has)) {
      for (const name of [one.list].flat().map((key) => text(key))) {
        if (!file.lists[name]) faults.push(`\`leftOut\`: \`${name}\` was not read in this run. Give \`list\` as \`read\` showed it.`);
        else for (const row of lines.filter(({ key }) => key === name).flatMap(({ open }) => open).filter(isSeen)) if (!rows.has(row)) rows.set(row, { why });
      }
    } else if (Number.isInteger(one.jobs) && one.jobs > 0 && has(one.at)) told.push({ why, jobs: one.jobs, at: text(one.at) });
    else faults.push('`leftOut` takes `refs`, or a `list` as `read` showed it, or for what no list showed how many `jobs` and `at` which place.');
  }
  return { faults, rows, told };
}

// ---- All of it ----

// What the last `plan` settled and the Sheet does not show yet. Until then it is open.
function pendingOf(search) {
  const sent = new Set(list(search?.sent?.rows).map(([key, id, self]) => `${key} ${id} ${self}`));
  return (key, row) => sent.has(`${key} ${row.id} ${row.self}`);
}
// Shown, and neither handed in nor left out.
function unmentioned(file, search, { handed = new Map(), rows = new Map(), waiting = false } = {}) {
  const pending = waiting ? pendingOf(search) : () => false;
  const isDone = (key, row) => handed.has(row) || rows.has(row) || pending(key, row);
  return undecided(linesOf(file, knownOf(search))).map((line) => ({ ...line, open: line.open.filter((row) => !isDone(line.key, row)) })).filter(({ posts, open }) => open.length
    // One place that fits stands for the job in the others.
    && !posts.some(({ row }) => handed.has(row) && handed.get(row)?.locationMatch !== 'no'));
}
const askUnmentioned = (lines) => `${lines.length} shown to you and not mentioned: ${lines.slice(0, MOST_NAMED).map((line) => { const row = firstOf(line); return `${row.ref} ${line.from.employer}, ${text(row.title, 60)}`; }).join('; ')}${lines.length > MOST_NAMED ? `; ${lines.length - MOST_NAMED} more, which \`lists.mjs open\` names` : ''}. Hand in each that fits, with \`titleMatch\` \`near\` when only its title is another, and name the others in \`leftOut\` with why.`;

// given: what `plan` was given. Answers { input, faults, missing?, mine }: `mine` when the
// record of this run is here. Nothing of the Sheet is needed for it.
export function prepare(given, { root, session, now }) {
  // Without its number, which a shortened conversation may have lost, it is the one under way.
  const search = searchOf(root, session, given?.runId || undefined);
  const run = search?.run;
  const mine = Boolean(search && !search.over);
  let input = { ...given };
  let faults = [];
  const kept = mine && search.plan && Date.parse(now) - Date.parse(search.plan.at) < KEPT_MINUTES * 60000 ? search.plan.input : null;
  if (given.corrected !== undefined && !Array.isArray(given.corrected)) return { mine, keeps: Boolean(kept), input, faults: ['`corrected` is a list of the candidates that change, each with its `ref` or `candidate`.'] };
  if (![undefined, null].includes(given.candidates) && !Array.isArray(given.candidates)) return { mine, keeps: Boolean(kept), input, faults: ['The leads could not be read: `candidates` is a list.'] };
  // Without `candidates` it goes with what was refused before it.
  const all = mine ? listsOf(root, run) : { asks: [], lists: {} };
  const goesOn = kept && (given.corrected !== undefined || !Array.isArray(given.candidates));
  if (goesOn) {
    ({ input, faults } = merged(kept, given));
    faults.push(...stale(search.plan.judged, given, input, all));
  }
  else if (given.corrected !== undefined) {
    return { mine, input, faults: [mine ? 'Nothing is kept to correct: the last `plan` was not refused, or that is over half an hour ago. Hand in `candidates` and `passes` themselves, without `corrected`.' : 'Nothing is kept to correct. Hand in all `candidates` and `passes`.'] };
  }
  if (mine) {
    const { binding: _, accounts: __, file: ___, tabs: ____, read: _____, root: ______, now: _______, corrected: ________, drop: _________, ...typed } = input;
    // With what each posting said when it was judged.
    const refs = [...list(typed.candidates).map((lead) => lead?.ref), ...list(typed.leftOut).flatMap((one) => list(one?.refs))].filter(isRef).map((ref) => ref.trim().toLowerCase());
    const same = new Map(goesOn ? search.plan.judged : []);
    const sent = sentIn(given);
    const judged = [...new Set(refs)].map((ref) => { const { row } = byRef(all, ref) ?? {}; return [ref, goesOn && !sent.has(ref) && same.has(ref) ? same.get(ref) : row && isRead(row) ? row.self : row && isShown(row) ? `${row.self} unread` : '']; });
    // What is refused below and may be left out is not kept.
    const keep = structuredClone(typed);
    if (!isEnough(keep.enough)) delete keep.enough;
    for (const lead of list(keep.candidates)) if (isObject(lead) && !isDay(lead.postedAt)) delete lead.postedAt;
    changeSearch(root, session, run, (one) => { one.plan = { at: now, input: keep, judged }; });
    for (const what of ['width', 'sources', 'enough']) if (input[what] === undefined && search[what] !== undefined) input[what] = search[what];
  }
  const keeps = mine;
  if (!Array.isArray(input.candidates) || input.width === undefined || input.sources === undefined) return { mine, keeps, input, faults };

  if (!WIDTHS.includes(input.width)) faults.push('Choose a width: everything, mustHaves or best.');
  if (![undefined, null].includes(input.enough) && !isEnough(input.enough)) faults.push('`enough` is the number of jobs the person asked for. Leave it out when they named none.');
  const missing = [];
  const sources = list(input.sources).map(sourceName).filter(Boolean);
  // In the run's own record the time is known: it was searched since this search began.
  const passes = list(input.passes).map((pass) => (mine && isObject(pass) && ['', null, undefined].includes(pass.searchedAt) ? { ...pass, searchedAt: now } : pass));
  if (Array.isArray(input.passes)) input.passes = passes;
  const named = passes.map(passOf);
  for (const twice of new Set(named.filter((name, i) => named.indexOf(name) !== i))) faults.push(`${twice} was given twice. One pass over a source is one entry: put its searches together in one \`query\` list.`);
  passes.forEach((pass, i) => {
    if (!isObject(pass) || !sources.includes(sourceName(pass.source)) || !Number.isInteger(pass.pass) || pass.pass < 1) faults.push('Each pass needs a number and one of the planned sources.');
    else if ([undefined, null, ''].includes(pass.searchedAt)) {
      missing.push(`passes.${i}.searchedAt`);
      faults.push(`${passOf(pass)} misses \`passes.${i}.searchedAt\`: the time it was searched, such as \`2026-12-23T22:30:00Z\`.`);
    } else if (!isTime(pass.searchedAt) || Date.parse(pass.searchedAt) > Date.parse(now) + 60000) faults.push(`${passOf(pass)} needs \`searchedAt\`, the time it was searched, such as \`2026-12-23T22:30:00Z\`.`);
    else if (mine && Date.parse(pass.searchedAt) < Date.parse(search.started)) faults.push(`${passOf(pass)}: \`searchedAt\` is before this search began, at ${search.started}. Leave it out if you made that search in this run, and else make it again.`);
  });

  const file = freshOf(all, now);
  const lines = linesOf(file, knownOf(search));
  const at = new Map(lines.flatMap(({ posts }) => posts.map(({ row }) => [canonicalUrl(row.url), row])));
  const handed = new Map();
  let lost = false;
  const names = [];
  input.candidates = input.candidates.map((raw, i) => {
    const said = [];
    let lead = isObject(raw) ? withPass(raw, passes) : {};
    if (!isObject(raw)) said.push('is not a candidate');
    const { ref } = lead;
    const typed = payFaults(lead.pay);
    said.push(...typed);
    if (ref !== undefined) {
      const { lead: whole, faults: wrong, row } = fromList(lead, all, now);
      if (row && handed.has(row)) wrong.push('was handed in twice');
      if (row) handed.set(row, whole);
      lead = whole;
      said.push(...wrong);
    } else {
      if (lead.pay === 'none') lead = { ...lead, pay: undefined };
      // Typed, a posting of a list is that posting still.
      const row = lead.destination?.open !== false && has(lead.url) && at.get(canonicalUrl(lead.url));
      if (row && !handed.has(row)) handed.set(row, lead);
    }
    if (passes.length && !(sources.includes(sourceName(lead.source)) && Number.isInteger(lead.pass) && lead.pass >= 1)) lost = true;
    said.push(...wordFaults(lead));
    if (lead.postedAt !== undefined && !isDay(lead.postedAt)) said.push('`postedAt` is a date such as `2026-12-01`. Leave it out when the posting shows none');
    const name = [ref ?? (mine ? `candidate ${i + 1}` : ''), [text(lead.employer), text(lead.title)].filter(Boolean).join(' · ') || (ref ? '' : 'A lead')].filter(Boolean).join(' · ');
    names.push(name);
    if (said.length) faults.push(`${name}: ${said.join('; ')}.`);
    return lead;
  });
  // An uncounted job would make its pass look empty and end the search early.
  if (lost) faults.push('Each lead needs its source and pass, from the planned sources.');

  // One job in several places is one row in the Sheet, by the one place that is handed in.
  // The others stay postings of their own: what becomes of that one is not said of them.
  for (const { posts } of lines) {
    const fits = posts.map(({ row }) => row).filter((row) => handed.has(row) && handed.get(row).locationMatch !== 'no');
    if (fits.length > 1) faults.push(`${fits.map(({ ref, url }) => ref ?? url).join(' and ')} are one job in several places. Hand in only the one whose place fits best, and \`drop\` the others.`);
  }

  const { faults: unclear, rows, told } = leaving(input.leftOut, file, lines);
  for (const [row, { own }] of rows) {
    if (!handed.has(row)) continue;
    if (own) unclear.push(`\`leftOut\`: ${row.ref} is handed in too. Say one of the two.`);
    rows.delete(row);
  }
  faults.push(...unclear);
  const open = unmentioned(file, search, { handed, rows, waiting: true });
  if (open.length) faults.push(askUnmentioned(open));

  // Which postings this settles, as they are now, once the Sheet shows it.
  const keyOf = new Map(Object.entries(file.lists).flatMap(([key, from]) => from.rows.map((row) => [row, key])));
  const mark = (row) => [keyOf.get(row), row.id, row.self];
  const covered = lines.flatMap((line) => (line.posts.some(({ row }) => handed.has(row) && handed.get(row).locationMatch !== 'no') ? line.open : []));
  return {
    mine, keeps, input, faults, missing, done: {
      rows: [...new Set([...handed.keys(), ...covered, ...rows.keys()])].filter((row) => keyOf.has(row)).map(mark), outs: [...rows].filter(([row]) => keyOf.has(row)).map(([row, { why }]) => [...mark(row), why]), told, passes: named,
      urls: [...handed.values()].filter(({ ref }) => ref).map(({ url }) => url), employers: [...handed].filter(([row]) => file.lists[keyOf.get(row)]?.unnamed).map(([row, { employer }]) => [keyOf.get(row), text(employer)]),
    },
  };
}
// Every `ref` that a call names itself.
const sentIn = (given) => new Set([...list(given.candidates), ...list(given.corrected)].map((one) => one?.ref).concat(list(given.leftOut).flatMap((one) => list(one?.refs))).filter(isRef).map((ref) => ref.trim().toLowerCase()));
// What was said of a posting before it was read, or before it changed, does not hold for it now.
function stale(judged, given, input, file) {
  const was = new Map(list(judged));
  const sent = sentIn(given);
  const old = (ref, isJob) => {
    const name = String(ref).trim().toLowerCase();
    const { row } = byRef(file, name) ?? {};
    if (!row || row.gone || sent.has(name) || !was.has(name)) return false;
    return isJob ? isRead(row) && was.get(name) !== row.self : isShown(row) && was.get(name).split(' ')[0] !== row.self;
  };
  const refs = [...list(input.candidates).map((lead) => lead?.ref).filter((ref) => isRef(ref) && old(ref, true)), ...list(input.leftOut).flatMap((one) => list(one?.refs)).filter((ref) => isRef(ref) && old(ref, false))];
  return [...new Set(refs)].map((ref) => `${ref}: it was judged before it was read as it is now. Say again in \`corrected\` what you found in it, or name it in \`leftOut\`.`);
}
// Once the Sheet was read: what it does not show after all is open again, and is named too.
// So is a job that it has already for another place, when what it says holds for them all.
export function openAfter(root, session, { done, candidates, now }) {
  const search = searchOf(root, session);
  if (!search || search.over || !done) return [];
  const file = readSaved(root, search.run, now);
  const marks = new Set(done.rows.map(([key, id, self]) => `${key} ${id} ${self}`));
  const known = knownOf(search);
  const links = new Map(list(candidates).filter((lead) => lead?.locationMatch !== 'no' && lead?.destination?.open !== false && has(lead?.url)).map((lead) => [canonicalUrl(lead.url), lead]));
  const again = linesOf(file, known).filter(({ isListed }) => isListed).flatMap(({ posts }) => posts.map(({ row }) => canonicalUrl(row.url))).filter((url) => links.has(url) && !known.has(url)).map((url) => links.get(url));
  const open = unmentioned(file, search).filter(({ key, open: rows }) => rows.some((row) => !marks.has(`${key} ${row.id} ${row.self}`)) && !rows.some((row) => marks.has(`${key} ${row.id} ${row.self}`)));
  return [...again.map((lead) => `${lead.ref ?? `candidate ${candidates.indexOf(lead) + 1}`}: the Sheet has this job already, for another of its places. \`drop\` it.`), ...(open.length ? [askUnmentioned(open)] : [])];
}

// The answer for what is wrong.
export const askedFor = (faults, keeps) => (faults.length === 1 ? faults[0] : `${faults.length} things to put right, all at once:\n${faults.map((fault) => `- ${fault}`).join('\n')}`)
  + (keeps ? '\nThe rest is kept and nothing is saved yet. Run `plan` again with only `{"corrected": [{"ref": "…", <what changes>}]}`, where a candidate without a `ref` goes by `{"candidate": <its number>}`, with `leftOut` whole or the `passes` that change, and `"drop": ["…"]` for one to take out, or `{"source": "…", "pass": 1}` for a pass.' : '');
export const ONLY_MISSING = ' The rest is kept: run `plan` again with `"corrected": []` and only what is missing.';

// ---- Once a pass is planned ----

// What the last `plan` hands to the Sheet, to be counted when the Sheet shows it. What was
// refused before it is put right now.
// saved: [[key, at]], the records of its passes.
export function settle(root, session, run, { done, input, saved, summary, now }) {
  const search = searchOf(root, session, run);
  if (!search || search.over) return {};
  changeSearch(root, session, run, (one) => {
    delete one.plan;
    for (const what of ['width', 'sources', 'enough']) if (input[what] !== undefined) one[what] = input[what];
    one.sent = { at: now, saved, ...done, summary };
  });
  const file = listsOf(root, run);
  const pending = pendingOf(searchOf(root, session, run));
  const notSeen = notShown(linesOf(file, knownOf(search))).filter(({ key, open }) => !open.every((row) => pending(key, row))).length;
  return { notSeen, bySystem: Object.fromEntries(Map.groupBy(Object.keys(file.lists), (key) => key.split('/')[0]).entries().map(([system, keys]) => [system, keys.length])) };
}

// What the Sheet says of each posting it has settled: [address, when it was checked, whether
// that is said of the job in every place]. One that closed, or whose place does not work for
// the person, says nothing of the same job elsewhere.
export const settledIn = (jobs) => jobs.filter((job) => job.listId || job.dismissed || job.verification === 'closed' || job.reason.startsWith('Removed: ')).flatMap((job) => {
  const whole = job.verification !== 'closed' && !/^Removed: (?:location\b|posting closed|you do not meet a requirement\b.*Does the location work for you\?)/.test(job.reason);
  return [...new Set([job.url, ...job.aliases].filter(Boolean).map(canonicalUrl))].map((url) => [url, job.checkedAt ?? '', whole]);
});

// With every read of the Sheet: what it has settled by now, and whether it shows what the last
// `plan` handed to it. Only then does that count for the report and the next pass.
export function prove(root, session, { jobs, profile }) {
  const search = searchOf(root, session);
  if (!search || search.over) return;
  const known = settledIn(jobs);
  const there = new Set(jobs.flatMap((job) => [job.url, ...job.aliases]).filter(Boolean).map(canonicalUrl));
  const { sent } = search;
  const isSaved = sent && sent.urls.every((url) => there.has(canonicalUrl(url)))
    && (sent.saved.length ? sent.saved.every(([key, at]) => profile[key]?.at === at) : Date.parse(profile.lock?.heartbeat) >= Date.parse(sent.at));
  if (isSaved && (sent.outs.length || sent.employers.length)) {
    const outs = new Map(sent.outs.map(([key, id, self, why]) => [`${key} ${id}`, { why, of: self }]));
    changeLists(root, search.run, ({ lists }) => {
      for (const [key, name] of sent.employers) if (lists[key]?.unnamed) Object.assign(lists[key], { employer: name, unnamed: undefined });
      for (const [key, from] of Object.entries(lists)) for (const row of from.rows) if (outs.has(`${key} ${row.id}`)) row.out = outs.get(`${key} ${row.id}`);
    });
  }
  changeSearch(root, session, search.run, (one) => {
    one.known = known;
    if (!isSaved || one.sent?.at !== sent.at) return;
    const { summary, told, passes } = sent;
    const before = one.summary ?? {};
    // By job: one that is planned again, or found out later, counts once.
    const joined = (name) => [...new Map([...list(before[name]), ...list(summary[name])].map((job) => [job.jobId, job])).values()];
    one.summary = { runId: one.run, listId: summary.listId ?? before.listId ?? null, width: summary.width, progress: summary.progress, removed: joined('removed'), held: joined('held'), ask: joined('ask'), at: sent.at };
    // The same pass planned again names what no list showed once more.
    const again = (old) => told.some(({ why, at }) => why === old.why && at === old.at) && old.passes.some((pass) => passes.includes(pass));
    one.told = [...list(one.told).filter((old) => !again(old)), ...told.map((line) => ({ ...line, passes }))];
    delete one.sent;
  });
}

// For the report: what the person was not offered, one line for each kind.
export function leftLines(root, session, run) {
  const search = searchOf(root, session, run);
  if (!search) return [];
  if (search.over) return list(search.leftOut);
  const file = listsOf(root, run);
  const lines = linesOf(file, knownOf(search));
  const kinds = new Map();
  const add = (why, jobs, example) => {
    const kind = kinds.get(why) ?? { why, jobs: 0, examples: [] };
    kind.jobs += jobs;
    if (example && !kind.examples.includes(example) && kind.examples.length < 3) kind.examples.push(example);
    kinds.set(why, kind);
  };
  for (const { from, posts, open, isListed } of lines) {
    const out = posts.map(({ row }) => row).find(isOut);
    if (out && !isListed && !open.length) add(out.out.why, 1, from.employer);
  }
  for (const { why, jobs, at } of list(search.told)) add(why, jobs, at);
  for (const { word, jobs, such } of Object.values(hiddenIn(file)).flat()) {
    const why = `the title has “${word}”`;
    add(why, jobs, kinds.has(why) ? '' : such);
  }
  for (const { from } of undecided(lines)) add('seen, and nothing was decided', 1, from.employer);
  for (const { from } of notShown(lines)) add('the title fits, not looked at yet', 1, from.employer);
  return [...kinds.values()];
}

// What the report needs stays, and the rest goes.
export function endSearch(root, session, run, stop) {
  const leftOut = leftLines(root, session, run);
  changeSearch(root, session, run, (search) => {
    Object.assign(search, { over: true, leftOut, ...(stop && { stop }) });
    for (const what of ['plan', 'sent', 'told', 'known']) delete search[what];
    dropLists(root);
  });
}

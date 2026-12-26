// What the agent hands to `plan`, made whole before the Sheet is looked at. A posting from
// an employer's own list comes as its `ref`, and its facts from what lists.mjs kept.
// Everything that is wrong is named in one answer. The rest is kept in the run's record
// (kept.mjs), so only the corrections are typed again.
import { isDate, isTime } from '../../shared/lib/values.mjs';
import { wordFaults, unread, FITS, WIDTHS } from './leads.mjs';
import { changeLists, changeSearch, dropLists, listsOf, searchOf } from './kept.mjs';
import { byRef, isOpen, isRef, listedPosting, notShown, readSaved, rowsIn, undecided } from './lists.mjs';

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

// ---- With what is kept ----

function merged(saved, given) {
  const { corrected, drop, ...all } = given;
  const rest = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined && value !== null));
  const faults = [];
  const candidates = saved.candidates.map((lead) => ({ ...lead }));
  const find = (one) => (one?.ref !== undefined ? candidates.find((lead) => sameRef(lead.ref, one.ref)) : Number.isInteger(one?.candidate) ? candidates[one.candidate - 1] : undefined);
  for (const one of corrected) {
    const lead = find(one);
    const { candidate, ...changes } = isObject(one) ? one : {};
    if (lead) Object.assign(lead, changes);
    // One more that fits, with everything it needs.
    else if (isObject(one) && candidate === undefined) candidates.push(changes);
    else faults.push(`\`corrected\`: no candidate ${candidate ?? '(without `ref` or `candidate`)'} was handed in.`);
  }
  const gone = new Set(list(drop).map((one) => find(isRef(one) ? { ref: one } : { candidate: one })));
  const undone = list(drop).filter(isObject).map(passOf);
  const passes = list(saved.passes).filter((pass) => !undone.includes(passOf(pass))).map((pass) => ({ ...pass }));
  for (const pass of list(given.passes)) {
    const known = passes.find((one) => passOf(one) === passOf(pass));
    if (known) Object.assign(known, pass);
    else passes.push(pass);
  }
  return {
    faults, input: {
      ...saved, ...rest, passes, candidates: candidates.filter((lead) => !gone.has(lead)), leftOut: [...list(saved.leftOut), ...list(given.leftOut)],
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

// The candidate with what the list says of it, and what is wrong in it.
function fromList(lead, lists) {
  const { row, from, key, fault } = listedPosting(lists, lead.ref);
  if (fault) return { lead: { ...lead, title: row?.title }, faults: [fault] };
  const faults = [];
  const { min, max, hours, basis } = lead.pay ?? {};
  const figures = figuresIn(row.text);
  const wrong = row.pay ? [] : [min, max].filter((n) => n !== undefined && n !== null && !figures.has(n));
  if (wrong.length) faults.push(`\`pay\`: ${wrong.join(' and ')} is not in the posting. Give the figures as posted, or leave \`pay\` out`);
  if (from.unnamed && !has(lead.employer)) faults.push(`needs \`employer\`: its list says only \`${key.slice(key.indexOf('/') + 1)}\``);
  if (!['yes', 'near', 'no'].includes(lead.titleMatch)) faults.push('needs `titleMatch`: `yes`, `near` or `no`');
  if (!['yes', 'no', 'unknown'].includes(lead.locationMatch)) faults.push('needs `locationMatch`: `yes`, `no` or `unknown`');
  const out = lead.titleMatch === 'no' || lead.locationMatch === 'no';
  if (!out && !FITS.includes(lead.fit)) faults.push(`needs \`fit\`: ${FITS.map((fit) => `\`${fit}\``).join(', ')}`);
  const left = out ? [] : unread(lead);
  if (left.length) faults.push(`\`requirements\` says nothing of ${left.map((name) => `\`${name}\``).join(', ')}. Give what it asks, or \`"rest": "none"\``);
  const { postedAt: _, sender: __, thread: ___, lookedUp: ____, ...judged } = lead;
  const pay = row.pay ? { ...row.pay, ...(hours !== undefined && { hours }), ...(['base', 'total'].includes(basis) && { basis }) } : lead.pay;
  return {
    faults, row, lead: {
      ...judged, sourceKind: 'careers', employer: from.unnamed ? lead.employer : from.employer, title: row.title, location: row.where, postingId: row.id, url: row.url, aliases: row.links ?? [],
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

// Each says how many and why, in one line for the person.
function leaving(entries, lists) {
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
        const { row } = byRef(lists, ref) ?? {};
        if (row) rows.set(row, why);
        else faults.push(`\`leftOut\`: ${text(String(ref), 20)} is no \`ref\` of this run.`);
      }
    } else if ([one.list].flat().some(has)) {
      for (const name of [one.list].flat().map((key) => text(key))) {
        const from = lists[name];
        if (!from) faults.push(`\`leftOut\`: \`${name}\` was not read in this run. Give \`list\` as \`read\` showed it.`);
        else for (const row of from.rows) if (isOpen(row) && (row.shown || row.near) && !rows.has(row)) rows.set(row, why);
      }
    } else if (Number.isInteger(one.jobs) && one.jobs > 0 && has(one.at)) told.push({ why, jobs: one.jobs, at: text(one.at) });
    else faults.push('`leftOut` takes `refs`, or a `list` as `read` showed it, or for what no list showed how many `jobs` and `at` which place.');
  }
  return { faults, rows, told };
}

// ---- All of it ----

// given: what `plan` was given. Answers { input, faults, missing?, mine }: `mine` when the
// record of this run is here. Nothing of the Sheet is needed for it.
export function prepare(given, { root, session, now }) {
  // Without its number, which a shortened conversation may have lost, it is the one under way.
  const search = searchOf(root, session, given?.runId || undefined);
  const run = search?.run;
  const mine = Boolean(search && !search.over);
  let input = { ...given };
  let faults = [];
  if (given.corrected !== undefined) {
    const kept = mine && search.plan && Date.parse(now) - Date.parse(search.plan.at) < KEPT_MINUTES * 60000 ? search.plan.input : null;
    if (!kept || !Array.isArray(given.corrected)) {
      return { mine, input, faults: [kept ? '`corrected` is a list of the candidates that change, each with its `ref` or `candidate`.' : 'Nothing is kept to correct. Hand in all `candidates` and `passes`.'] };
    }
    ({ input, faults } = merged(kept, given));
  }
  if (mine) for (const what of ['width', 'sources', 'enough']) if (input[what] === undefined && search[what] !== undefined) input[what] = search[what];
  if (![undefined, null].includes(input.candidates) && !Array.isArray(input.candidates)) return { mine, input, faults: [...faults, 'The leads could not be read: `candidates` is a list.'] };
  if (!Array.isArray(input.candidates) || input.width === undefined || input.sources === undefined) return { mine, input, faults };
  if (mine) {
    const { binding: _, accounts: __, file: ___, tabs: ____, read: _____, root: ______, now: _______, ...typed } = input;
    changeSearch(root, session, run, (one) => { one.plan = { at: now, input: typed }; });
  }

  if (!WIDTHS.includes(input.width)) faults.push('Choose a width: everything, mustHaves or best.');
  if (input.enough !== undefined && (!Number.isInteger(input.enough) || input.enough < 1)) faults.push('`enough` is the number of jobs the person asked for. Leave it out when they named none.');
  const missing = [];
  const passes = list(input.passes);
  const sources = list(input.sources).map(sourceName).filter(Boolean);
  const named = passes.map(passOf);
  for (const twice of new Set(named.filter((name, i) => named.indexOf(name) !== i))) faults.push(`${twice} was given twice. One pass over a source is one entry: put its searches together in one \`query\` list.`);
  passes.forEach((pass, i) => {
    if (!isObject(pass) || !sources.includes(sourceName(pass.source)) || !Number.isInteger(pass.pass) || pass.pass < 1) faults.push('Each pass needs a number and one of the planned sources.');
    else if ([undefined, null, ''].includes(pass.searchedAt)) {
      missing.push(`passes.${i}.searchedAt`);
      faults.push(`${passOf(pass)} misses \`passes.${i}.searchedAt\`: the time it was searched, such as \`2026-12-23T22:30:00Z\`.`);
    } else if (!isTime(pass.searchedAt) || Date.parse(pass.searchedAt) > Date.parse(now) + 60000) faults.push(`${passOf(pass)} needs \`searchedAt\`, the time it was searched, such as \`2026-12-23T22:30:00Z\`.`);
  });

  const lists = mine ? readSaved(root, run, now) : {};
  const handed = new Map();
  let lost = false;
  input.candidates = input.candidates.map((raw, i) => {
    const said = [];
    let lead = isObject(raw) ? withPass(raw, passes) : {};
    if (!isObject(raw)) said.push('is not a candidate');
    const { ref } = lead;
    if (ref !== undefined) {
      const { lead: whole, faults: wrong, row } = fromList(lead, lists);
      if (row && handed.has(row)) wrong.push('was handed in twice');
      if (row) handed.set(row, whole);
      lead = whole;
      said.push(...wrong);
    }
    if (passes.length && !(sources.includes(sourceName(lead.source)) && Number.isInteger(lead.pass) && lead.pass >= 1)) lost = true;
    said.push(...wordFaults(lead));
    if (lead.postedAt !== undefined && !isDate(lead.postedAt) && !isTime(lead.postedAt)) said.push('`postedAt` is a date such as `2026-12-01`. Leave it out when the posting shows none');
    const name = [ref ?? (mine ? `candidate ${i + 1}` : ''), [text(lead.employer), text(lead.title)].filter(Boolean).join(' · ') || (ref ? '' : 'A lead')].filter(Boolean).join(' · ');
    if (said.length) faults.push(`${name}: ${said.join('; ')}.`);
    return lead;
  });
  // An uncounted job would make its pass look empty and end the search early.
  if (lost) faults.push('Each lead needs its source and pass, from the planned sources.');

  const { faults: unclear, rows, told } = leaving(input.leftOut, lists);
  faults.push(...unclear);
  const open = undecided(lists).filter(({ row }) => !handed.has(row) && !rows.has(row) && !input.candidates.some((lead) => sameRef(lead.ref, row.ref)));
  if (open.length) {
    faults.push(`${open.length} shown to you and not mentioned: ${open.slice(0, MOST_NAMED).map(({ row, from }) => `${row.ref} ${from.employer}, ${text(row.title, 60)}`).join('; ')}${open.length > MOST_NAMED ? `; ${open.length - MOST_NAMED} more, which \`lists.mjs open\` names` : ''}. Hand in each that fits, with \`titleMatch\` \`near\` when only its title is another, and name the others in \`leftOut\` with why.`);
  }
  return { mine, input, faults, missing, done: { handed: [...handed].map(([row, lead]) => [row.ref, lead]), out: [...rows].map(([row, why]) => [row.url, why]), told } };
}

// The answer for what is wrong.
export const askedFor = (faults, mine) => (faults.length === 1 ? faults[0] : `${faults.length} things to put right, all at once:\n${faults.map((fault) => `- ${fault}`).join('\n')}`)
  + (mine ? '\nThe rest is kept and nothing is saved yet. Run `plan` again with only `{"corrected": [{"ref": "…", <what changes>}]}`, where a candidate without a `ref` goes by `{"candidate": <its number>}`, with `leftOut` or the `passes` that change, and `"drop": ["…"]` for one to take out, or `{"source": "…", "pass": 1}` for a pass.' : '');

// ---- Once a pass is planned ----

// What became of each posting, for the report and the next pass.
export function settle(root, session, run, { done, input, summary, now }) {
  if (!searchOf(root, session, run)) return {};
  const [handed, out] = [new Map(done?.handed), new Map(done?.out)];
  const lines = new Map();
  const add = (why, jobs, example) => {
    const line = lines.get(why) ?? { why, jobs: 0, examples: [] };
    line.jobs += jobs;
    if (example && !line.examples.includes(example) && line.examples.length < 3) line.examples.push(example);
    lines.set(why, line);
  };
  const { notSeen, bySystem } = !Object.keys(listsOf(root, run)).length ? {} : changeLists(root, run, ({ lists }) => {
    for (const { row, from } of rowsIn(lists)) {
      const lead = handed.get(row.ref);
      if (lead) {
        row.handed = true;
        if (from.unnamed) Object.assign(from, { employer: lead.employer, unnamed: undefined });
      }
      const why = out.get(row.url);
      if (why && isOpen(row)) {
        row.out = why;
        add(why, 1, from.employer);
      }
    }
    return { notSeen: notShown(lists).length, bySystem: Object.fromEntries(Map.groupBy(Object.keys(lists), (key) => key.split('/')[0]).entries().map(([system, keys]) => [system, keys.length])) };
  });
  for (const { why, jobs, at } of done?.told ?? []) add(why, jobs, at);
  changeSearch(root, session, run, (search) => {
    for (const what of ['width', 'sources', 'enough']) if (input[what] !== undefined) search[what] = input[what];
    const before = search.summary ?? {};
    // By job: one that is planned again, or found out later, counts once.
    const joined = (name) => [...new Map([...list(before[name]), ...list(summary[name])].map((one) => [one.jobId, one])).values()];
    search.summary = { runId: run, listId: summary.listId ?? before.listId ?? null, width: summary.width, progress: summary.progress, removed: joined('removed'), held: joined('held'), ask: joined('ask'), at: now };
    // The same pass planned again names what no list showed once more.
    const known = new Map(list(search.leftOut).map((line) => [line.why, line]));
    for (const line of lines.values()) {
      const old = known.get(line.why);
      const again = old && (done?.told ?? []).some(({ why, at }) => why === line.why && old.examples.includes(at));
      known.set(line.why, !old ? line : { ...old, jobs: again ? Math.max(old.jobs, line.jobs) : old.jobs + line.jobs, examples: [...new Set([...old.examples, ...line.examples])].slice(0, 3) });
    }
    search.leftOut = [...known.values()];
  });
  return { notSeen, bySystem };
}

// For the report: what the person was not offered, one line for each kind.
export function leftLines(root, session, run) {
  const search = searchOf(root, session, run);
  if (!search) return [];
  if (search.over) return list(search.leftOut);
  const lists = listsOf(root, run);
  const words = new Map();
  for (const { hidden = [] } of Object.values(lists)) for (const { word, jobs, such } of hidden) words.set(word, { jobs: (words.get(word)?.jobs ?? 0) + jobs, such: words.get(word)?.such ?? such });
  const lines = (rows, why) => (rows.length ? [{ why, jobs: rows.length, examples: [...new Set(rows.map(({ from }) => from.employer))].slice(0, 3) }] : []);
  return [
    ...list(search.leftOut), ...[...words].map(([word, { jobs, such }]) => ({ why: `the title has “${word}”`, jobs, examples: [such] })),
    ...lines(undecided(lists), 'seen, and nothing was decided'), ...lines(notShown(lists), 'the title fits, not looked at yet'),
  ];
}

// What the report needs stays, and the rest goes.
export function endSearch(root, session, run, stop) {
  const leftOut = leftLines(root, session, run);
  changeSearch(root, session, run, (search) => {
    Object.assign(search, { over: true, leftOut, ...(stop && { stop }) });
    for (const what of ['plan', 'known']) delete search[what];
    dropLists(root);
  });
}

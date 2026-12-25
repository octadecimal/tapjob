// Plans what a search writes to the Sheet and builds the Find screen. It reads
// the records from standard input and prints JSON. It writes no record to any
// file, opens no connection and never writes the Sheet itself: the caller makes
// the planned writes with the connected app and reads them back. The only files
// it touches are the empty-handed local lock folder and its owner IDs.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TABS, TapjobError } from '../../shared/lib/schema.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { parseTable, assemblePages, encodeCell, encodeRecord } from '../../shared/lib/table.mjs';
import { cellUpdates, reconcileAppend } from '../../shared/lib/writes.mjs';
import { parseCell, isTime, isDate } from '../../shared/lib/values.mjs';
import { digestOf, uuidFrom } from '../../shared/lib/digest.mjs';
import { samePosting, canonicalUrl, priorAttempt, employerReservation, historyCovered, HISTORY_OUTCOMES } from '../../shared/lib/history.mjs';
import { DISPATCHED } from '../../shared/lib/states.mjs';
import { checkWriter, checkAccount, checkSheet, claimLock, holdsLock, heartbeat, describeLock } from '../../shared/lib/writer.mjs';
import { acquireLocalLock, releaseLocalLock } from '../../shared/lib/local-lock.mjs';
import { renderScreen, external } from '../../shared/lib/render.mjs';
import { employerKey, alertSender, webUrl, employerUrl, currentThread, belowFloor, readCriteria, progress, FITS, WIDTHS, SOURCE_KINDS } from './leads.mjs';

const TAB_LIST = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
const MAIL_GAP = 'Sent mail and receipts not fully checked';
const UNEXPECTED_GAP = 'Earlier applications found although none were expected';
const WAIT_ELIGIBILITY = 'Waiting on eligibility';
const WAIT_HISTORY = 'Waiting on history';
const REFUSED = 'Removed: you do not meet a requirement · ';
const LOCATION = 'Does the location work for you?';
const UNCHECKED = 'Eligibility was not checked';
const UNCLEAR = 'An unclear requirement';
// Not requirements the person's answer can stand for on another posting.
const NOT_SAVED = [LOCATION, UNCHECKED, UNCLEAR];

class Refusal extends Error {}
const refuse = (reason) => { throw new Refusal(reason); };
const need = (check) => (check.ok ? check : refuse(check.reason));
const string = (v, limit = 500) => (typeof v === 'string' ? v.trim().slice(0, limit) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const named = (v) => /[\p{L}\p{N}]/u.test(v);

// ---- Reading and writing ----

function read(input) {
  if (!input?.tabs) refuse('The Sheet records could not be read.');
  const store = loadStore(input, { tabs: TAB_LIST });
  const tables = Object.fromEntries(TAB_LIST.map((tab) => {
    const entry = input.tabs[tab];
    const values = entry.pages ? assemblePages(tab, entry.pages) : entry.values;
    return [tab, { ...parseTable(tab, values), header: values[0] }];
  }));
  return { store, tables };
}

function writer(ctx, input, runId) {
  const writes = { runId, appends: [], updates: [] };
  const options = { interpretsInput: input.interpretsInput === true };
  const append = (tab, record) => {
    let entry = writes.appends.find((a) => a.tab === tab);
    if (!entry) writes.appends.push(entry = { tab, records: [], rows: [] });
    entry.records.push(record);
    entry.rows.push(encodeRecord(tab, record, ctx.tables[tab].header, options));
  };
  const update = (tab, id, changes) => {
    writes.updates.push(...cellUpdates(tab, ctx.tables[tab], id, changes, options).map((u) => ({ ...u, id })));
  };
  const setProfile = (key, value, now) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (ctx.tables.Profile.records.some((r) => r.key === key)) update('Profile', key, { value: text, updatedAt: now });
    else append('Profile', { key, value: text, scope: '', source: 'tapjob-find', updatedAt: now });
  };
  return { writes, append, update, setProfile };
}

// ---- Checks ----

function preflight(ctx, input, { write = true } = {}) {
  const { profile } = ctx.store;
  const { binding } = input;
  if (!binding) need(checkWriter(binding, profile));
  need(checkAccount(profile.mailbox, list(input.accounts)));
  need(checkSheet(binding, input.file, profile.mailbox));
  if (write) need(checkWriter(binding, profile));
  else if (!profile.profileId || binding.profileId !== profile.profileId) refuse('This machine is bound to another profile.');
  if (!profile.setupComplete) refuse('Setup is not finished.');
}

// Held already, never taken here: a lock this run lost is not taken back.
function holdsLocal(sheetId, owner, options) {
  const found = acquireLocalLock(sheetId, owner, options);
  if (found.ok) {
    releaseLocalLock(sheetId, owner, options);
    return false;
  }
  return found.holder?.deviceId === owner.deviceId && found.holder?.runId === owner.runId;
}

function guard(ctx, input, env, runId = input.runId) {
  preflight(ctx, input);
  const owner = { deviceId: input.binding.deviceId, runId };
  if (!runId || !holdsLock(ctx.store.profile, owner) || !holdsLocal(input.binding.sheetId, owner, env.lockOptions)) {
    refuse('This run does not hold the lock.');
  }
  return owner;
}

// ---- Earlier applications ----

const unsettled = (h) => h.confidence === 'ambiguous' || h.outcome === 'uncertain' || !HISTORY_OUTCOMES.includes(h.outcome);
// Records whose unsettled history holds this job. The shared rules decide
// whether history still holds: released history holds no one. Each record is
// asked about alone, without its ticks and applications.
const holders = (store, jobs, job, now) => jobs.filter((other) => {
  if (!other.history.some(unsettled)) return false;
  const alone = { ...store, jobs: [{ ...other, selected: false }], applications: [], replies: [] };
  if (other.jobId === job.jobId || samePosting(other, job)) return ['history', 'unresolved'].includes(priorAttempt(alone, job)?.reason);
  return employerReservation(alone, job, { now }).reserved;
});
const about = (job) => ({ jobId: job.jobId, employer: job.employer, role: job.title });
const onHold = (job) => Boolean(job.listId) && !job.dismissed && !job.selected && job.verification !== 'closed';

const blankJob = (jobId, over) => ({
  jobId, employer: '', employerKey: '', title: '', location: '', postingId: '', url: '', aliases: [], source: '',
  checkedAt: null, verification: '', payMin: null, payMax: null, currency: '', period: '', basis: '', fit: '',
  reason: '', history: [], listId: null, number: null, selected: false, dismissed: false, ...over,
});

const keyFor = (jobs, name) => {
  const key = employerKey(name);
  return jobs.find((j) => named(j.employer) && employerKey(j.employer) === key)?.employerKey ?? key;
};

function intake(jobs, history, env, now) {
  for (const entry of list(history?.entries)) {
    const employer = string(entry?.employer, 200);
    if (!named(employer)) refuse('Each earlier application needs an employer name.');
    const identity = { employerKey: keyFor(jobs, employer), postingId: string(entry.postingId, 200), url: webUrl(entry.url), aliases: [] };
    const identified = Boolean(identity.postingId || identity.url);
    const known = HISTORY_OUTCOMES.includes(entry.disposition);
    const record = {
      source: string(entry.evidence, 200) || 'earlier records',
      date: isDate(entry.date) || isTime(entry.date) ? entry.date : '',
      outcome: known ? entry.disposition : 'uncertain',
      // Without a posting ID or URL nobody can tell which role it was.
      confidence: identified && known && entry.confidence === 'confirmed' ? 'confirmed' : 'ambiguous',
    };
    const role = string(entry.role, 200);
    let job = identified
      ? jobs.find((j) => samePosting(j, identity))
      : jobs.find((j) => j.employerKey === identity.employerKey && !j.postingId && !j.url && j.title === role);
    if (!job) jobs.push(job = blankJob(env.newId(), { employer, ...identity, title: role, source: 'earlier history' }));
    const seen = job.history.some((h) => h.source === record.source && h.date === record.date && (h.outcome === record.outcome || h.was === record.outcome));
    if (!seen) job.history = [...job.history, record];
  }
  // What the person said about one earlier application.
  for (const { jobId, outcome, date } of list(history?.resolutions)) {
    const job = jobs.find((j) => j.jobId === jobId);
    if (!job || !['applied', 'notApplied', 'rejected', 'withdrawn', 'closed'].includes(outcome)) refuse('That answer about an earlier application could not be matched.');
    // An ending covers every application on this record, dated or not, so the
    // shared release rule needs no date to compare. Otherwise only what was
    // unsettled changes.
    const ended = outcome !== 'applied' && outcome !== 'notApplied';
    const covered = (h) => (ended ? h.outcome !== 'notApplied' || h.confidence === 'ambiguous' : unsettled(h));
    job.history = job.history.map((h) => (covered(h) ? { ...h, outcome, confidence: 'confirmed', was: h.was ?? h.outcome } : h));
    if (ended) {
      job.history.push({ source: 'your answer', date: isDate(date) ? date : now.slice(0, 10), outcome, confidence: 'confirmed' });
    }
  }
}

function coverage(previous, history, jobs, applications) {
  const given = history ?? {};
  const sources = list(given.sources).filter((s) => string(s?.name));
  const mailRead = given.mail?.checked === true && given.mail?.complete === true;
  const read = sources.filter((s) => s.read === true && s.from && s.to).map((s) => string(s.name));
  const settled = new Set([...list(given.resolvedGaps), ...read.flatMap((n) => [`Not read: ${n}`, `Time range unknown: ${n}`]), ...(mailRead ? [MAIL_GAP] : [])]);
  const gaps = new Set(list(previous?.gaps).filter((g) => !settled.has(g)));
  for (const source of sources) {
    if (source.read !== true) gaps.add(`Not read: ${string(source.name)}`);
    else if (!source.from || !source.to) gaps.add(`Time range unknown: ${string(source.name)}`);
  }
  if (!mailRead) gaps.add(MAIL_GAP);
  for (const gap of list(given.gaps)) if (string(gap)) gaps.add(string(gap));
  const found = applications.length > 0 || jobs.some((j) => j.history.some((h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous'));
  if (given.noPriorHistory === true && found) gaps.add(UNEXPECTED_GAP);
  const names = [...new Set([...list(previous?.sources), ...sources.map((s) => string(s.name))])];
  const dates = (key) => [previous?.[key], ...sources.map((s) => s[key])].filter((d) => isDate(d)).sort();
  const confirmed = previous?.confirmed === true || (given.answered === true && (names.length > 0 || given.noPriorHistory === true));
  return {
    confirmed, confirmedNoPriorHistory: !found && (given.noPriorHistory === true || previous?.confirmedNoPriorHistory === true),
    sources: names, from: dates('from')[0] ?? '', to: dates('to').at(-1) ?? '', gaps: [...gaps],
  };
}

// ---- Leads ----

function normalize(lead, jobs, now, ignored) {
  const employer = string(lead?.employer, 200);
  if (!SOURCE_KINDS.includes(lead?.sourceKind)) {
    ignored.kind += 1;
    return null;
  }
  if (lead.sourceKind === 'alert' && !alertSender(lead.sender)) {
    ignored.sender += 1;
    return null;
  }
  const trusted = lead?.destination?.trusted === true && employerUrl(lead.url);
  const url = trusted ? lead.url : '';
  const aliases = [...list(lead?.aliases), trusted ? '' : lead?.url].filter(webUrl);
  const postingId = string(lead?.postingId, 200);
  if (!named(employer) || !(url || aliases.length || postingId)) {
    ignored.unidentified += 1;
    return null;
  }
  const checked = isTime(lead.checkedAt) && ['yes', 'no'].includes(lead.titleMatch)
    && ['yes', 'no', 'unknown'].includes(lead.locationMatch) && FITS.includes(lead.fit)
    && (lead.sourceKind !== 'thread' || currentThread(lead.thread, now));
  const open = trusted ? lead.destination.open : undefined;
  return {
    lead, employer, employerKey: keyFor(jobs, employer), postingId, url, aliases,
    verification: open === false ? 'closed' : open === true && checked ? 'verified' : 'unverified',
  };
}

// The same posting seen twice is one lead. A closed sighting wins, then a
// verified one.
function group(leads) {
  const groups = [];
  for (const lead of leads) {
    const found = groups.find((g) => g.some((other) => samePosting(other, lead)));
    if (found) found.push(lead);
    else groups.push([lead]);
  }
  return groups.map((members) => {
    const best = members.find((m) => m.verification === 'closed') ?? members.find((m) => m.verification === 'verified') ?? members[0];
    return { ...best, members };
  });
}

function mergeAliases(job, lead) {
  const seen = new Set([job.url, ...job.aliases].filter(Boolean).map(canonicalUrl));
  for (const url of lead.members.flatMap((m) => [m.url, ...m.aliases]).filter(Boolean)) {
    if (seen.has(canonicalUrl(url))) continue;
    seen.add(canonicalUrl(url));
    job.aliases = [...job.aliases, url];
  }
}

function facts(job, found) {
  const { lead } = found;
  const pay = lead.pay ?? {};
  Object.assign(job, {
    title: string(lead.title, 200), location: string(lead.location, 200), postingId: found.postingId || job.postingId,
    url: found.url || job.url, source: string(lead.source, 120), checkedAt: isTime(lead.checkedAt) ? lead.checkedAt : null,
    verification: found.verification, payMin: Number.isFinite(pay.min) ? pay.min : null, payMax: Number.isFinite(pay.max) ? pay.max : null,
    currency: string(pay.currency, 10), period: string(pay.period, 10), basis: string(pay.basis, 10),
    fit: FITS.includes(lead.fit) ? lead.fit : '', reason: string(lead.reason),
  });
}

// Question text as it is kept in a reason: no separators that would split it.
const clean = (v, limit = 200) => string(v, limit).replace(/·/g, '-').replace(/;/g, ',').replace(/\s+/g, ' ');
const normal = (v) => v.trim().replace(/\s+/g, ' ').toLowerCase();
const place = (v) => clean(v, 40).replace(/[():]/g, ' ').replace(/\s+/g, ' ').trim();
const fieldOf = (question) => `eligibility/${normal(question)}`;

function unanswered(lead) {
  const questions = [];
  if (lead.locationMatch !== 'yes') questions.push(LOCATION);
  if (!Array.isArray(lead.eligibility)) return [...questions, UNCHECKED];
  for (const item of lead.eligibility) {
    if (item?.status !== 'met') questions.push(clean(item?.question) || UNCLEAR);
  }
  return questions;
}

const waitReason = (jurisdiction, questions) => `${WAIT_ELIGIBILITY}${jurisdiction ? ` (${jurisdiction})` : ''}: ${questions.join('; ')}`;
const WAITING = /^Waiting on eligibility(?: \(([^()]*)\))?: (.*?)(?: · (.*))?$/s;
// What a job waits on, from its reason. A job removed after a no keeps the same
// trail behind its removal.
function heldFor(reason) {
  const refused = reason.startsWith(REFUSED);
  const found = WAITING.exec(refused ? reason.slice(REFUSED.length) : reason);
  return found ? { jurisdiction: found[1] ?? '', questions: found[2].split('; '), note: found[3] ?? '', refused } : null;
}
const withNote = (held, questions) => noted(waitReason(held.jurisdiction, questions), held.note);

// What the person has already said about this question here: yes, no, or
// 'ask' when the saved rows disagree. Another country, another employer where
// the country is unknown and another wording never match.
function savedAnswer(answers, question, where, employerKey) {
  const field = fieldOf(question);
  const rows = answers.filter(({ scope, choices }) => scope.field === field && !choices.length && scope.reuse === 'reusable'
    && (where
      ? normal(String(scope.jurisdiction ?? '')) === normal(where) && (scope.recipient === 'any' || (Array.isArray(scope.recipient) && scope.recipient.includes(employerKey)))
      : scope.jurisdiction === '' && Array.isArray(scope.recipient) && scope.recipient.includes(employerKey)));
  const values = new Set(rows.map((a) => normal(a.value)).filter(Boolean));
  if (!values.size) return null;
  const [only] = values;
  return values.size === 1 && ['yes', 'no'].includes(only) ? only : 'ask';
}

// The posting's own eligibility judgments, with what the person already answered.
// A saved answer that disagrees with the posting asks again.
function settle(lead, employerKey, answers) {
  if (!Array.isArray(lead.eligibility)) return lead.eligibility;
  const where = place(lead.jurisdiction);
  return lead.eligibility.map((item) => {
    const question = clean(item?.question);
    if (!question || NOT_SAVED.includes(question)) return item;
    const saved = savedAnswer(answers, question, where, employerKey);
    if (saved === null) return item;
    if (saved === 'ask') return item.status === 'met' ? { ...item, status: 'unknown' } : item;
    if (saved === 'yes') return { ...item, status: item.status === 'unmet' ? 'unknown' : 'met' };
    return { ...item, status: item.status === 'met' ? 'unknown' : 'unmet' };
  });
}

const metAll = (lead) => Array.isArray(lead.mustHaves) && lead.mustHaves.every((m) => m?.met === 'yes');
const qualifies = (lead, width) => width === 'everything' || (metAll(lead) && (width === 'mustHaves' || lead.fit === 'strong'));
const noted = (prefix, reason) => (reason ? `${prefix} · ${reason}` : prefix);
const plainReason = (reason) => (reason.startsWith('Waiting on') ? reason.split(' · ').slice(1).join(' · ') : reason);

// Closed postings nobody applied to hold no employer.
function reservable(store, jobs) {
  const applied = new Set(store.applications.map((a) => a.jobId));
  return { ...store, jobs: jobs.filter((j) => j.verification !== 'closed' || applied.has(j.jobId) || j.history.length) };
}

const openLists = (store) => {
  const approved = new Set(Object.entries(store.profile).filter(([k]) => k.startsWith('batch/')).map(([, b]) => b.listId));
  return [...new Set(store.jobs.map((j) => j.listId).filter((id) => id && !approved.has(id)))];
};

const scopeOf = (criteria) => digestOf(criteria);
const sourceName = (v) => string(v).replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const coverageRows = (profile) => Object.entries(profile).filter(([k]) => k.startsWith('coverage/')).map(([key, value]) => {
  const [, runId, source, pass] = key.split('/');
  return { ...value, runId, source, pass: Number(pass) };
});

// ---- Commands ----

function historyQuestion(profile, jobs, waiting) {
  const history = profile.historyCoverage;
  if (!history) return { ask: 'inventory' };
  if (!historyCovered(profile)) return { ask: 'gaps', gaps: history.gaps ?? [], unsettled: jobs.filter((j) => j.history.some(unsettled)).map(about) };
  return waiting.length ? { ask: 'unsettled', unsettled: waiting } : null;
}

function check(ctx, input) {
  preflight(ctx, input);
  const { store } = ctx;
  const { profile } = store;
  const { criteria } = need(readCriteria(profile.search));
  // Another run's lock stops the search before it starts.
  if (profile.lock && !holdsLock(profile, { deviceId: input.binding.deviceId, runId: input.runId })) need(claimLock({ binding: input.binding, profile, runId: '', now: input.now }));
  const waiting = new Set(store.jobs.filter((j) => onHold(j) && j.reason.startsWith('Waiting on')).flatMap((j) => holders(store, store.jobs, j, input.now)));
  const open = openLists(store);
  if (open.length > 1) refuse('More than one list is waiting to be approved. Someone needs to look at the Jobs tab.');
  const latest = new Map();
  for (const row of coverageRows(profile).filter((r) => r.scope === scopeOf(criteria)).sort((a, b) => String(a.at ?? a.date).localeCompare(String(b.at ?? b.date)) || a.pass - b.pass)) {
    latest.set(row.source, { source: row.source, query: row.query, cursor: row.cursor, complete: row.complete, gaps: row.gaps, date: row.date });
  }
  return {
    ok: true, criteria, openList: open[0] ?? null, resume: [...latest.values()],
    historyQuestion: historyQuestion(profile, store.jobs, [...waiting].map(about)),
  };
}

function lock(ctx, input, env) {
  preflight(ctx, input);
  need(readCriteria(ctx.store.profile.search));
  const runId = env.newId();
  const { value } = need(claimLock({ binding: input.binding, profile: ctx.store.profile, runId, now: input.now }));
  const out = writer(ctx, input, runId);
  out.setProfile('lock', value, input.now);
  const local = acquireLocalLock(input.binding.sheetId, { deviceId: input.binding.deviceId, runId }, env.lockOptions);
  if (!local.ok) refuse('A lock left on this machine needs a person to check that run has stopped.');
  return { ok: true, runId, writes: out.writes };
}

function refresh(ctx, input, env) {
  const owner = guard(ctx, input, env);
  const out = writer(ctx, input, input.runId);
  out.setProfile('lock', need(heartbeat(ctx.store.profile, owner, input.now)).value, input.now);
  return { ok: true, writes: out.writes };
}

// Releases only this run's locks. The Sheet is written only after the writer,
// account and Sheet checks pass. The local lock goes in every case, even when
// the Sheet cannot be read.
function unlock(input, env) {
  const { binding, runId } = input;
  const owner = { deviceId: binding?.deviceId, runId };
  try {
    const ctx = read(input);
    const { profile } = ctx.store;
    const out = writer(ctx, input, runId);
    const allowed = holdsLock(profile, owner) && checkWriter(binding, profile).ok
      && checkAccount(profile.mailbox, list(input.accounts)).ok && checkSheet(binding, input.file, profile.mailbox).ok;
    if (allowed) out.setProfile('lock', '', input.now);
    return { ok: true, writes: out.writes };
  } finally {
    if (binding?.sheetId) releaseLocalLock(binding.sheetId, owner, env.lockOptions);
  }
}

function plan(ctx, input, env) {
  guard(ctx, input, env);
  const { store } = ctx;
  const { profile } = store;
  const { now, width, history } = input;
  const { criteria } = need(readCriteria(profile.search));
  if (!WIDTHS.includes(width)) refuse('Choose a width: everything, mustHaves or best.');
  if (!Array.isArray(input.candidates)) refuse('The leads could not be read.');
  const open = openLists(store);
  if (open.length > 1) refuse('More than one list is waiting to be approved. Someone needs to look at the Jobs tab.');
  const sources = list(input.sources).map(sourceName).filter(Boolean);
  // An uncounted job would make its pass look empty and end the search early.
  const counted = (c) => sources.includes(sourceName(c?.source)) && Number.isInteger(c?.pass) && c.pass >= 1;
  if (list(input.passes).length && !input.candidates.every(counted)) refuse('Each lead needs its source and pass, from the planned sources.');

  const jobs = store.jobs.map((j) => structuredClone(j));
  const working = { ...store, jobs };
  intake(jobs, history, env, now);

  const ignored = { sender: 0, kind: 0, unidentified: 0 };
  const removed = [];
  const known = { listed: 0, dismissed: 0 };
  let held = 0;
  const listable = [];
  const skip = new Set(criteria.skipEmployers.map((name) => keyFor(jobs, name)));
  const applied = new Set(store.applications.map((a) => a.jobId));

  for (const found of group(input.candidates.map((c) => normalize(c, jobs, now, ignored)).filter(Boolean))) {
    const matches = jobs.filter((j) => found.members.some((m) => samePosting(j, m)));
    const settled = matches.filter((j) => j.listId || j.dismissed || applied.has(j.jobId));
    if (settled.length) {
      // Already chosen on, removed or attempted: only what was seen changes.
      for (const job of settled) {
        if (found.verification === 'unverified') continue;
        if (isTime(found.lead.checkedAt)) job.checkedAt = found.lead.checkedAt;
        if (found.verification !== 'closed') continue;
        job.verification = 'closed';
        // The tick goes only on the list still open to change. An approved
        // batch and its applications keep theirs.
        if (job.listId === open[0] && !applied.has(job.jobId)) job.selected = false;
      }
      mergeAliases(settled[0], found);
      known[settled.some((j) => j.dismissed) ? 'dismissed' : 'listed'] += 1;
      continue;
    }
    let job = matches.find((j) => j.history.length) ?? matches[0];
    const fresh = !job;
    if (fresh) jobs.push(job = blankJob(env.newId(), { employer: found.employer, employerKey: found.employerKey }));
    if (fresh || found.verification !== 'unverified' || job.verification !== 'verified') facts(job, found);
    mergeAliases(job, found);

    const { lead } = found;
    const seen = { ...lead, eligibility: settle(lead, job.employerKey, store.answers) };
    const prior = priorAttempt(working, job);
    const drop = skip.has(job.employerKey) ? 'employer you skip'
      : prior?.reason === 'applied' ? 'already applied'
        : prior?.reason === 'unresolved' ? 'an earlier attempt is unresolved'
          : found.verification === 'closed' ? 'posting closed'
            : found.verification === 'unverified' ? null
              : lead.titleMatch === 'no' ? 'title'
                : lead.locationMatch === 'no' ? 'location'
                  : list(seen.eligibility).some((e) => e?.status === 'unmet') ? 'you do not meet a requirement'
                    : belowFloor(lead.pay, criteria.payFloor) ? 'below your pay floor' : undefined;
    if (drop) {
      job.reason = `Removed: ${drop}`;
      removed.push({ employer: job.employer, title: job.title, reason: drop });
      continue;
    }
    if (drop === null) {
      held += 1;
      continue;
    }
    const questions = unanswered(seen);
    if (questions.length) {
      // Not verified until answered, so it cannot be prepared or submitted.
      job.verification = 'unverified';
      job.reason = noted(waitReason(place(lead.jurisdiction), questions), job.reason);
    }
    listable.push({ job, lead, found, waiting: questions.length > 0 });
  }

  const listId = listable.length ? open[0] ?? env.newId() : open[0] ?? null;
  let number = Math.max(0, ...jobs.filter((j) => j.listId === listId).map((j) => j.number ?? 0));
  const rank = ({ job, lead }) => [FITS.indexOf(job.fit), metAll(lead) ? 0 : 1, job.payMax === null ? 1 : 0, `${job.employer}\n${job.title}\n${job.url}`];
  listable.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3].localeCompare(y[3]);
  });
  const ask = new Map();
  const yields = new Map();
  for (const { job, lead, waiting } of listable) {
    job.listId = listId;
    job.number = number += 1;
    const past = holders(store, jobs, job, now);
    for (const other of past) ask.set(other.jobId, about(other));
    if (waiting) continue;
    if (past.length) {
      job.reason = noted(`${WAIT_HISTORY}: confirm the earlier application`, job.reason);
      continue;
    }
    const at = `${sourceName(lead.source)}/${lead.pass}`;
    yields.set(at, (yields.get(at) ?? 0) + 1);
    if (!qualifies(lead, width)) continue;
    const reservation = employerReservation(reservable(store, jobs), job, { now });
    if (!reservation.reserved) job.selected = true;
    else {
      job.reason = noted(job.reason, 'Not ticked: another role at this employer is picked or open');
      if (reservation.ask) for (const id of reservation.by) ask.set(id, about(jobs.find((j) => j.jobId === id)));
    }
  }

  const out = writer(ctx, input, input.runId);
  for (const job of jobs) {
    const before = store.jobs.find((j) => j.jobId === job.jobId);
    if (!before) {
      out.append('Jobs', job);
      continue;
    }
    const changes = Object.fromEntries(Object.keys(TABS.Jobs.columns)
      .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(job[key])).map((key) => [key, job[key]]));
    if (Object.keys(changes).length) out.update('Jobs', job.jobId, changes);
  }

  let historyNow = profile.historyCoverage;
  if (history || input.candidates.length) {
    historyNow = coverage(profile.historyCoverage, history, jobs, store.applications);
    out.setProfile('historyCoverage', historyNow, now);
  }

  const recorded = coverageRows(profile).filter((r) => r.runId === input.runId);
  for (const pass of list(input.passes)) {
    const source = sourceName(pass?.source);
    if (!sources.includes(source) || !Number.isInteger(pass.pass) || pass.pass < 1) refuse('Each pass needs a number and one of the planned sources.');
    const gaps = list(pass.gaps).map((g) => string(g, 200)).filter(Boolean);
    const earlier = recorded.findIndex((r) => r.source === source && r.pass === pass.pass);
    const value = {
      scope: scopeOf(criteria), query: string(pass.query), date: now.slice(0, 10), at: now, cursor: string(pass.cursor),
      yield: Math.max(yields.get(`${source}/${pass.pass}`) ?? 0, recorded[earlier]?.yield ?? 0), gaps,
      complete: pass.complete === true && !gaps.length,
    };
    out.setProfile(`coverage/${input.runId}/${source}/${pass.pass}`, value, now);
    const entry = { ...value, runId: input.runId, source, pass: pass.pass };
    if (earlier < 0) recorded.push(entry);
    else recorded[earlier] = entry;
  }

  return {
    ok: true,
    writes: out.writes,
    summary: {
      runId: input.runId, listId, width, removed, held, known, ignored, ask: [...ask.values()],
      historyCovered: historyCovered({ historyCoverage: historyNow }),
      progress: recorded.length ? progress(recorded, sources) : null,
    },
  };
}

const isAnswer = (v) => v === 'yes' || v === 'no';

// One answer for a waiting job: what it settles and what is left.
// A plain yes covers every question the job waits on. A plain no says only that
// some requirement fails, so it settles a question only when there is one.
// Named answers settle exactly the questions they name.
function verdict(number, answer, pending) {
  const sorted = { yes: [], no: [], rest: [...pending], plain: null };
  if (isAnswer(answer)) {
    sorted.plain = answer;
    if (answer === 'yes') Object.assign(sorted, { yes: [...pending], rest: [] });
    else if (pending.length === 1) Object.assign(sorted, { no: [...pending], rest: [] });
    return sorted;
  }
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) || !Object.keys(answer).length) refuse(`Number ${number} is not waiting on that answer. Nothing was changed.`);
  const seen = new Set();
  for (const [question, value] of Object.entries(answer)) {
    const found = pending.find((q) => normal(q) === normal(clean(question)));
    if (!found || !isAnswer(value) || seen.has(normal(found))) refuse(`Number ${number} is not waiting on that question, or it was answered twice. Nothing was changed.`);
    seen.add(normal(found));
    sorted[value].push(found);
    sorted.rest = sorted.rest.filter((q) => q !== found);
  }
  return sorted;
}

// The person's own changes to the list, by the numbers they were last shown.
function trim(ctx, input, env) {
  guard(ctx, input, env);
  const { store } = ctx;
  const { listId, now } = input;
  const jobs = store.jobs.map((j) => structuredClone(j));
  const onList = new Map(jobs.filter((j) => listId && j.listId === listId).map((j) => [j.number, j]));
  const answers = Object.entries(input.eligibility ?? {}).map(([n, answer]) => [Number(n), answer]);
  const keeping = list(input.keep);
  // Adding a job back and answering it may come in one call.
  const numbers = [...list(input.remove), ...keeping, ...answers.map(([n]) => n).filter((n) => !keeping.includes(n))];
  if (!numbers.length || !numbers.every((n) => onList.has(n))) refuse('Some of those numbers are not on that list. Nothing was changed.');
  if (new Set(numbers).size !== numbers.length) refuse('A number was given more than once. Nothing was changed.');
  const answered = new Set(answers.map(([n]) => n));
  const approved = new Set(Object.entries(store.profile).filter(([k]) => k.startsWith('batch/')).map(([, b]) => b.listId));

  const skipped = [];
  const free = (job) => !priorAttempt(store, job) && !employerReservation(reservable(store, jobs), job, { now }).reserved;
  const blocked = (number) => refuse(`Number ${number} has an earlier application, or its employer already has a role picked or open. Nothing was changed.`);
  for (const number of list(input.remove)) {
    const job = onList.get(number);
    if (store.applications.some((a) => a.jobId === job.jobId && DISPATCHED.includes(a.state))) skipped.push(number);
    else Object.assign(job, { dismissed: true, selected: false });
  }

  // A removed job that was waiting comes back still waiting, never ticked.
  const touched = new Set();
  for (const number of keeping) {
    const job = onList.get(number);
    const held = job.dismissed ? heldFor(job.reason) : null;
    if (!held) continue;
    if (approved.has(job.listId)) refuse(`Number ${number} is on a list that was already approved. Nothing was changed.`);
    if (job.verification === 'closed') refuse(`Number ${number} is closed. Nothing was changed.`);
    if (store.applications.some((a) => a.jobId === job.jobId) || !free(job)) blocked(number);
    if (held.refused && answered.has(number)) refuse(`Number ${number} was removed after you said no. Add it back first, then answer the question again. Nothing was changed.`);
    Object.assign(job, { dismissed: false, selected: false, verification: 'unverified', reason: withNote(held, held.questions) });
    touched.add(number);
  }

  const decided = new Map();
  const unsaved = [];
  const record = (job, held, question, value) => {
    if (NOT_SAVED.includes(question)) return;
    const field = fieldOf(question);
    const scope = held.jurisdiction
      ? { field, jurisdiction: held.jurisdiction, recipient: 'any', reuse: 'reusable' }
      : { field, jurisdiction: '', recipient: [job.employerKey], reuse: 'reusable' };
    const answerId = uuidFrom(`${store.profile.profileId}\u0000find-eligibility\u0000${field}\u0000${normal(held.jurisdiction)}\u0000${held.jurisdiction ? '' : job.employerKey}`);
    const earlier = decided.get(answerId);
    if (earlier && earlier.value !== value) refuse('Two numbers were given different answers to the same question. Nothing was changed.');
    if (!earlier) decided.set(answerId, { answerId, question, scope, value });
  };

  for (const [number, answer] of answers) {
    const job = onList.get(number);
    const held = heldFor(job.reason);
    if (held?.refused) refuse(`Number ${number} was removed after you said no. Add it back first, then answer the question again. Nothing was changed.`);
    if (!held) refuse(`Number ${number} is not waiting on that answer. Nothing was changed.`);
    const sorted = verdict(number, answer, held.questions);
    if (sorted.no.length || sorted.plain === 'no') {
      const trail = [...sorted.no, ...sorted.rest];
      Object.assign(job, { dismissed: true, selected: false, reason: `${REFUSED}${withNote(held, trail)}` });
      if (sorted.plain === 'no' && !sorted.no.length) unsaved.push(number);
    } else {
      if (job.dismissed) refuse(`Number ${number} was removed. Nothing was changed.`);
      if (job.verification === 'closed') refuse(`Number ${number} is closed. Nothing was changed.`);
      if (sorted.rest.length) {
        job.reason = withNote(held, sorted.rest);
        touched.add(number);
      } else {
        Object.assign(job, { verification: 'verified', reason: held.note });
        job.selected = free(job);
        if (!job.selected && holders(store, jobs, job, now).length) job.reason = noted(`${WAIT_HISTORY}: confirm the earlier application`, job.reason);
      }
    }
    for (const question of sorted.yes) record(job, held, question, 'yes');
    for (const question of sorted.no) record(job, held, question, 'no');
  }

  for (const number of keeping) {
    if (answered.has(number) || touched.has(number)) continue;
    const job = onList.get(number);
    if (job.reason.startsWith(WAIT_ELIGIBILITY)) refuse(`The eligibility question for number ${number} is not answered. Nothing was changed.`);
    if (job.verification !== 'verified') refuse(`Number ${number} is not verified as open. Nothing was changed.`);
    if (!free(job)) blocked(number);
    Object.assign(job, { selected: true, dismissed: false, reason: plainReason(job.reason) });
  }

  // The answers go first, so a save cut short never leaves a ticked job without
  // its answer. Repeating the call finds the rows already there.
  const out = writer(ctx, input, input.runId);
  const saved = [];
  for (const { answerId, question, scope, value } of decided.values()) {
    const same = store.answers.filter((a) => !a.choices.length && (a.answerId === answerId
      || (a.scope.field === scope.field && normal(String(a.scope.jurisdiction ?? '')) === normal(scope.jurisdiction)
        && JSON.stringify(a.scope.recipient) === JSON.stringify(scope.recipient) && a.scope.reuse === 'reusable')));
    const change = { value, source: 'person', ownWording: false, answeredAt: now };
    if (!same.length) {
      out.append('Answers', { answerId, question, choices: [], scope, ...change });
    } else {
      const stale = same.filter((a) => normal(a.value) !== value);
      if (!stale.length) continue;
      for (const a of stale) out.update('Answers', a.answerId, change);
    }
    saved.push({ question, value, jurisdiction: scope.jurisdiction || null });
  }
  for (const job of jobs) {
    const before = store.jobs.find((j) => j.jobId === job.jobId);
    // Ticking is last and unticking first, so a cut-short save stays safe.
    const order = job.selected ? ['verification', 'reason', 'dismissed', 'selected'] : ['selected', 'dismissed', 'verification', 'reason'];
    const changes = Object.fromEntries(order.filter((key) => before[key] !== job[key]).map((key) => [key, job[key]]));
    if (Object.keys(changes).length) out.update('Jobs', job.jobId, changes);
  }

  const waiting = [...touched].filter((n) => !onList.get(n).dismissed && heldFor(onList.get(n).reason))
    .map((number) => ({ number, questions: heldFor(onList.get(number).reason).questions }));
  const message = [
    ...waiting.map(({ number, questions }) => `Number ${number} still needs an answer to: ${questions.join('; ')}. It is not ticked.`),
    ...unsaved.map((number) => `Number ${number} was removed. Your no was not saved because it waited on several questions.`),
  ].join(' ');
  return { ok: true, writes: out.writes, skipped, saved, waiting, unsaved, ...(message ? { message } : {}) };
}

// After writing, on a fresh read: what still has to be written.
function verify(ctx, input, env) {
  const { writes } = input;
  if (!writes) refuse('There is nothing to check.');
  guard(ctx, input, env, writes.runId);
  const out = writer(ctx, input, writes.runId);
  const conflicting = [];
  for (const { tab, records } of list(writes.appends)) {
    const result = reconcileAppend(tab, records, ctx.tables[tab].records);
    conflicting.push(...result.conflicting);
    for (const record of records) if (result.missing.includes(record[TABS[tab].id])) out.append(tab, record);
  }
  for (const { tab, id, header, value } of list(writes.updates)) {
    const record = ctx.tables[tab].records.find((r) => r[TABS[tab].id] === id);
    if (!record) {
      conflicting.push(id);
      continue;
    }
    const type = TABS[tab].columns[header];
    const raw = typeof value === 'string' && input.interpretsInput === true ? value.replace(/^'/, '') : value;
    const wanted = parseCell(type, raw, `${tab}, ${header}`);
    if (JSON.stringify(wanted) !== JSON.stringify(record[header])) out.update(tab, id, { [header]: wanted });
  }
  if (conflicting.length) refuse('A row in the Sheet does not match what was being written. Stop and check the Sheet.');
  const done = !out.writes.appends.length && !out.writes.updates.length;
  return { ok: done, ...(done ? {} : { reason: 'Some writes have not landed.' }), writes: out.writes };
}

// ---- The screen ----

const clock = (now, timeZone) => `${new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? 'UTC' }).format(new Date(now))}${timeZone ? '' : ' UTC'}`;

const jobName = (job) => [job.employer, job.title].filter(Boolean).map((v) => external(v, 60)).join(' · ');

function removedRows(removed) {
  const reasons = new Map();
  for (const item of list(removed)) {
    const reason = external(item.reason, 60);
    reasons.set(reason, [...(reasons.get(reason) ?? []), external(item.employer, 40)]);
  }
  return [...reasons].map(([reason, employers]) => [reason, String(employers.length), [...new Set(employers)].slice(0, 3).join(', ')]);
}

function report(ctx, input, env) {
  preflight(ctx, input, { write: false });
  const { store } = ctx;
  const { profile } = store;
  const summary = input.summary ?? {};
  const listed = store.jobs.filter((j) => summary.listId && j.listId === summary.listId && !j.dismissed).sort((a, b) => a.number - b.number);
  const closed = listed.filter((j) => j.verification === 'closed');
  const ticked = listed.filter((j) => j.selected && j.verification !== 'closed');
  const waiting = listed.filter((j) => onHold(j) && (j.reason.startsWith(WAIT_ELIGIBILITY)
    || (j.reason.startsWith(WAIT_HISTORY) && holders(store, store.jobs, j, input.now).length)));
  const needed = (job) => {
    if (job.reason.startsWith(WAIT_ELIGIBILITY)) return external(job.reason.split(' · ')[0], 160);
    const [past] = holders(store, store.jobs, job, input.now);
    return `Confirm your earlier application at ${[past.employer, past.title].filter(Boolean).map((v) => external(v, 60)).join(' · ')}`;
  };
  const covered = historyCovered(profile);
  const rows = coverageRows(profile).filter((r) => r.runId === summary.runId);

  const items = [];
  for (const source of [...new Set(rows.map((r) => r.source))]) {
    const passes = rows.filter((r) => r.source === source).sort((a, b) => a.pass - b.pass);
    const found = passes.reduce((n, r) => n + r.yield, 0);
    const last = passes.at(-1);
    items.push(`${external(source)} · ${found} new · ${last.complete ? `${passes.length} ${passes.length === 1 ? 'pass' : 'passes'} done` : `not finished${last.gaps.length ? ` · ${external(last.gaps.join('; '), 80)}` : ''}`}`);
  }
  if (summary.progress?.status === 'done') items.push('Search finished · two full passes found nothing new');
  if (summary.progress?.status === 'partial') items.push('Partial results · a source stayed blocked, so this is not everything');
  items.push(`On the list · ${listed.length}`, `Ticked · ${ticked.length}`);
  if (closed.length) items.push(`Closed since listed · ${closed.length}`);
  if (waiting.length) items.push(`Waiting on you · ${waiting.length}`);
  if (summary.held) items.push(`Could not be verified, kept off the list · ${Number(summary.held)}`);
  if (!covered) items.push('Earlier applications not confirmed · new job counts are provisional');
  // Unsettled matches are in the waiting table. These are old or undated ones
  // the person has not answered about.
  const old = store.jobs.filter((j) => list(summary.ask).some((a) => a?.jobId === j.jobId) && !j.history.some((h) => unsettled(h) || h.was));
  for (const employer of new Set(old.map((j) => j.employer))) items.push(`Is your earlier application at ${external(employer, 40)} still open?`);
  if (/^[A-Za-z0-9_-]+$/.test(input.binding.sheetId)) items.push(`[Open your private Sheet](https://docs.google.com/spreadsheets/d/${input.binding.sheetId}/edit)`);

  const tables = [
    { headers: ['Removed', 'Jobs', 'Examples'], rows: removedRows(summary.removed) },
    { headers: ['#', 'Job', 'What is needed'], rows: waiting.map((j) => [String(j.number), jobName(j), needed(j)]) },
    { headers: ['#', 'Job', 'Fit', 'Why'], rows: ticked.slice(0, 10).map((j) => [String(j.number), jobName(j), j.fit, external(j.reason, 90)]) },
  ];

  const writes = checkWriter(input.binding, profile).ok;
  const able = writes && describeLock(profile.lock, { now: input.now }).state === 'free';
  const actions = [];
  if (able && !covered) actions.push('Answer the questions about your earlier applications, so new jobs can be counted.');
  if (able && covered && ticked.length && env.canApply) actions.push(`Say “apply to all” to apply to the ${ticked.length} ticked ${ticked.length === 1 ? 'job' : 'jobs'}.`);
  if (able && waiting.length) actions.push('Answer what is waiting, by number.');
  if (able && listed.length) actions.push('Say “remove 4, 9” to drop jobs by number, or untick them in the Sheet.');
  if (able) actions.push('Say “find more” to keep searching.');
  if (!writes) actions.push('Continue on the machine that is set up as the writer.');
  if (!able) actions.push('Say “what’s my status?” to see where things stand.');

  return { ok: true, screen: renderScreen({ skill: 'Find', time: clock(input.now, profile.timeZone), items, tables, actions: actions.slice(0, 4) }) };
}

const COMMANDS = { check, lock, heartbeat: refresh, plan, trim, verify, report };
const canApplyHere = () => existsSync(new URL('../../tapjob-apply/SKILL.md', import.meta.url));

// What can still work when a step is refused.
const WAYS_ON = [
  [/writer/, 'Say “find jobs” on the machine that is set up as the writer.'],
  [/lock/, 'Once the other run has stopped, try again. Until then you can untick jobs in the Sheet.'],
];

export function find(command, input, options = {}) {
  const now = input?.now ?? new Date().toISOString();
  const env = { newId: options.newId ?? randomUUID, lockOptions: { root: options.lockRoot }, canApply: options.canApply ?? canApplyHere() };
  const blocked = (reason) => ({
    ok: false, reason,
    screen: renderScreen({
      skill: 'Find', time: clock(now), items: ['! Find cannot run', external(reason, 200), 'Nothing was changed'],
      actions: [WAYS_ON.find(([pattern]) => pattern.test(reason))?.[1] ?? 'Fix what is described above, then say “find jobs” again.'],
    }),
  });
  try {
    if (command === 'unlock') return unlock({ ...input, now }, env);
    if (!Object.hasOwn(COMMANDS, command)) return blocked('That step is not known.');
    return COMMANDS[command](read(input), { ...input, now }, env);
  } catch (error) {
    if (!(error instanceof TapjobError) && !(error instanceof Refusal)) throw error;
    return blocked(error.message);
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const result = find(process.argv[2], input);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

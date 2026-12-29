// Plans what a search writes to the Sheet and builds the Find screen. It reads
// the records from standard input and prints JSON. It opens no connection and never
// writes the Sheet itself: the caller makes the planned writes with the connected app and
// reads them back. The only files it touches are the local lock folder with its owner
// IDs, and what the project folder keeps of the run (kept.mjs).
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APPLICATION_HISTORY_TAB, missingInput, SCHEMA_VERSION, SCHEMA_VERSIONS, TABS, tabsForVersion, TapjobError } from '../../shared/lib/schema.mjs';
import { loadStore, peekSchemaVersion, simulateStore } from '../../shared/lib/store.mjs';
import { cloneJob, parseTable, assemblePages, encodeCell, encodeRecord } from '../../shared/lib/table.mjs';
import { cellUpdates, reconcileAppend } from '../../shared/lib/writes.mjs';
import { parseCell, isTime, isDate } from '../../shared/lib/values.mjs';
import { digestOf, uuidFrom } from '../../shared/lib/digest.mjs';
import { samePosting, canonicalUrl, priorAttempt, employerReservation, historyCovered, holders, MAIL_GAP, oneRoleRule, onlyMailGap, reservable, settleHistory, standing, toldApplied, unsettled, ANSWERS, HISTORY_OUTCOMES } from '../../shared/lib/history.mjs';
import { createHistoryIndex, describeHistoryQuestion, describeIntegrityIssue, describeSiteWarnings, lastRealDate, loadApplicationHistory, needsPerson, NOT_KEPT, notWholeJobs, planHistoryChange, plannedSavesOf, reconcileEvidenceLedger, v2HistoryQuestions, v2WarnedJobs } from '../../shared/lib/history-events.mjs';
import { batchesOf, orderedReleaseUpdate, pendingWarningReleases, picked, queue } from '../../shared/lib/job-state.mjs';
import { planReadableUpdates, readableTextsForStore } from '../../shared/lib/readable-status.mjs';
import { DISPATCHED } from '../../shared/lib/states.mjs';
import { checkWriter, checkAccount, checkSheet, claimLock, holdsLock, heartbeat, describeLock } from '../../shared/lib/writer.mjs';
import { claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { forgetKept, keepSave, lastSave, ownRun, retirePendingSave, stepBegins } from '../../shared/lib/claude-saves.mjs';
import { COME_BACK, copyFolderFault, hasPendingLedger, lacks, LEDGER_PENDING_REASON, proven } from '../../shared/lib/context.mjs';
import { acquireLocalLock, isLockBlock, localLockHolder, localLockState, lockErrorReason, NO_ROOT_REASON, releaseLocalLock, renewLocalLock, resolveLockRoot, standingLock } from '../../shared/lib/local-lock.mjs';
import { scopeApplies } from '../../shared/lib/answers.mjs';
import { employerKey } from '../../shared/lib/employers.mjs';
import { ALERT_SEARCH, ALERT_SEARCHES, inMailbox, mailSearches, sentFrom } from '../../shared/lib/mail-search.mjs';
import { forgetMailbox, mailboxFirst, ownMailbox } from '../../shared/lib/mailbox.mjs';
import { renderScreen, external, screenTime, savedZone } from '../../shared/lib/render.mjs';
import { alertSender, webUrl, employerUrl, currentThread, belowFloor, payAgainst, readCriteria, ending, endFault, lastOf, unread, isCut, isCurrency, asked, isOld, REQUIREMENTS, PAY_PERIODS, BASES, enoughFor, MINUTES, FITS, WIDTHS, SOURCE_KINDS } from './leads.mjs';
import { ONLY_MISSING, askedFor, endSearch, leftLines, openAfter, prepare, prove, settle as settleLists, settledIn, sourceName } from './handin.mjs';
import { changeSearch, searchOf, setSearchLedger, startSearch } from './kept.mjs';

const TAB_LIST = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
const NOT_THEIRS = 'No alert mail found, and nothing showed that this is your mailbox';
const UNEXPECTED_GAP = 'Earlier applications found although none were expected';
const WAIT_ELIGIBILITY = 'Waiting on eligibility';
const WAIT_HISTORY = 'Waiting on history';
const REFUSED = 'Removed: you do not meet a requirement · ';
const LOCATION = 'Does the location work for you?';
const UNCHECKED = 'Eligibility was not checked';
const UNCLEAR = 'An unclear requirement';
// Not requirements the person's answer can stand for on another posting.
const UNSHOWN = 'A requirement too long to show here';
const GENERAL = ' [general]';
const LOCAL = ' [this job only]';
const NOT_TICKED = 'Not ticked: ';
const HELD = 'Not verified: ';
const KIND_UNCHECKED = 'the kind of work was not compared';
const FINISH_KIND = 'Give `skipKind` as one of the kinds you skip, or `none`';
const NOTE = 'Note: ';
// No question can settle this one: somebody has to read it.
const CUT = 'could not be read to its end';
const ANSWERED = 'Answered yes: ';
const LOOKED = 'looked for at the employer: ';
const BY_PERSON = 'you added it';
const ONE_ROLE = 'another role at this employer is picked or open';
const UNMET = 'you do not meet a requirement';
const NOT_SAVED = [LOCATION, UNCHECKED, UNCLEAR, UNSHOWN];

class Refusal extends Error {
  constructor(reason, missing, code) {
    super(reason);
    this.missing = missing;
    this.code = code;
  }
}
const refuse = (reason, missing, code) => { throw new Refusal(reason, missing, code); };
// What only the agent can put right. The person is shown nothing.
class Correction extends Refusal {}
const correct = (reason, missing) => { throw new Correction(reason, missing); };
const need = (check) => (check.ok ? check : refuse(check.reason, check.missing));
const string = (v, limit = 500) => (typeof v === 'string' ? v.trim().slice(0, limit) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const named = (v) => /[\p{L}\p{N}]/u.test(v);

// ---- Reading and writing ----

function read(input, versions = SCHEMA_VERSIONS) {
  if (!input?.tabs) need(missingInput(['tabs']));
  const store = loadStore(input, { tabs: TAB_LIST, versions });
  const version = store.profile.schemaVersion ?? SCHEMA_VERSION;
  const tabList = version === 2 ? [...TAB_LIST, APPLICATION_HISTORY_TAB] : TAB_LIST;
  const values = {};
  const tables = Object.fromEntries(tabList.map((tab) => {
    const raw = assemblePages(tab, input.tabs[tab].pages);
    values[tab] = raw;
    return [tab, { ...parseTable(tab, raw, { version }), header: raw[0] }];
  }));
  const simulate = (plan, interpretsInput = false) => simulateStore(values, plan, { tabs: tabList, versions: [version], interpretsInput });
  return { store, tables, values, version, simulate };
}

function writer(ctx, input, runId) {
  const writes = { runId, appends: [], updates: [] };
  const options = { interpretsInput: input.interpretsInput === true, version: ctx.version };
  const cellsFor = (tab, id, changes) => cellUpdates(tab, ctx.tables[tab], id, changes, options).map((u) => ({ ...u, id }));
  const beforeUpdate = (tab, id, changes) => {
    const cells = cellsFor(tab, id, changes);
    if (!cells.length) return;
    writes.before ??= [];
    writes.before.push(...cells);
  };
  const append = (tab, record) => {
    let entry = writes.appends.find((a) => a.tab === tab);
    if (!entry) writes.appends.push(entry = { tab, records: [], rows: [] });
    entry.records.push(record);
    entry.rows.push(encodeRecord(tab, record, ctx.tables[tab].header, options));
  };
  const update = (tab, id, changes) => {
    writes.updates.push(...cellsFor(tab, id, changes));
  };
  const setProfile = (key, value, now) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const pending = writes.appends.find((a) => a.tab === 'Profile');
    const at = pending ? pending.records.findIndex((r) => r.key === key) : -1;
    if (at >= 0) {
      // Not in the Sheet yet: the row to add is changed, never added twice.
      pending.records[at] = { ...pending.records[at], value: text, updatedAt: now };
      pending.rows[at] = encodeRecord('Profile', pending.records[at], ctx.tables.Profile.header, options);
    } else if (ctx.tables.Profile.records.some((r) => r.key === key)) {
      writes.updates = writes.updates.filter((u) => u.tab !== 'Profile' || u.id !== key);
      update('Profile', key, { value: text, updatedAt: now });
    } else append('Profile', { key, value: text, scope: '', source: 'tapjob-find', updatedAt: now });
  };
  const reconcileReadable = (beforeStore, afterStore, opts) => planReadableUpdates(beforeStore, afterStore, cellsFor, opts);
  const addReadableBefore = (cells) => {
    if (!cells.length) return;
    writes.before ??= [];
    writes.before.push(...cells);
  };
  const addReadableAfter = (cells) => {
    if (cells.length) writes.updates.push(...cells);
  };
  return { writes, beforeUpdate, append, update, setProfile, reconcileReadable, addReadableBefore, addReadableAfter };
}

// ---- Checks ----

function preflight(ctx, input, { write = true } = {}) {
  const { profile } = ctx.store;
  const { binding } = input;
  if (!binding) need(checkWriter(binding, profile));
  need(checkAccount(profile.mailbox, input.accounts));
  need(checkSheet(binding, input.file, profile.mailbox));
  if (write) need(checkWriter(binding, profile));
  else if (!profile.profileId || binding.profileId !== profile.profileId) refuse('This machine is bound to another profile.');
  if (!profile.setupComplete) refuse('Setup is not finished.');
}

const same = (a, b) => a?.deviceId === b.deviceId && a?.runId === b.runId;
// Held already, never taken here: a lock this run lost is not taken back. Asking
// for it as its holder counts as activity.
function holdsLocal(sheetId, owner, options) {
  if (!same(localLockHolder(sheetId, options), owner)) return false;
  acquireLocalLock(sheetId, owner, options);
  return same(localLockHolder(sheetId, options), owner);
}
// For a claim: without the lock of a run that let go here and could not clear the Sheet.
const claimable = (profile, sheetId, options) => ({ ...profile, lock: standingLock(profile, sheetId, options) });
const isQuiet = (profile, now) => describeLock(profile.lock, { now }).state !== 'active';

function guard(ctx, input, env, runId = input.runId) {
  preflight(ctx, input);
  const owner = { deviceId: input.binding.deviceId, runId };
  const { profile } = ctx.store;
  if (!runId || !holdsLock(profile, owner) || !same(localLockHolder(input.binding.sheetId, env.lockOptions), owner)) refuse('This run does not hold the lock.');
  // `ending`: this run came back from a quiet time only to end (see holdLocks).
  if (profile.lock.ending) correct('This run was quiet for too long. It can only stop: run `unlock`, then start another.');
  // Another run may take over from one that was quiet. It searches on only after
  // it shows in both places that it is back.
  if (isQuiet(profile, input.now)) correct('This run was quiet for too long. Run `heartbeat`, make its writes, read the Sheet again and repeat this step.');
  if (!holdsLocal(input.binding.sheetId, owner, env.lockOptions)) refuse('This run does not hold the lock.');
  return owner;
}

// ---- Earlier applications ----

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
    if (!named(employer)) correct('Each earlier application needs an employer name.');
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
    if (!job || !ANSWERS.includes(outcome)) refuse('That answer about an earlier application could not be matched.');
    job.history = settleHistory(job.history, { outcome, date }, now);
  }
}

// Shared helper for `intakeV2` and `simulateWholeLedger`:
// computes Application evidence + release updates for a batch of planned v2 answers.
function answerReleaseCells(ctx, pendingAnswers, ansBefore, ansRows, { now, interpretsInput = false } = {}) {
  if (!pendingAnswers.length) return [];
  const encOpts = { interpretsInput, version: 2 };
  const evPreview = pendingAnswers.flatMap((a) => a.warningDenials.filter((d) => d.writeEvidence).flatMap((d) => cellUpdates('Applications', ctx.tables.Applications, d.applicationId, { evidence: d.evidence }, encOpts)));
  const blPreview = pendingAnswers.flatMap((a) => a.warningDenials.filter((d) => d.writeBlocker).flatMap((d) => cellUpdates('Applications', ctx.tables.Applications, d.applicationId, { blockers: d.blockers }, encOpts)));
  const afterHistory = ctx.simulate({
    before: ansBefore,
    appends: ansRows.length ? [{ tab: APPLICATION_HISTORY_TAB, rows: ansRows.map((r) => encodeRecord(APPLICATION_HISTORY_TAB, r, ctx.tables[APPLICATION_HISTORY_TAB].header, encOpts)) }] : [],
    updates: [...evPreview, ...blPreview],
  }, interpretsInput);
  const coveredNow = historyCovered(ctx.store.profile);
  const releases = [];
  for (const ans of pendingAnswers) {
    for (const rel of pendingWarningReleases(ctx.store, afterHistory, { ...ans, now, covered: coveredNow })) {
      releases.push({ ...rel, answerJobId: ans.jobId });
    }
  }
  return releases;
}

function evidenceLedgerEntry(jobId, saves) {
  return {
    jobId,
    baseStateDigest: saves[0].baseStateDigest,
    baseHistoryRows: saves[0].baseHistoryRows,
    stages: saves.map((s) => ({
      rows: s.rows,
      historyRows: s.historyRows,
      expectedWhole: s.expectedWhole,
    })),
  };
}

function intakeV2(ctx, jobs, history, env, now) {
  const { store } = ctx;
  const entriesByJob = new Map();
  const newJobIds = new Set();
  for (const entry of list(history?.entries)) {
    const employer = string(entry?.employer, 200);
    if (!named(employer)) correct('Each earlier application needs an employer name.');
    const identity = { employerKey: keyFor(jobs, employer), postingId: string(entry.postingId, 200), url: webUrl(entry.url), aliases: [] };
    const identified = Boolean(identity.postingId || identity.url);
    const known = HISTORY_OUTCOMES.includes(entry.disposition);
    const role = string(entry.role, 200);
    const record = {
      source: string(entry.evidence, 200) || 'earlier records',
      date: isDate(entry.date) || isTime(entry.date) ? entry.date : '',
      outcome: known ? entry.disposition : 'uncertain',
      confidence: identified && known && entry.confidence === 'confirmed' ? 'confirmed' : 'ambiguous',
      role,
    };
    let job = identified
      ? jobs.find((j) => samePosting(j, identity))
      : jobs.find((j) => j.employerKey === identity.employerKey && !j.postingId && !j.url && j.title === role);
    if (!job) {
      job = blankJob(env.newId(), {
        employer, ...identity, title: role, source: 'earlier history',
        historyRows: '', applicationStatus: '', employerHistory: '',
      });
      jobs.push(job);
      newJobIds.add(job.jobId);
    }
    let bucket = entriesByJob.get(job.jobId);
    if (!bucket) entriesByJob.set(job.jobId, (bucket = []));
    bucket.push(record);
  }

  const resolutions = list(history?.resolutions);
  const resolvedIds = new Set();
  const missingMarkJobs = [];
  for (const res of resolutions) {
    const job = store.jobs.find((j) => j.jobId === res?.jobId);
    if (!job || !ANSWERS.includes(res?.outcome) || resolvedIds.has(job.jobId)) {
      refuse('That answer about an earlier application could not be matched.');
    }
    if (entriesByJob.has(job.jobId)) {
      refuse('Cannot add new history entries and answer about the same job in one step.');
    }
    if (typeof res.mark !== 'string' || !res.mark.trim()) {
      missingMarkJobs.push(job);
    }
    resolvedIds.add(job.jobId);
  }
  if (missingMarkJobs.length) {
    return {
      staleMarks: true,
      code: 'STALE_MARK',
      reason: 'Each version 2 history answer needs the mark from the question. Show the current records in `ask` and send the answer again with its `mark`.',
      ask: missingMarkJobs.map((job) => describeHistoryQuestion(store, job, { now, includeEntries: true })),
    };
  }

  const sheetIndex = createHistoryIndex(store);
  const newJobHistoryRows = [];
  const evidenceEntries = [];
  const allPlannedRows = [];
  const pendingAnswers = [];
  const answerBeforeCells = [];
  const answerRows = [];

  for (const [jobId, entries] of entriesByJob) {
    const workingJob = jobs.find((j) => j.jobId === jobId);
    if (newJobIds.has(jobId)) {
      const planned = planHistoryChange(store, workingJob, { kind: 'init', entries }, { now, sheetIndex });
      if (!planned.ok && planned.code === 'STALE_MARK') {
      return {
        staleMarks: true,
        code: 'STALE_MARK',
        reason: planned.reason,
        ask: [describeHistoryQuestion(store, storeJob, { now, includeEntries: true })],
      };
    }
    if (!planned.ok) refuse(planned.reason);
      const { first } = plannedSavesOf(planned);
      workingJob.historyRows = first?.historyRows ?? planned.historyRows;
      if (first?.rows.length) {
        newJobHistoryRows.push(...first.rows);
        allPlannedRows.push(...first.rows);
        sheetIndex.register(first.rows);
      }
    } else {
      const storeJob = store.jobs.find((j) => j.jobId === jobId);
      const planned = planHistoryChange(store, storeJob, { kind: 'evidence', entries }, { now, sheetIndex });
      if (!planned.ok && planned.code === 'STALE_MARK') {
      return {
        staleMarks: true,
        code: 'STALE_MARK',
        reason: planned.reason,
        ask: [describeHistoryQuestion(store, storeJob, { now, includeEntries: true })],
      };
    }
    if (!planned.ok) refuse(planned.reason);
      const { saves } = plannedSavesOf(planned);
      if (saves.length) {
        evidenceEntries.push(evidenceLedgerEntry(jobId, saves));
        let finalHistoryRows = storeJob.historyRows;
        for (const s of saves) {
          if (s.rows.length) {
            allPlannedRows.push(...s.rows);
            sheetIndex.register(s.rows);
          }
          if (s.historyRows !== undefined) finalHistoryRows = s.historyRows;
        }
        workingJob.historyRows = finalHistoryRows;
      }
    }
  }

  for (const res of resolutions) {
    const storeJob = store.jobs.find((j) => j.jobId === res.jobId);
    const workingJob = jobs.find((j) => j.jobId === res.jobId);
    const planned = planHistoryChange(store, storeJob, { kind: 'answer', outcome: res.outcome, date: res.date, mark: res.mark }, { now, sheetIndex });
    if (!planned.ok && planned.code === 'UNCOPIED_OLD_HISTORY') {
      const copy = planHistoryChange(store, storeJob, { kind: 'oldCell' }, { now, sheetIndex });
      if (!copy.ok) refuse(copy.reason);
      return { uncopied: true, code: planned.code, reason: planned.reason, jobId: res.jobId, copy };
    }
    if (!planned.ok && planned.code === 'STALE_MARK') {
      return {
        staleMarks: true,
        code: 'STALE_MARK',
        reason: planned.reason,
        ask: [describeHistoryQuestion(store, storeJob, { now, includeEntries: true })],
      };
    }
    if (!planned.ok) refuse(planned.reason);
    const { saves, first } = plannedSavesOf(planned);
    if (saves.length) {
      evidenceEntries.push(evidenceLedgerEntry(res.jobId, saves));
    }
    if (first) {
      if (first.historyRows !== undefined && first.historyRows !== storeJob.historyRows) {
        workingJob.historyRows = first.historyRows;
        answerBeforeCells.push(...cellUpdates('Jobs', ctx.tables.Jobs, res.jobId, { historyRows: first.historyRows }, { version: 2 }));
      }
      if (first.rows.length) {
        allPlannedRows.push(...first.rows);
        answerRows.push(...first.rows);
        sheetIndex.register(first.rows);
      }
      pendingAnswers.push({ jobId: res.jobId, outcome: res.outcome, mark: res.mark, warningDenials: first.warningDenials ?? [] });
    }
  }

  // Simulate post-history applications through the real loader for decisions, and fix
  // the exact ordered release cells (`blockers`, `updatedAt`, `nextAction`, `state`) once in the ledger.
  let simApps = store.applications;
  const releaseCells = [];
  if (pendingAnswers.length) {
    const releases = answerReleaseCells(ctx, pendingAnswers, answerBeforeCells, answerRows, { now });
    const relUpdates = [];
    for (const rel of releases) {
      const origApp = store.applications.find((a) => a.applicationId === rel.applicationId);
      if (rel.writeEvidence) {
        relUpdates.push(...cellUpdates('Applications', ctx.tables.Applications, rel.applicationId, { evidence: rel.evidence }, { version: 2 }));
        releaseCells.push({ tab: 'Applications', id: rel.applicationId, header: 'evidence', was: origApp.evidence, want: rel.evidence, answerJobId: rel.answerJobId });
      }
      if (rel.releaseChanges) {
        const ordered = orderedReleaseUpdate(rel.releaseChanges, now);
        relUpdates.push(...cellUpdates('Applications', ctx.tables.Applications, rel.applicationId, ordered, { version: 2 }));
        for (const [header, want] of Object.entries(ordered)) {
          releaseCells.push({ tab: 'Applications', id: rel.applicationId, header, was: origApp[header], want, answerJobId: rel.answerJobId });
        }
      }
    }
    simApps = ctx.simulate({
      before: answerBeforeCells,
      appends: answerRows.length ? [{ tab: APPLICATION_HISTORY_TAB, rows: answerRows.map((r) => encodeRecord(APPLICATION_HISTORY_TAB, r, ctx.tables[APPLICATION_HISTORY_TAB].header, { version: 2 })) }] : [],
      updates: relUpdates,
    }).applications;
  }
  const loaded = loadApplicationHistory(jobs, [...(store.applicationHistory ?? []), ...allPlannedRows]);
  return {
    uncopied: false,
    newJobHistoryRows,
    evidenceEntries,
    releaseCells,
    working: { ...store, jobs, applications: simApps, applicationHistory: loaded.rows, historyIntegrity: loaded.integrity },
  };
}

// The sources whose range nobody knows: not read, or without both dates.
const hasRange = (s) => s.read === true && isDate(s.from) && isDate(s.to);
const NO_RANGE = /^(?:Not read|Time range unknown): (.+)$/;
const openEnded = (saved) => saved?.undated ?? list(saved?.gaps).flatMap((gap) => NO_RANGE.exec(gap)?.[1] ?? []);
// The first day an earlier application can have been made, or null when that is
// not known. A search of mail that starts too late would miss one.
const earliestDate = (dates) => dates.filter((d) => isDate(d) || isTime(d)).map((d) => new Date(d).toISOString().slice(0, 10)).sort()[0] ?? null;
const resolutionDates = (resolutions) => list(resolutions).filter((r) => r?.outcome !== 'notApplied').map((r) => r?.date);
const knownDatesOf = (profile, store) => [profile.historyCoverage?.from, profile.historyCoverage?.first, profile.historyCoverage?.told, ...store.jobs.flatMap((j) => j.history.map((h) => h.date)), ...store.applications.map((a) => a.attemptedAt)];

function firstDay({ from, undated, first }, dates) {
  if (first) return earliestDate([first, from, ...dates]);
  if (!isDate(from) || undated.length) return null;
  return earliestDate([from, ...dates]);
}

function checkFirstApplied(history, now) {
  const first = history?.firstApplied;
  if (first !== undefined && !(isDate(first) && Date.parse(first) <= Date.parse(now) + 86400000)) {
    correct('`history.firstApplied` is a date such as `2025-01-31`, not in the future.');
  }
}

const mailComplete = (history) => history?.mail?.checked === true && history.mail.complete === true;
// own: the searches were made in the person's own mailbox. If that was not shown, their
// word stands for it, in `mail.noMail`.
function coverage(previous, history, jobs, applications, own) {
  const given = history ?? {};
  const sources = list(given.sources).filter((s) => string(s?.name));
  const mailRead = mailComplete(given) && (own || Boolean(string(given.mail.noMail)));
  const read = sources.filter(hasRange).map((s) => string(s.name));
  const settled = new Set([...list(given.resolvedGaps), ...read.flatMap((n) => [`Not read: ${n}`, `Time range unknown: ${n}`]), ...(mailRead ? [MAIL_GAP] : [])]);
  const gaps = new Set(list(previous?.gaps).filter((g) => !settled.has(g)));
  for (const source of sources) {
    if (source.read !== true) gaps.add(`Not read: ${string(source.name)}`);
    else if (!hasRange(source)) gaps.add(`Time range unknown: ${string(source.name)}`);
  }
  if (!mailRead) gaps.add(MAIL_GAP);
  for (const gap of list(given.gaps)) if (string(gap)) gaps.add(string(gap));
  const found = applications.length > 0 || jobs.some((j) => j.history.some((h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous'));
  if (given.noPriorHistory === true && found) gaps.add(UNEXPECTED_GAP);
  const names = [...new Set([...list(previous?.sources), ...sources.map((s) => string(s.name))])];
  const dates = (key) => [previous?.[key], ...sources.map((s) => s[key])].filter((d) => isDate(d)).sort();
  const confirmed = previous?.confirmed === true || (given.answered === true && (names.length > 0 || given.noPriorHistory === true));
  const first = given.firstApplied ?? previous?.first;
  const told = earliestDate([previous?.told, ...resolutionDates(given.resolutions)]);
  return {
    confirmed, confirmedNoPriorHistory: !found && (given.noPriorHistory === true || previous?.confirmedNoPriorHistory === true),
    sources: names, from: dates('from')[0] ?? '', to: dates('to').at(-1) ?? '', ...(first && { first }), ...(told && { told }), gaps: [...gaps],
    // Kept apart: the person may let a gap go, and its range is still unknown.
    undated: [...new Set([...openEnded(previous).filter((name) => !read.includes(name)), ...sources.filter((s) => !hasRange(s)).map((s) => string(s.name))])],
  };
}

// ---- Leads ----

function normalize(lead, jobs, now, ignored, skipKinds) {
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
  const open = trusted ? lead.destination.open : undefined;
  const { list: ownList, unread: notRead } = lead.lookedUp ?? {};
  const looked = webUrl(ownList) ? 'not on its own list' : string(notRead, 150) ? `its own list was not read, ${string(notRead, 150)}` : '';
  const find = webUrl(ownList) ? 'Nothing more now' : looked ? 'Open it yourself to see whether it is open' : 'Find the job on the employer’s own page or application system and read it there. If it is not there, say in `lookedUp` where you looked';
  // Nobody could read it, so nothing else was to be compared.
  const doubts = open === false ? [] : !trusted && looked && !webUrl(ownList) ? [{ why: 'not read on the employer’s own page', finish: find }] : [
    [!trusted, 'not read on the employer’s own page', find],
    [trusted && open !== true, 'not seen to be open', looked ? find : 'Open the posting and see whether it takes applications'],
    [!isTime(lead.checkedAt), 'not said when it was read', 'Give `checkedAt`'],
    [!['yes', 'near', 'no'].includes(lead.titleMatch), 'the title was not compared', 'Say in `titleMatch` whether it is one of the wanted jobs'],
    [!['yes', 'no', 'unknown'].includes(lead.locationMatch), 'the location was not compared', 'Say in `locationMatch` whether it works for the person'],
    [!FITS.includes(lead.fit), 'the duties were not compared', 'Say in `fit` how the duties match'],
    [lead.sourceKind === 'thread' && !currentThread(lead.thread, now), 'the hiring thread is old or was not checked', 'Find the job in the current thread or on the employer’s own page'],
    [Boolean(lead.postedAt) && isOld(lead.postedAt, now) && !string(lead.openSign), `posted ${string(lead.postedAt).slice(0, 10)}`, 'See it on the employer’s job list today or open its form, and say so in `openSign`'],
  ].filter(([doubt]) => doubt).map(([, why, finish]) => ({ why, finish }));
  const kindUnchecked = trusted && open === true && skipKinds && lead.skipKind !== 'none' && !skipKinds.includes(lead.skipKind);
  if (kindUnchecked) doubts.push({ why: KIND_UNCHECKED, finish: FINISH_KIND });
  return {
    lead, employer, employerKey: keyFor(jobs, employer), postingId, url, aliases, doubts, looked,
    kindUnchecked,
    lookUp: !looked && open !== false && (!trusted || open !== true),
    verification: open === false ? 'closed' : doubts.length ? 'unverified' : 'verified',
  };
}

// Every reading of one posting is one job, also when only a third reading or a row
// in the Sheet connects two of them. `readings` are those from the employer's own
// page, newest first whatever order they came in. A closed one without a time
// counts as the newest.
function group(leads, jobs) {
  let groups = [];
  for (const lead of leads) {
    const rows = jobs.filter((job) => samePosting(job, lead));
    const joins = (g) => g.members.some((other) => samePosting(other, lead)) || g.rows.some((job) => rows.includes(job));
    const joined = groups.filter(joins);
    groups = [...groups.filter((g) => !joined.includes(g)), { members: [...joined.flatMap((g) => g.members), lead], rows: [...joined.flatMap((g) => g.rows), ...rows] }];
  }
  const shut = (m) => (m.verification === 'closed' ? 1 : 0);
  return groups.map(({ members }) => {
    const sorted = members.map((m) => [m, JSON.stringify(m.lead)])
      .sort(([a, x], [b, y]) => (readAt(a) === readAt(b) ? 0 : readAt(b) - readAt(a)) || shut(b) - shut(a) || (x < y ? -1 : x > y ? 1 : 0)).map(([m]) => m);
    const direct = sorted.filter((m) => m.verification !== 'unverified');
    const pending = sorted.filter((m) => m.kindUnchecked && (!direct.length || readAt(m) >= readAt(direct[0])));
    const closed = direct[0]?.verification === 'closed' && pending.length && readAt(direct[0]) >= readAt(pending[0]);
    const readings = pending.length && !closed ? [...pending, ...direct] : direct.length ? direct : sorted.slice(0, 1);
    return { ...readings[0], members, readings };
  });
}
const readAt = ({ lead, verification }) => (isTime(lead.checkedAt) ? Date.parse(lead.checkedAt) : verification === 'closed' ? Infinity : -Infinity);

// What several readings of one posting say together, as if one had said it all:
// each thing it asks for once, with the strictest answer, and everything else as
// the newest gives it. A part that a reading left out says nothing.
function together(readings) {
  const leads = readings.map(({ lead }) => lead);
  const [newest] = leads;
  if (leads.length === 1) return newest;
  // `order` is from the strictest word. Any other word is unknown.
  const strictest = (items, keyOf, field, order) => {
    const kept = new Map();
    for (const item of items) {
      const said = { ...item, [field]: order.includes(item?.[field]) ? item[field] : 'unknown' };
      const before = kept.get(keyOf(item));
      kept.set(keyOf(item), !before ? said : {
        ...before, [field]: order.indexOf(said[field]) < order.indexOf(before[field]) ? said[field] : before[field],
        ...(before.general === undefined && said.general === undefined ? {} : { general: before.general === true && said.general === true }),
        ...(before.hard === undefined && said.hard === undefined ? {} : { hard: before.hard === true || said.hard === true }),

      });
    }
    return [...kept.values()];
  };
  const all = (pick) => {
    const given = leads.map(pick).filter(Array.isArray);
    return given.length ? given.flat() : undefined;
  };
  const STATUS = ['unmet', 'unknown', 'met'];
  const eligibility = all((lead) => lead.eligibility);
  const mustHaves = all((lead) => lead.mustHaves);
  const allCut = leads.every(isCut);
  const requirements = Object.fromEntries([...Object.keys(REQUIREMENTS), 'staffing'].map((name) => {
    // One that was not read to its end says nothing of what it does not name.
    const given = leads.filter((lead) => !unread(lead).includes(name)).map((lead) => lead.requirements[name] ?? (isCut(lead) && !allCut ? undefined : 'none')).filter((value) => value !== undefined);
    const asks = given.flat().filter((value) => value !== 'none');
    if (!asks.length) return [name, given.length ? 'none' : undefined];
    return [name, name === 'staffing' ? [...new Set(asks)].join(', ') : strictest(asks, ({ asks: what }) => normal(what), 'status', STATUS)];
  }));
  const places = new Set(leads.map((lead) => country(lead.jurisdiction)).filter(Boolean));
  return {
    ...newest, requirements: { ...requirements, ...(allCut && { rest: 'unread' }) },
    eligibility: eligibility && strictest(eligibility, (item) => `${item?.topic ?? ''} ${normal(questionOf(item?.question))}`, 'status', STATUS),
    mustHaves: mustHaves && strictest(mustHaves, (item) => normal(questionOf(item?.requirement)), 'met', ['no', 'unknown', 'yes']),
    // An answer for one country is not used when the readings name two.
    jurisdiction: places.size === 1 ? [...places][0] : '',
    locationMatch: leads.some((lead) => lead.locationMatch === 'unknown') ? 'unknown' : newest.locationMatch,
    fit: FITS.findLast((fit) => leads.some((lead) => lead.fit === fit)) ?? newest.fit,
    pay: leads.map((lead) => lead.pay).find(isPaid) ?? newest.pay,
  };
}

function mergeAliases(job, lead) {
  const seen = new Set([job.url, ...job.aliases].filter(Boolean).map(canonicalUrl));
  for (const url of lead.members.flatMap((m) => [m.url, ...m.aliases]).filter(Boolean)) {
    if (seen.has(canonicalUrl(url))) continue;
    seen.add(canonicalUrl(url));
    job.aliases = [...job.aliases, url];
  }
}

// A posting's own words never form a reserved marker in a reason.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
function noteOf(raw) {
  const flat = (typeof raw === 'string' ? raw : '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, 500).replace(/·/g, '-')
    .replace(/\[\s*general\s*\]/gi, '(general)').replace(/\[\s*this job only\s*\]/gi, '(this job only)');
  return /^(waiting\s+on|removed\s*:|not\s+(ticked|verified)\s*:|note\s*:|answered\s+yes\s*:)/i.test(flat) ? `Posting note: ${flat}` : flat;
}

function facts(job, found) {
  const { lead } = found;
  const pay = lead.pay ?? {};
  Object.assign(job, {
    title: string(lead.title, 200), location: string(lead.location, 200), postingId: found.postingId || job.postingId,
    url: found.url || job.url, source: string(lead.source, 120), checkedAt: isTime(lead.checkedAt) ? lead.checkedAt : null,
    verification: found.verification, payMin: Number.isFinite(pay.min) ? pay.min : null, payMax: Number.isFinite(pay.max) ? pay.max : null,
    currency: isCurrency(pay.currency) ? pay.currency : '', period: PAY_PERIODS.includes(pay.period) ? pay.period : '', basis: BASES.includes(pay.basis) ? pay.basis : '',
    fit: FITS.includes(lead.fit) ? lead.fit : '', reason: noteOf(lead.reason),
  });
}

// What a person is asked, as kept in a reason. A question is shown whole or not
// at all: one too long to show, or beyond the most shown, becomes UNSHOWN, which
// is never saved and never covered by a plain yes.
const MAX_QUESTION = 200;
const MAX_QUESTIONS = 10;
const normal = (v) => v.trim().replace(/\s+/g, ' ').toLowerCase();
const placeholder = (question) => NOT_SAVED.some((p) => normal(p) === normal(question));
const country = (v) => (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v.trim()) ? v.trim().toUpperCase() : '');

function questionOf(raw) {
  if (typeof raw !== 'string') return UNCLEAR;
  const flat = raw.replace(/\s+/g, ' ').trim().replace(/·/g, '-').replace(/;/g, ',').replace(/\[/g, '(').replace(/\]/g, ')');
  if (!flat) return UNCLEAR;
  return flat.length > MAX_QUESTION ? UNSHOWN : flat;
}
// Whether the question had to be changed to be kept. Its original is not kept,
// so it is answered for its job only and never saved or reused.
function altered(raw) {
  if (typeof raw !== 'string') return false;
  const flat = raw.replace(/\s+/g, ' ').trim();
  return Boolean(flat) && questionOf(raw) !== flat;
}
// The key of a saved answer is the whole normalized question.
const fieldOf = (question) => `eligibility/${normal(question)}`;

function unanswered(lead) {
  const items = [];
  const add = (question, general = false, local = false) => {
    const same = items.find((i) => normal(i.question) === normal(question));
    if (!same) items.push({ question, general: general && !local, local });
    else if (local && !same.local) Object.assign(same, { local: true, general: false });
  };
  if (lead.locationMatch !== 'yes') add(LOCATION);
  if (!Array.isArray(lead.eligibility)) add(UNCHECKED);
  else {
    const where = country(lead.jurisdiction);
    for (const item of lead.eligibility) {
      if (item?.status === 'met') continue;
      const question = questionOf(item?.question);
      const local = altered(item?.question);
      add(question, Boolean(where) && item?.general === true && !placeholder(question) && !local, local);
    }
  }
  return items;
}
const shown = (items) => (items.length > MAX_QUESTIONS ? [...items.slice(0, MAX_QUESTIONS - 1), { question: UNSHOWN, general: false }] : items);

const waitReason = (jurisdiction, items) => `${WAIT_ELIGIBILITY} (${jurisdiction || '-'}): ${shown(items).map((i) => i.question + (i.local ? LOCAL : '') + (i.general ? GENERAL : '')).join('; ')}`;
const WAITING = /^Waiting on eligibility \(([A-Z]{2}|-)\): (.*?)(?: · (.*))?$/s;
// What a job waits on, from its reason. A reason from before this format keeps
// its text whole: it can be answered for that one job and nothing more. A job
// removed after a no keeps its questions behind its removal.
function heldFor(reason) {
  const refused = reason.startsWith(REFUSED);
  const text = refused ? reason.slice(REFUSED.length) : reason;
  const found = WAITING.exec(text);
  const items = found?.[2].split('; ').map((q) => {
    const general = q.endsWith(GENERAL);
    const rest = general ? q.slice(0, -GENERAL.length) : q;
    const local = rest.endsWith(LOCAL);
    return { question: local ? rest.slice(0, -LOCAL.length) : rest, general, local };
  });
  if (found && items.every((i) => i.question.trim())) return { legacy: false, jurisdiction: found[1] === '-' ? '' : found[1], items, note: found[3] ?? '', refused };
  if (!text.startsWith(WAIT_ELIGIBILITY)) return null;
  const [first, ...rest] = text.split(' · ');
  return { legacy: true, jurisdiction: '', items: [], text: first, note: rest.join(' · '), refused };
}
const withNote = (held, items) => noted(waitReason(held.jurisdiction, items), held.note);
const questionsOf = (held) => (held.legacy ? [held.text] : held.items.map((i) => i.question));

// What the person has already said about this question here: yes, no, or
// 'ask' when the saved rows disagree. Another country, another employer, an
// unknown country and another wording never match. A row kept for every
// employer in a country serves only a posting that marks the question general.
function savedAnswer(answers, { question, general }, where, employerKey) {
  const field = fieldOf(question);
  const rows = answers.filter(({ scope, choices }) => scope.field === field && !choices.length && scope.reuse === 'reusable'
    && (where
      ? scope.jurisdiction === where && ((Array.isArray(scope.recipient) && scope.recipient.includes(employerKey)) || (general && scope.recipient === 'any'))
      : scope.jurisdiction === '' && Array.isArray(scope.recipient) && scope.recipient.includes(employerKey)));
  const values = new Set(rows.map((a) => normal(a.value)).filter(Boolean));
  if (!values.size) return null;
  const [only] = values;
  return values.size === 1 && ['yes', 'no'].includes(only) ? only : 'ask';
}

// What setup asked by country already answers two requirements. Only the agent
// says which posting asks for one, in `topic`: nothing is read from the words of a
// posting. Anything but a plain yes or no is the person's own wording, and nobody
// guesses at it.
const SETUP = { workAuthorization: ['workAuthorization', 'yes'], noSponsorship: ['sponsorshipRequired', 'no'] };
function setupAnswer(answers, item, where, employerKey) {
  if (!where || !Object.hasOwn(SETUP, String(item?.topic))) return null;
  const [field, wanted] = SETUP[item.topic];
  const values = new Set(answers.filter(({ scope }) => scope.field === field && scopeApplies(scope, { jurisdiction: where, employerKey })).map((a) => normal(a.value)).filter(Boolean));
  const [only] = values;
  return values.size === 1 && ['yes', 'no'].includes(only) ? (only === wanted ? 'met' : 'unmet') : null;
}

// The posting's own judgments, with what the person already answered. An answer
// fills in only what is unknown. One that disagrees with the posting asks again.
// `here` are the questions answered yes for this one job.
function settle(items, jurisdiction, employerKey, answers, here = []) {
  if (!Array.isArray(items)) return items;
  const where = country(jurisdiction);
  return items.map((item) => {
    const question = questionOf(item?.question);
    const saved = placeholder(question) ? null : altered(item?.question) ? here.some((q) => normal(q) === normal(question)) && 'yes'
      : savedAnswer(answers, { question, general: Boolean(where) && item?.general === true }, where, employerKey);
    if (saved === 'ask') return item.status === 'met' ? { ...item, status: 'unknown' } : item;
    const known = [saved && (saved === 'yes' ? 'met' : 'unmet'), setupAnswer(answers, item, where, employerKey)].filter(Boolean);
    if (!known.length) return item;
    const said = ['met', 'unmet'].includes(item.status) ? [item.status, ...known] : known;
    return { ...item, status: new Set(said).size === 1 ? said[0] : 'unknown' };
  });
}

const isPaid = (pay) => Number.isFinite(pay?.min) || Number.isFinite(pay?.max);

// One reading of a posting with the person's answers: what it asks them, what
// keeps it unticked and what is only worth knowing. What it asks for by name and
// nobody claimed is asked in the widest search, and keeps the job unticked in the
// others. What the person does not have keeps it unticked in every one. A level
// they never spoke of does neither. `asking` are questions the job already waits
// on: they stay questions in every width. `here`: see `settle`.
function weigh(lead, employerKey, answers, width, { asking = [], here = [], floor } = {}) {
  const eligibility = settle(lead.eligibility, lead.jurisdiction, employerKey, answers, here);
  const paid = payAgainst(lead.pay, floor);
  const pay = paid.unclear ? [{ name: 'pay', question: `Does this pay suit you: ${paid.said}?`, status: 'unknown', general: false, asks: `pays ${paid.said}` }] : [];
  // Another name than the person gave, for work that may suit them: they say. Their answer is
  // about them, so it serves every employer.
  const title = lead.titleMatch === 'near' ? [{ name: 'title', question: `Would you also take a job called “${string(lead.title, 120)}”?`, status: 'unknown', general: true, asks: 'only a near title' }] : [];
  const reqs = settle(asked(lead), lead.jurisdiction, employerKey, answers, here);
  const all = [...reqs, ...settle([...title, ...pay], lead.jurisdiction, employerKey, answers, here)];
  // In the widest search what they did before, and a degree that is only listed, never keep a job from them,
  // as with a must-have that the résumé does not show: it is only said. Nothing is claimed for them.
  const softDegree = (item) => item.name === 'degree' && !item.hard && item.status !== 'met' && width === 'everything';
  const isPast = (item) => softDegree(item) || (item.name === 'years' && item.status !== 'met' && width === 'everything' && !asking.some((q) => normal(q) === normal(questionOf(item.question))));
  const nonSoft = new Set([...list(eligibility), ...all.filter((item) => !softDegree(item))].map((item) => normal(questionOf(item?.question))));
  const softDegrees = reqs.filter(softDegree).map((item) => questionOf(item.question)).filter((q) => !placeholder(q) && !nonSoft.has(normal(q)));
  const wanted = all.filter((item) => !isPast(item));
  const lacking = wanted.filter((item) => item.status === 'unmet');
  const unclear = wanted.filter((item) => item.status !== 'met' && item.status !== 'unmet');
  const open = unclear.filter((item) => item.name !== 'level');
  const isAsked = ({ question }) => (width === 'everything' && !lacking.length) || asking.some((q) => normal(q) === normal(questionOf(question)));
  const against = [...lacking, ...open.filter((item) => !isAsked(item))];
  const own = ['title', 'pay'];
  const short = against.filter((item) => !own.includes(item.name)).map((item) => questionOf(item.asks));
  const staffing = string(lead.requirements?.staffing, 150) || 'none';
  const why = [...(short.length ? [`asks for ${short.join(', ')}`] : []), ...against.filter((item) => own.includes(item.name)).map((item) => questionOf(item.asks)), ...(staffing === 'none' ? [] : [questionOf(staffing)])];
  const compared = Array.isArray(lead.mustHaves);
  const missing = list(lead.mustHaves).filter((m) => m?.met !== 'yes').map((m) => questionOf(m?.requirement));
  const notShown = [...new Set([...all.filter(isPast).map((item) => questionOf(item.asks)), ...missing])];
  const must = notShown.length ? [`not shown: ${notShown.join(', ')}`] : [];
  const level = unclear.filter((item) => item.name === 'level').map((item) => questionOf(item.asks));
  return {
    // Open questions are kept with the others: one answer settles either kind.
    questions: unanswered({ ...lead, eligibility: Array.isArray(eligibility) ? [...eligibility, ...open.filter(isAsked)] : eligibility }),
    found: [...list(eligibility), ...all],
    softDegrees,
    unmet: list(eligibility).some((item) => item?.status === 'unmet'),
    against: [
      ...(isCut(lead) ? [CUT] : []),
      ...(why.length ? [why.join(', ')] : []),
      ...(width === 'everything' ? [] : compared ? must : ['its must-haves were not compared']),
      ...(width === 'best' && lead.fit !== 'strong' ? ['not a strong match'] : []),
    ],
    notes: [
      ...(level.length ? [`asks for ${level.join(', ')}`] : []),
      ...(width === 'everything' ? must : []),
      ...(isPaid(lead.pay) ? [] : ['pay not stated']),
      ...(paid.starts ? ['pay starts below your floor'] : []),
    ],
  };
}

const metAll = (lead) => Array.isArray(lead.mustHaves) && lead.mustHaves.every((m) => m?.met === 'yes');
const noted = (prefix, reason) => (reason ? `${prefix} · ${reason}` : prefix);
const both = (...parts) => parts.filter(Boolean).join(' · ');
// A reason is kept in parts: what a job waits on, the line on it, its notes, and
// each thing that keeps it unticked.
const partsOf = (reason, start) => reason.split(' · ').filter((part) => part.startsWith(start)).map((part) => part.slice(start.length));
const isUnticked = (reason) => partsOf(reason, NOT_TICKED).length > 0;
const plainReason = (reason) => reason.split(' · ').slice(reason.startsWith('Waiting on') ? 1 : 0)
  .filter((part) => ![NOT_TICKED, NOTE, HELD, ANSWERED, 'Removed: '].some((start) => part.startsWith(start))).join(' · ');
const lined = (line, notes, against = [], mine = []) => both(line, notes.length ? NOTE + notes.join(', ') : '', mine.length ? ANSWERED + mine.join('; ') : '', ...against.map((why) => NOT_TICKED + why));
// What the person answered yes for this one job. Kept on its row, as no other job
// may use it.
const answeredHere = (reason) => partsOf(reason, ANSWERED).flatMap((part) => part.split('; '));
function remember(reason, questions) {
  if (!questions.length) return reason;
  const rest = reason.split(' · ').filter((part) => part && !part.startsWith(ANSWERED));
  return [...rest, ANSWERED + [...new Set([...answeredHere(reason), ...questions])].join('; ')].join(' · ');
}

// Where an open job stands, said here only: for a new one, one read again and one
// the person answered. It waits while a question is open, and stays unticked with
// every reason in `text`. Otherwise it is ready for `tick`, and true comes back.
function place(job, where, questions, text) {
  Object.assign(job, { selected: false, verification: questions.length ? 'unverified' : 'verified', reason: questions.length ? noted(waitReason(where, questions), text) : text });
  return !questions.length && !isUnticked(text);
}
// What earlier applications and other roles at its employer say against a job. It
// loses its tick to them, with the reason. Returns the ones to ask about.
function bar(store, jobs, job, now) {
  const { past, prior, taken } = standing(store, jobs, job, { now });
  if (past.length) Object.assign(job, { selected: false, reason: job.reason.startsWith(WAIT_HISTORY) ? job.reason : noted(`${WAIT_HISTORY}: confirm the earlier application`, job.reason) });
  else if (prior) Object.assign(job, { selected: false, reason: both(job.reason, `${NOT_TICKED}you applied to it before`) });
  else if (taken.reserved) Object.assign(job, { selected: false, reason: both(job.reason, `${NOT_TICKED}${ONE_ROLE}`) });
  return !past.length && taken.reserved && taken.ask ? taken.by : [];
}
// A posting read as closed that is open after all. On the list still open to change
// the reading had taken its tick, so it gets that back unless something speaks against
// it. Elsewhere the tick stayed, and goes only when its employer has another role
// picked or open by now.
function reopen(store, jobs, job, now, open) {
  const waits = heldFor(job.reason);
  job.verification = waits ? 'unverified' : 'verified';
  if (job.dismissed || waits) return;
  const rows = store.applications.filter((a) => a.jobId === job.jobId);
  if (open && !rows.length) {
    if (!isUnticked(job.reason) && !job.reason.startsWith(WAIT_HISTORY)) {
      job.selected = true;
      bar(store, jobs, job, now);
    }
  } else if (job.selected && !rows.some((a) => DISPATCHED.includes(a.state)) && standing(store, jobs, job, { now }).taken.reserved) {
    Object.assign(job, { selected: false, reason: both(job.reason, `${NOT_TICKED}${ONE_ROLE}`) });
  }
}
// The one place that ticks, and only what nothing speaks against.
function tick(store, jobs, job, now) {
  const ready = !isUnticked(job.reason);
  if (!ready && !holders(store, jobs, job, now).length) return [];
  job.selected = ready;
  return bar(store, jobs, job, now);
}

const openLists = (store) => {
  const approved = new Set(Object.entries(store.profile).filter(([k]) => k.startsWith('batch/')).map(([, b]) => b.listId));
  return [...new Set(store.jobs.map((j) => j.listId).filter((id) => id && !approved.has(id)))];
};

const MOST_QUERIES = 40;
const NOT_SEARCHED = /^not (searched|read)( again)?\b/i;
const scopeOf = (criteria) => digestOf(criteria);
const coverageRows = (profile) => Object.entries(profile).filter(([k]) => k.startsWith('coverage/')).map(([key, value]) => {
  const [, runId, source, pass] = key.split('/');
  return { ...value, runId, source, pass: Number(pass) };
});

// ---- Commands ----

function historyQuestion(store, now) {
  const { profile, jobs } = store;
  const history = profile.historyCoverage;
  const holds = new Map();
  const dispatched = new Set(store.applications.filter((row) => DISPATCHED.includes(row.state)).map((row) => row.jobId));
  for (const job of jobs) {
    if (job.verification === 'closed' || dispatched.has(job.jobId)) continue;
    if (!(onHold(job) && job.reason.startsWith('Waiting on')) && !(profile.schemaVersion === 2 && picked(job))) continue;
    const { listId, number, employer, title, url } = job;
    for (const past of holders(store, jobs, job, now)) {
      if (!holds.has(past)) holds.set(past, []);
      holds.get(past).push({ listId, number, employer, title, url });
    }
  }
  const waiting = [...holds.keys()];
  const describe = (job) => ({
    ...(profile.schemaVersion === 2 ? describeHistoryQuestion(store, job, { now, includeEntries: true }) : {
      ...about(job),
      entries: job.history.map(({ source, date, outcome, confidence }) => ({ source, date, outcome, confidence })),
    }),
    ...(job.postingId && { postingId: job.postingId }),
    ...(job.url && { url: job.url }),
    holds: holds.get(job) ?? [],
  });
  const withUnsettled = (question, records) => ({
    ...question,
    unsettled: records.map(describe),
    ...(records.length && { how: 'Check saved records and receipts for jobs in `holds`. Ask about one wanted job that remains uncertain. Settle repairs and site warnings only with the person’s answer, one at a time, even without holds (see step 3).' }),
  });
  if (profile.schemaVersion === 2) {
    const broken = notWholeJobs(store);
    const warned = v2WarnedJobs(store);
    const allToAsk = v2HistoryQuestions(store);
    if (!history) {
      return allToAsk.length ? withUnsettled({ ask: 'inventory' }, allToAsk) : { ask: 'inventory' };
    }
    // The mail gap is no question. Unconfirmed history needs an inventory unless
    // another gap or record already needs review.
    if (history.confirmed !== true && !list(history.gaps).some((gap) => gap !== MAIL_GAP) && !allToAsk.length) {
      return { ask: 'inventory' };
    }
    if (!historyCovered(profile)) {
      return withUnsettled({ ask: 'gaps', gaps: history.gaps ?? [] }, allToAsk);
    }
    const coveredToAsk = [...new Set([...broken, ...warned, ...waiting])];
    return coveredToAsk.length ? withUnsettled({ ask: 'unsettled' }, coveredToAsk) : null;
  }
  // The mail gap is no question. Without it, history nobody confirmed still needs its answer.
  if (!history || (history.confirmed !== true && !list(history.gaps).some((gap) => gap !== MAIL_GAP) && !jobs.some((j) => j.history.some(unsettled)))) return { ask: 'inventory' };
  if (!historyCovered(profile)) return withUnsettled({ ask: 'gaps', gaps: history.gaps ?? [] }, jobs.filter((j) => j.history.some(unsettled)));
  return waiting.length ? withUnsettled({ ask: 'unsettled' }, waiting) : null;
}

const LOOK_UP = /not read on the employer’s own page|not seen to be open/;
// What `offer` would list now: the open list, and jobs that follow on one approved before.
function approvable(store, openListId, now) {
  const lists = [...new Set(store.jobs.map((j) => j.listId).filter(Boolean))]
    .filter((id) => id === openListId || !batchesOf(store.profile, id).some((batch) => !batch.ready && !batch.cancelledAt));
  return lists.flatMap((id) => queue(store, id, now).chosen);
}
function uncheckedEmployers(store, openListId, now) {
  const { profile, jobs } = store;
  if (!list(profile.historyCoverage?.gaps).includes(MAIL_GAP)) return [];
  const following = new Set(approvable(store, openListId, now));
  const seen = new Set();
  const out = [];
  for (const job of jobs) {
    if (!(openListId && job.listId === openListId) && !following.has(job)) continue;
    const key = job.employerKey || employerKey(job.employer);
    if (!key) continue;
    const urls = [job.url, ...list(job.aliases)].filter((u) => u && employerUrl(u));
    for (const url of urls.length ? urls : ['']) {
      const tag = `${key}\u0000${url}`;
      if (seen.has(tag)) continue;
      seen.add(tag);
      out.push({ employer: job.employer, ...(url && { url }) });
    }
  }
  return out;
}

function approvalState(store, openListId, now, { pendingLedger = false } = {}) {
  const { profile } = store;
  if (profile.schemaVersion === 2 && pendingLedger) {
    return {
      ok: false,
      why: 'An earlier search step in this run still has unfinished writes.',
      first: 'Run `tapjob-find` `verify` first before approving or naming any job.',
    };
  }
  if (historyCovered(profile)) {
    return { ok: true, jobs: approvable(store, openListId, now).map(({ listId, number, employer, title, url }) => ({ listId, number, employer, title, url })) };
  }
  const history = profile.historyCoverage;
  const gaps = list(history?.gaps);
  const onlyMail = onlyMailGap(profile) && !needsPerson(store);
  const why = !history ? 'Earlier applications have not been checked yet.'
    : gaps.length ? `Earlier applications are not confirmed yet: ${gaps.join('; ')}.`
    : 'Earlier applications are not confirmed yet.';
  const first = onlyMail
    ? 'Finish the history check using the “Finish the history check” section in SKILL.md before naming any job; the person has nothing to answer.'
    : 'Work through `historyQuestion` as step 3 of a search in SKILL.md says, before approving any job.';
  return { ok: false, why, first };
}

function check(ctx, input, env) {
  preflight(ctx, input);
  const { store } = ctx;
  const { profile } = store;
  const { criteria } = need(readCriteria(profile.search));
  // Another run's lock stops the search before it starts.
  if (profile.lock && !holdsLock(profile, { deviceId: input.binding.deviceId, runId: input.runId })) need(claimLock({ binding: input.binding, profile: claimable(profile, input.binding.sheetId, env.lockOptions), runId: '', now: input.now }));
  const open = openLists(store);
  if (open.length > 1) refuse('More than one list is waiting to be approved. Someone needs to look at the Jobs tab.');
  const latest = new Map();
  for (const row of coverageRows(profile).filter((r) => r.scope === scopeOf(criteria)).sort((a, b) => String(a.at ?? a.date).localeCompare(String(b.at ?? b.date)) || a.pass - b.pass)) {
    latest.set(row.source, { source: row.source, query: row.query, cursor: row.cursor, complete: row.complete, gaps: row.gaps, date: row.date });
  }
  const pendingLedger = ctx.version === 2
    && Boolean(input.runId)
    && holdsLock(profile, { deviceId: input.binding.deviceId, runId: input.runId })
    && hasPendingLedger(env.project, input.runId, env.session);
  return {
    ok: true, criteria, openList: open[0] ?? null, resume: [...latest.values()],
    waiting: store.jobs.filter((j) => open[0] && j.listId === open[0] && !j.dismissed && j.verification !== 'closed' && heldFor(j.reason) && !heldFor(j.reason).refused)
      .map((j) => ({ number: j.number, employer: j.employer, title: j.title, url: j.url, questions: questionsOf(heldFor(j.reason)) })),
    // Seen by an earlier search and never looked for at the employer.
    lookUp: store.jobs.filter((j) => !j.listId && !j.dismissed && j.verification === 'unverified' && j.checkedAt && !isOld(j.checkedAt, input.now) && partsOf(j.reason, HELD).some((why) => LOOK_UP.test(why) && !why.includes(LOOKED)))
      .slice(-25).map((j) => ({ employer: j.employer, title: j.title, links: [j.url, ...j.aliases].filter(Boolean) })),
    historyQuestion: historyQuestion(store, input.now),
    historyFrom: firstDay({ from: profile.historyCoverage?.from, undated: openEnded(profile.historyCoverage), first: profile.historyCoverage?.first }, knownDatesOf(profile, store)),
    historyKnown: earliestDate(knownDatesOf(profile, store)),
    historyFirst: profile.historyCoverage?.first ?? null,
    historyUndated: profile.historyCoverage?.first ? [] : openEnded(profile.historyCoverage),
    historyEmployers: uncheckedEmployers(store, open[0], input.now),
    approval: approvalState(store, open[0], input.now, { pendingLedger }),
  };
}

const mailRun = ({ binding, runId, now }, mailbox, { session, project, lockOptions }) => ({ session, binding, root: project, runId, mailbox, now, lockRoot: lockOptions.root });

// The searches of the mailbox this skill makes. employers: [{ employer, url?, common? }],
// those of the pass whose earlier applications are looked for. from: `historyFrom`
// from `check`. history: what the person has just told, as for `plan`. Needs no Sheet.
function searches({ employers = [], from: saved, known, first: savedFirst, history, now, binding }, env) {
  const { mailbox, session } = env;
  if (session && !mailbox) refuse('This project has no Tapjob Sheet yet, so its mailbox is not known.');
  if (!Array.isArray(employers) || employers.some((e) => typeof e?.employer !== 'string')) correct('`employers` is a list, each with its `employer` and, once known, its `url`.');
  if (employers.some((e) => e?.common !== undefined && typeof e.common !== 'boolean')) correct('`common` on an employer is a boolean when given.');
  checkFirstApplied(history, now);
  if (saved === undefined && !history) refuse('Missing input: `from`. Give in it what `check` returned in `historyFrom`, or in `history` what the person has just told about earlier applications.', ['from']);
  if ((saved === null || saved === undefined) && history?.firstApplied !== undefined && known === undefined) refuse('Missing input: `known`. Give in it what `check` returned in `historyKnown`, or `null` when none.', ['known']);
  if (known !== undefined && known !== null && !(isDate(known) && Date.parse(known) <= Date.parse(now) + 86400000)) correct('`known` is `historyKnown` as `check` returned it: a date such as `2025-01-31`, not in the future, or `null`.');
  if (savedFirst !== undefined && savedFirst !== null && !(isDate(savedFirst) && Date.parse(savedFirst) <= Date.parse(now) + 86400000)) correct('`first` is `historyFirst` as `check` returned it: a date such as `2025-01-31`, not in the future, or `null`.');
  const firstApplied = history?.firstApplied ?? savedFirst ?? undefined;
  let from = saved;
  if (history && (saved !== null || firstApplied)) {
    const sources = list(history.sources);
    from = firstDay({ from: sources.map((s) => s?.from).filter(isDate).sort()[0] ?? saved, undated: sources.filter((s) => !hasRange(s ?? {})), first: firstApplied }, [saved, known, ...list(history.entries).map((e) => e?.date), ...resolutionDates(history.resolutions)]);
  }
  // Up to a day ahead: it may be tomorrow already where they are.
  if (from !== null && !(isDate(from) && Date.parse(from) <= Date.parse(now) + 86400000)) correct('`from` is `historyFrom` as `check` returned it: a date such as `2025-01-31`, not in the future, or `null`.');
  // A day earlier, for whatever time zone they meant.
  const since = from && new Date(Date.parse(from) - 86400000).toISOString();
  const about = employers.map(({ employer, url, common }) => ({ employer, urls: url && employerUrl(url) ? [url] : [], since, ...(common !== undefined && { common }) }));
  const { queries, unchecked } = mailSearches(about, { sent: !session, history: true, reserve: inMailbox('', mailbox, session).length });
  // Mail they sent was delivered to somebody else, so there it is a search of its own.
  const sent = session ? mailSearches(about, { sent: 'only', history: true, reserve: sentFrom('', mailbox).length }).queries.map((query) => sentFrom(query, mailbox)) : [];
  const own = (query) => inMailbox(query, mailbox, session);
  const first = session ? mailboxFirst(mailRun({ binding, now, runId: localLockHolder(binding.sheetId, env.lockOptions)?.runId }, mailbox, env)) : {};
  return { ok: true, ...first, alerts: own(ALERT_SEARCH), history: [...queries.map(own), ...sent], unchecked };
}

function lock(ctx, input, env) {
  preflight(ctx, input);
  need(readCriteria(ctx.store.profile.search));
  const profile = claimable(ctx.store.profile, input.binding.sheetId, env.lockOptions);
  const runId = env.newId();
  const { value } = need(claimLock({ binding: input.binding, profile, runId, now: input.now }));
  const out = writer(ctx, input, runId);
  out.setProfile('lock', value, input.now);
  const owner = { deviceId: input.binding.deviceId, runId };
  const local = acquireLocalLock(input.binding.sheetId, owner, env.lockOptions);
  if (!local.ok) {
    refuse(local.holder ? `Another run holds the lock on this machine. It was last active ${localLockState(input.binding.sheetId, env.lockOptions)?.minutes ?? 0} minutes ago.`
      : `A lock on this machine cannot be read. Ask whoever set up Tapjob to delete ${local.dir} after checking nothing is running.`);
  }
  if (!profile.lock && claimable(ctx.store.profile, input.binding.sheetId, env.lockOptions).lock) {
    releaseLocalLock(input.binding.sheetId, owner, env.lockOptions);
    refuse('The run that was over has just taken its lock again to clear it. Wait a minute, then read the Sheet again.');
  }
  // What the Sheet has settled is not shown again from an employer's list.
  startSearch(env.project, env.session, { run: runId, started: input.now, known: settledIn(ctx.store.jobs) });
  if (ctx.version === 2) out.writes.ledger = { runId, appends: [], evidence: [], cells: [], coverage: null };
  return { ok: true, runId, writes: out.writes };
}

// Every step that writes shows that the run is alive, as `heartbeat` does.
const alive = (out, profile, owner, now) => out.setProfile('lock', need(heartbeat(profile, owner, now)).value, now);

// Also brings back a run that was quiet, if nobody has taken over from it.
function refresh(ctx, input, env) {
  preflight(ctx, input);
  const owner = { deviceId: input.binding.deviceId, runId: input.runId };
  if (!input.runId || !holdsLock(ctx.store.profile, owner) || !renewLocalLock(input.binding.sheetId, owner, env.lockOptions).ok) refuse('This run does not hold the lock.');
  const out = writer(ctx, input, input.runId);
  if (ctx.version === 2) {
    const prevLock = ctx.tables.Profile.records.find((r) => r.key === 'lock');
    const nextVal = JSON.stringify(need(heartbeat(ctx.store.profile, owner, input.now)).value);
    if (!hasPendingLedger(env.project, input.runId, env.session)) {
      const readable = out.reconcileReadable(ctx.store, ctx.store);
      out.addReadableBefore(readable.before);
      out.addReadableAfter(readable.after);
    }
    out.writes.ledger = {
      runId: input.runId,
      appends: [],
      evidence: [],
      cells: prevLock ? [
        { tab: 'Profile', id: 'lock', header: 'value', was: prevLock.value, want: nextVal },
        { tab: 'Profile', id: 'lock', header: 'updatedAt', was: prevLock.updatedAt, want: input.now },
      ] : [],
      coverage: null,
    };
  }
  alive(out, ctx.store.profile, owner, input.now);
  return { ok: true, writes: out.writes };
}

function requireLedgerClear(ctx, input, env) {
  if (ctx.version !== 2) return;
  const kept = searchOf(env.project, env.session, input.runId);
  if (!kept?.ledger) return;
  const status = emitNextFromLedger(ctx, input, kept.ledger);
  if (status.done && !status.changed.length) {
    changeSearch(env.project, env.session, input.runId, (search) => { delete search.ledger; });
    if (env.session) forgetKept(env.project, env.session, ['save', 'sent']);
    return;
  }
  refuse(LEDGER_PENDING_REASON, undefined, 'LEDGER_PENDING');
}

// Releases only this run's locks. The Sheet is written only after the writer,
// account and Sheet checks pass, and never once another run holds the local
// lock. That one goes in every case, even when the Sheet cannot be read, except
// after a quiet time: then this run is brought back first, and unlocks after it.
function unlock(input, env) {
  const { binding, runId } = input;
  const owner = { deviceId: binding?.deviceId, runId };
  let keep = false;
  let unread = true;
  try {
    const ctx = read(input, env.versions);
    const { profile } = ctx.store;
    prove(env.project, env.session, ctx.store);
    const out = writer(ctx, input, runId);
    const checks = [checkWriter(binding, profile), checkAccount(profile.mailbox, input.accounts), checkSheet(binding ?? {}, input.file, profile.mailbox)];
    // Refused, it leaves the lock in the Sheet. Run again once that is put right, or
    // with what it lacked, it still clears it.
    if (holdsLock(profile, owner)) checks.forEach(need);
    const allowed = holdsLock(profile, owner);
    unread = false;
    // Free after an earlier unlock that could not read the Sheet: taken again, so
    // that no other run starts before the Sheet is cleared.
    if (allowed && (same(localLockHolder(binding.sheetId, env.lockOptions), owner) || acquireLocalLock(binding.sheetId, owner, env.lockOptions).ok)) {
      if (!isQuiet(profile, input.now)) {
        // Handed out only once no other run can start before it is saved.
        if (!releaseLocalLock(binding.sheetId, owner, env.lockOptions).ok) refuse('This run could not let go of its lock on this machine. Run `unlock` again.');
        out.setProfile('lock', '', input.now);
      } else if (renewLocalLock(binding.sheetId, owner, env.lockOptions).ok) {
        keep = true;
        const nextVal = need(heartbeat(profile, owner, input.now)).value;
        out.setProfile('lock', nextVal, input.now);
        if (ctx.version === 2) {
          const prevLock = ctx.tables.Profile.records.find((r) => r.key === 'lock');
          out.writes.ledger = {
            runId,
            appends: [],
            evidence: [],
            cells: prevLock ? [
              { tab: 'Profile', id: 'lock', header: 'value', was: prevLock.value, want: JSON.stringify(nextVal) },
              { tab: 'Profile', id: 'lock', header: 'updatedAt', was: prevLock.updatedAt, want: input.now },
            ] : [],
            coverage: null,
          };
        }
        return { ok: false, again: true, reason: `${COME_BACK} Make these writes, read the Sheet again and run \`unlock\` again.`, writes: out.writes };
      }
    }
    return { ok: true, writes: out.writes };
  } finally {
    if (binding?.sheetId && !keep) releaseLocalLock(binding.sheetId, owner, { ...env.lockOptions, unread });
  }
}

function plan(ctx, input, env) {
  const owner = guard(ctx, input, env);
  requireLedgerClear(ctx, input, env);
  const { store } = ctx;
  const { profile } = store;
  const { now, width, history } = input;
  const { criteria } = need(readCriteria(profile.search));
  const { faults = [], missing: unsaid = [], done, mine } = env.prepared ?? {};
  if (faults.length) correct(askedFor(faults, mine), unsaid.length ? unsaid : undefined);
  checkFirstApplied(history, now);
  // What only shows beside the Sheet. It is named together too.
  const wrong = openAfter(env.project, env.session, { done, candidates: input.candidates, now });
  const { enough = enoughFor(width) } = input;
  const open = openLists(store);
  if (open.length > 1) refuse('More than one list is waiting to be approved. Someone needs to look at the Jobs tab.');
  const sources = list(input.sources).map(sourceName).filter(Boolean);
  // Mail that was not found counts only in a mailbox shown to be theirs.
  // An alert that is ignored is no sign of that.
  const accepted = (c) => c?.sourceKind === 'alert' && normalize(c, store.jobs, now, {}) !== null;
  const noAlerts = (pass) => sourceName(pass?.source) === 'alerts' && pass.complete === true && !input.candidates.some((c) => sourceName(c?.source) === 'alerts' && c.pass === pass.pass && accepted(c));
  const matters = (mailComplete(history) && !string(history.mail.noMail)) || list(input.passes).some(noAlerts);
  const { own = true, reason, missing: unproven } = matters || (env.session && input.mailbox) ? ownMailbox(mailRun(input, profile.mailbox, env), input.mailbox) : {};
  if (unproven) refuse(reason, unproven);

  const jobs = store.jobs.map(cloneJob);
  let working = { ...store, jobs };
  let v2 = null;
  if (ctx.version === 2) {
    v2 = intakeV2(ctx, jobs, history, env, now);
    if (v2.staleMarks) {
      return { ok: false, code: v2.code, reason: v2.reason, ask: v2.ask };
    }
    if (v2.uncopied) {
      const { saves: copySaves } = plannedSavesOf(v2.copy);
      if (!copySaves.length) {
        const emptyOut = writer(ctx, input, input.runId);
        alive(emptyOut, profile, owner, now);
        return { ok: false, code: v2.code, reason: v2.reason, writes: emptyOut.writes };
      }
      const ledger = {
        runId: input.runId,
        appends: [],
        evidence: [evidenceLedgerEntry(v2.jobId, copySaves)],
        cells: [],
        coverage: null,
      };
      const emitted = emitNextFromLedger(ctx, input, ledger, { owner });
      return { ok: false, code: v2.code, reason: v2.reason, writes: emitted.writes };
    }
    working = v2.working;
  } else {
    intake(jobs, history, env, now);
  }

  const ignored = { sender: 0, kind: 0, unidentified: 0 };
  const removed = [];
  const known = { listed: 0, dismissed: 0 };
  const held = [];
  const listable = [];
  const skip = new Set(criteria.skipEmployers.map((name) => keyFor(jobs, name)));
  const applied = new Set(store.applications.map((a) => a.jobId));

  const unreadParts = [];
  const isRead = (found) => {
    const left = unread(together(found.readings));
    unreadParts.push(...left.map((name) => ({ lead: found.lead, name })));
    return !left.length;
  };
  // Why one reading of the posting would have it removed.
  const outOf = ({ lead, verification }) => (verification === 'closed' ? 'posting closed'
    : lead.titleMatch === 'no' ? 'title'
      : lead.locationMatch === 'no' ? 'location'
        : verification === 'verified' && criteria.skipKinds?.includes(lead.skipKind) && lead.skipKind !== 'none' ? `kind of work you skip · ${string(lead.skipKind, 200)}`
          : verification === 'verified' && belowFloor(lead.pay, criteria.payFloor) ? 'below your pay floor' : '');
  // Everything that is known about a job, from all direct readings together. When
  // only some of them would have it removed, it stays, in doubt.
  const judge = (job, readings, lead, options) => {
    const weighed = weigh(lead, job.employerKey, store.answers, width, { ...options, floor: criteria.payFloor });
    const brokenHere = ctx.version === 2 && working.jobs.some((one) => (one.jobId === job.jobId || samePosting(one, job)) && working.historyIntegrity?.get(one.jobId)?.whole === false);
    const prior = brokenHere ? null : priorAttempt(working, job);
    const latest = readAt(readings[0]);
    const newest = latest === -Infinity ? [] : readings.filter((m) => readAt(m) === latest).map(outOf);
    const drop = skip.has(job.employerKey) ? 'employer you skip'
      : prior?.reason === 'applied' ? 'already applied'
        : prior?.reason === 'unresolved' ? 'an earlier attempt is unresolved'
          : (newest.length && newest.every(Boolean)) || newest[0] === 'posting closed' ? newest[0]
            : readings[0].verification === 'unverified' ? ''
              : weighed.unmet ? UNMET
                // Pay that only its row still knows.
                : !readings.some((m) => isPaid(m.lead.pay)) && belowFloor(lead.pay, criteria.payFloor) ? 'below your pay floor' : '';
    const doubts = drop ? [] : [...new Set(readings.map(outOf).filter(Boolean))];
    return { ...weighed, drop, against: [...weighed.against, ...(doubts.length ? [`other readings of this posting say: ${doubts.sort().join(', ')}`] : [])] };
  };
  // A listed job that is out, by what was found now.
  const dismiss = (job, drop, reason = noted(`Removed: ${drop}`, plainReason(job.reason))) => {
    Object.assign(job, { dismissed: true, selected: false, reason });
    removed.push({ jobId: job.jobId, employer: job.employer, title: job.title, reason: drop });
  };

  // A job on the open list, read again, is judged again in full. Only what the
  // person chose or answered stays.
  const reconsider = (job, found) => {
    if (job.dismissed || job.listId !== open[0] || applied.has(job.jobId) || job.verification === 'closed') return;
    const wait = heldFor(job.reason);
    if (wait?.legacy || wait?.refused) return;
    const chosen = job.selected ? isUnticked(job.reason) || partsOf(job.reason, NOTE).some((note) => note.endsWith(BY_PERSON)) : !isUnticked(job.reason) && !job.reason.startsWith(WAIT_HISTORY);
    if (!wait && chosen) return;
    if (found.kindUnchecked && (!isTime(found.lead.checkedAt) || readAt(found) < Date.parse(job.checkedAt))) return;
    const is = (question) => (item) => normal(questionOf(item?.question)) === normal(question);
    const waitsOn = (question) => Boolean(wait?.items.some(is(question)));
    // Whether the place works was settled before, or is still asked. A new no to
    // what was settled is for the person.
    const where = (said) => (waitsOn(LOCATION) || said === 'yes' ? said : said === 'no' ? 'unknown' : 'yes');
    const readings = found.readings.map((m) => ({ ...m, lead: { ...m.lead, locationMatch: where(m.lead.locationMatch) } }));
    const all = together(readings);
    const checked = Array.isArray(all.eligibility);
    const lead = {
      ...all, eligibility: checked || waitsOn(UNCHECKED) ? all.eligibility : [],
      pay: isPaid(all.pay) ? all.pay : { min: job.payMin, max: job.payMax, currency: job.currency, period: job.period, basis: job.basis },
    };
    const here = answeredHere(job.reason);
    const { drop, questions, found: known, softDegrees, against, notes } = judge(job, readings, lead, { here, asking: (wait?.items ?? []).map((i) => i.question) });
    if (drop) {
      dismiss(job, drop, wait && ['location', UNMET].includes(drop) ? `${REFUSED}${job.reason}` : undefined);
      return;
    }
    if (found.kindUnchecked) {
      const reason = partsOf(job.reason, NOT_TICKED).includes(KIND_UNCHECKED) ? job.reason : both(job.reason, NOT_TICKED + KIND_UNCHECKED);
      Object.assign(job, { selected: false, verification: 'unverified', reason });
      held.push({ jobId: job.jobId, employer: job.employer, title: job.title, why: KIND_UNCHECKED, finish: FINISH_KIND, lookUp: false, link: job.url || job.aliases[0] || '' });
      return;
    }
    if (found.verification !== 'verified' || !isRead(found)) return;
    // The degree question it waits on, in the same words: a posting that only lists one does not ask it.
    const askedNow = new Set(questions.map((item) => normal(questionOf(item.question))));
    const isSoftDegree = (question) => !placeholder(question) && softDegrees.some((q) => normal(q) === normal(question));
    const settled = ({ question }) => !askedNow.has(normal(questionOf(question))) && (is(LOCATION)({ question }) ? lead.locationMatch === 'yes' : is(UNCHECKED)({ question }) ? checked
      : isSoftDegree(question) || (!placeholder(question) && ['met', 'unmet'].includes(known.find(is(question))?.status)));
    const rest = [...(wait?.items ?? []).filter((item) => !settled(item)), ...questions.filter(({ question }) => !waitsOn(question))];
    const { selected, source, reason } = job;
    facts(job, { ...found, lead });
    job.source = source;
    place(job, wait?.jurisdiction || country(lead.jurisdiction), rest, lined(job.reason || plainReason(reason), notes, against, here));
    listable.push({ job, lead, waiting: rest.length > 0, again: true, had: selected });
  };

  const newlyHeld = [];
  for (const found of group(input.candidates.map((c) => normalize(c, jobs, now, ignored, criteria.skipKinds)).filter(Boolean), jobs)) {
    const matches = jobs.filter((j) => found.members.some((m) => samePosting(j, m)));
    const settled = matches.filter((j) => j.listId || j.dismissed || applied.has(j.jobId));
    if (settled.length) {
      // Already removed or attempted: only what was seen changes.
      for (const job of settled) {
        if (found.verification === 'unverified') continue;
        if (job.verification === 'closed' && found.verification === 'verified') {
          // Only a reading made after the closed one says that it is open.
          if (!isTime(found.lead.checkedAt) || Date.parse(found.lead.checkedAt) <= Date.parse(job.checkedAt)) continue;
          reopen(store, jobs, job, now, job.listId === open[0]);
        }
        if (isTime(found.lead.checkedAt)) job.checkedAt = found.lead.checkedAt;
        if (found.verification !== 'closed') continue;
        job.verification = 'closed';
        // The tick goes only on the list still open to change. An approved
        // batch and its applications keep theirs.
        if (job.listId === open[0] && !applied.has(job.jobId)) job.selected = false;
      }
      mergeAliases(settled[0], found);
      known[settled.some((j) => j.dismissed) ? 'dismissed' : 'listed'] += 1;
      for (const job of settled) reconsider(job, found);
      continue;
    }
    let job = matches.find((j) => j.history.length) ?? matches[0];
    const fresh = !job;
    if (fresh) jobs.push(job = blankJob(env.newId(), { employer: found.employer, employerKey: found.employerKey }));
    const newer = fresh || found.verification !== 'unverified' || job.verification !== 'verified';
    const lead = together(found.readings);
    if (newer) facts(job, { ...found, lead });
    mergeAliases(job, found);

    const { drop, questions, against, notes } = judge(job, found.readings, lead);
    if (drop) {
      job.reason = `Removed: ${drop}`;
      removed.push({ jobId: job.jobId, employer: job.employer, title: job.title, reason: drop });
      continue;
    }
    if (found.verification === 'unverified') {
      const why = [...found.doubts.map((d) => d.why), ...(found.looked ? [`${LOOKED}${questionOf(found.looked)}`] : [])].join(', ');
      if (newer) job.reason = both(job.reason, `${HELD}${why}`);
      held.push({ jobId: job.jobId, employer: job.employer, title: job.title, why, finish: [...new Set(found.doubts.map((d) => d.finish))].join('. '), lookUp: found.lookUp, link: job.url || job.aliases[0] || '' });
      if (fresh) newlyHeld.push(lead);
      continue;
    }
    if (!isRead(found)) continue;
    place(job, country(lead.jurisdiction), questions, lined(job.reason, notes, against));
    listable.push({ job, lead, waiting: questions.length > 0 });
  }
  const missing = unreadParts.map(({ lead, name }) => `candidates.${input.candidates.indexOf(lead)}.requirements.${name}`);
  for (const [lead, parts] of Map.groupBy(unreadParts, (part) => part.lead)) {
    const number = input.candidates.indexOf(lead) + 1;
    wrong.push(`${mine ? `candidate ${number} · ` : ''}${[lead.employer, lead.title].map((v) => string(v, 80)).filter(Boolean).join(' · ')}: \`requirements\` says nothing of ${parts.map(({ name }) => `\`${name}\``).join(', ')}. Read what the posting asks, and give \`none\` for what it does not.`);
  }

  const listId = listable.length ? open[0] ?? env.newId() : open[0] ?? null;
  let number = Math.max(0, ...jobs.filter((j) => j.listId === listId).map((j) => j.number ?? 0));
  const rank = ({ job, lead }) => [FITS.indexOf(job.fit), metAll(lead) ? 0 : 1, job.payMax === null ? 1 : 0, `${job.employer}\n${job.title}\n${job.url}`];
  listable.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3].localeCompare(y[3]);
  });
  const ask = new Map();
  const counts = { yield: new Map(), held: new Map(), ready: new Map() };
  const count = (what, { source, pass }) => counts[what].set(`${sourceName(source)}/${pass}`, (counts[what].get(`${sourceName(source)}/${pass}`) ?? 0) + 1);
  for (const lead of newlyHeld) count('held', lead);
  // Earlier applications may only be told now: a ticked job nobody read again loses
  // its tick to them too, also one the person added.
  for (const job of jobs.filter((j) => j.selected && !j.dismissed && open[0] && j.listId === open[0] && !applied.has(j.jobId))) {
    const brokenHere = ctx.version === 2 && working.jobs.some((one) => (one.jobId === job.jobId || samePosting(one, job)) && working.historyIntegrity?.get(one.jobId)?.whole === false);
    const reason = brokenHere ? null : priorAttempt(working, job)?.reason;
    if (reason === 'applied' || reason === 'unresolved') {
      dismiss(job, reason === 'applied' ? 'already applied' : 'an earlier attempt is unresolved');
      continue;
    }
    for (const other of holders(working, jobs, job, now)) ask.set(other.jobId, about(other));
    if (ctx.version === 2) for (const other of toldApplied(working, job)) ask.set(other.jobId, about(other));
    for (const id of bar(working, jobs.map((j) => (j.listId === open[0] && !applied.has(j.jobId) ? { ...j, selected: false } : j)), job, now)) ask.set(id, about(jobs.find((j) => j.jobId === id)));
  }
  // One that had its tick goes first, so that no new role at its employer takes it.
  for (const { job, lead, waiting, again, had } of [...listable.filter((l) => l.had), ...listable.filter((l) => !l.had)]) {
    if (!again) {
      job.listId = listId;
      job.number = number += 1;
      // Waiting or not, the pass found it.
      count('yield', lead);
    }
    for (const other of holders(working, jobs, job, now)) ask.set(other.jobId, about(other));
    if (ctx.version === 2) for (const other of toldApplied(working, job)) ask.set(other.jobId, about(other));
    if (waiting) continue;
    for (const id of tick(working, jobs, job, now)) ask.set(id, about(jobs.find((j) => j.jobId === id)));
    if (job.selected && !had) count('ready', lead);
  }

  const out = writer(ctx, input, input.runId);
  const v2SkipCols = new Set(['history', 'historyRows', 'applicationStatus', 'employerHistory']);
  const jobCols = Object.keys(tabsForVersion(ctx.version).Jobs.columns);
  const v2NewJobs = [];
  const v2Cells = [];
  for (const job of jobs) {
    const before = store.jobs.find((j) => j.jobId === job.jobId);
    if (!before) {
      if (ctx.version === 2) {
        if (!job.historyRows) {
          const init = planHistoryChange(store, job, { kind: 'init', entries: [] }, { now });
          if (!init.ok) refuse(init.reason);
          job.historyRows = plannedSavesOf(init).first?.historyRows ?? init.historyRows;
        }
        job.applicationStatus = '';
        job.employerHistory = '';
        v2NewJobs.push(job);
      } else {
        out.append('Jobs', job);
      }
      continue;
    }
    const changes = Object.fromEntries(jobCols
      .filter((key) => !(ctx.version === 2 && v2SkipCols.has(key)) && JSON.stringify(before[key]) !== JSON.stringify(job[key]))
      .map((key) => [key, job[key]]));
    if (Object.keys(changes).length) {
      if (ctx.version === 2) {
        for (const [header, want] of Object.entries(changes)) {
          v2Cells.push({ tab: 'Jobs', id: job.jobId, header, was: before[header], want });
        }
      } else {
        out.update('Jobs', job.jobId, changes);
      }
    }
  }

  let historyNow = profile.historyCoverage;
  const updateHistoryCoverage = Boolean(history || input.candidates.length);
  if (updateHistoryCoverage) {
    historyNow = coverage(profile.historyCoverage, history, jobs, working.applications, own);
    if (ctx.version !== 2) out.setProfile('historyCoverage', historyNow, now);
  }

  const recorded = coverageRows(profile).filter((r) => r.runId === input.runId);
  const words = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  // A source may have been asked several things in one pass.
  const queriesOf = (query) => [query].flat().filter((q) => string(q));
  const started = profile.lock.start;
  const last = Math.max(0, ...recorded.map((r) => r.pass));
  const lastAt = recorded.map((r) => String(r.at)).sort().at(-1);
  const stopped = recorded.length > 0 && ['enough', 'time'].includes(ending(recorded, sources, { enough, started, now: lastAt }).status);
  const notCounted = [];
  const saved = [];
  const v2ProfileAppends = new Map();
  const v2ProfileUpdates = new Map();
  // With its fragment: a list may show each posting at an anchor of its own page.
  const address = (url) => `${canonicalUrl(url)}${URL.canParse(url) ? new URL(url).hash : ''}`;
  const postings = new Set([...input.candidates, ...store.jobs].flatMap((one) => [one?.url, ...list(one?.aliases)]).filter((url) => string(url)).map(address));
  for (const pass of list(input.passes)) {
    const source = sourceName(pass?.source);
    if (Date.parse(pass.searchedAt) < Date.parse(started)) {
      notCounted.push({ source, pass: pass.pass });
      continue;
    }
    if (stopped && pass.pass > last) correct('This search has stopped. Run `unlock`, then `report`, and offer to go on. Only when they say so, start another with `check` and `lock`.');
    const asked = queriesOf(pass.query).filter((q) => !NOT_SEARCHED.test(q));
    const skipped = pass.complete !== true && !asked.length;
    const over = lastOf(recorded.filter((r) => r.pass !== pass.pass), source);
    // Finished before and left out now: it stays finished.
    if (skipped && over?.exhausted && over.complete) continue;
    const blind = !own && noAlerts(pass);
    const gaps = [...list(pass.gaps).map((g) => string(g, 200)).filter(Boolean), ...(blind ? [NOT_THEIRS] : [])];
    const earlier = recorded.findIndex((r) => r.source === source && r.pass === pass.pass);
    const queries = queriesOf(pass.query).map((q) => string(q)).filter((q, i, all) => all.findIndex((other) => words(other) === words(q)) === i);
    const value = {
      scope: scopeOf(criteria), query: queries.length > 1 ? queries : queries[0] ?? '', date: now.slice(0, 10), at: now, cursor: string(pass.cursor),
      ...Object.fromEntries(['yield', 'held', 'ready'].map((what) => [what, Math.max(counts[what].get(`${source}/${pass.pass}`) ?? 0, recorded[earlier]?.[what] ?? 0)])), gaps,
      complete: pass.complete === true && !gaps.length, ...(skipped && { skipped }),
    };
    const which = `Pass ${pass.pass} of ${source}`;
    const leads = input.candidates.filter((c) => sourceName(c?.source) === source && c.pass === pass.pass);
    const thread = pass.thread ?? leads.find((lead) => lead.thread)?.thread;
    // One thread, finished with nothing left of it, is read to its end.
    if (!pass.exhausted && source === 'thread' && value.complete && queries.length === 1 && !endFault({ ...pass, ...value, thread, query: queries[0], exhausted: 'thread', source }, leads, now)) value.exhausted = 'thread';
    if (pass.exhausted && !blind) {
      const single = queries.length === 1 || source === 'alerts';
      const fault = single ? endFault({ ...pass, ...value, thread, query: queries[0], exhausted: pass.exhausted, source }, leads, now) : 'needs one `query`';
      if (fault) wrong.push(`${which}: \`exhausted\` ${fault}.`);
      value.exhausted = pass.exhausted;
    }
    if (value.complete) {
      const end = lastOf(recorded.filter((r) => r.pass !== pass.pass), source);
      if (end?.exhausted && end.complete) wrong.push(`${which}: this source was read to its end in pass ${end.pass}. \`drop\` this pass, and leave the source out of later ones.`);
      if (!queries.length || queries.length > MOST_QUERIES || ![pass.query].flat().every((q) => string(q))) wrong.push(`${which} does not say what was searched. Give \`query\`, word for word, or a list of up to ${MOST_QUERIES}.`);
      // What a search found is no search. A thread, and a list read to its end, are pages.
      // Whether a posting's address is also that of a list, only its reader can tell.
      if (source !== 'thread' && !value.exhausted && pass.isList !== true && queries.every((q) => postings.has(address(q)))) {
        wrong.push(`${which} names only pages of single postings, not the search that led to them. Give in \`query\` the words that were searched or the address of the list that was read. If one of these is the address of a list that was read, add \`isList: true\` to the pass. If there was neither, send \`complete: false\` and say why in \`gaps\`.`);
      }
      // Anything wider goes through private mail that has nothing to do with jobs.
      if (source === 'alerts' && !queries.every((q) => ALERT_SEARCHES.includes(q))) wrong.push(`${which}: only alert mail from LinkedIn and Indeed is read, with the search \`${inMailbox(ALERT_SEARCH, input.binding?.mailbox, env.session)}\`. Make it, and give exactly that as \`query\`.`);
      const others = recorded.filter((r) => r.source === source && r.pass !== pass.pass && r.complete);
      // Made apart, each finds only one of the two.
      const mail = [...queries, ...others.filter((r) => !r.cursor).flatMap((r) => queriesOf(r.query))];
      if (value.exhausted && source === 'alerts' && !mail.includes(ALERT_SEARCH) && new Set(mail).size < 2) {
        wrong.push(`${which} searched one of the two senders. Search the other too, read to its end.`);
      }
      // One search is one pass. Handed in twice, it would end the search early.
      // A query cut short to fit cannot be compared.
      const before = (q) => (q.length < 500 ? others.find((r) => !(r.exhausted && pass.exhausted) && r.cursor === value.cursor && queriesOf(r.query).some((other) => words(other) === words(q))) : undefined);
      if (queries.length && queries.every(before)) {
        const same = before(queries[0]);
        wrong.push(`${which} is the same search as pass ${same.pass}. ${source === 'alerts' ? `Alert mail has no other: once it was read to its end, send pass ${same.pass} again with \`exhausted\` as \`alertMail\`, and \`drop\` this one. Otherwise` : `If that is one page or one employer's list, read to its end, there is nothing broader: send pass ${same.pass} again with \`exhausted\` as \`page\` or \`list\`, and \`drop\` this one. Otherwise search again more broadly, or`} send \`complete: false\` and say why in \`gaps\`.`);
      }
    }
    const covKey = `coverage/${input.runId}/${source}/${pass.pass}`;
    if (ctx.version === 2) {
      const textVal = JSON.stringify(value);
      const prevRow = ctx.tables.Profile.records.find((r) => r.key === covKey);
      if (prevRow) {
        v2ProfileUpdates.set(covKey, [
          { tab: 'Profile', id: covKey, header: 'value', was: prevRow.value, want: textVal },
          { tab: 'Profile', id: covKey, header: 'updatedAt', was: prevRow.updatedAt, want: now },
        ]);
      } else {
        v2ProfileAppends.set(covKey, { key: covKey, value: textVal, scope: '', source: 'tapjob-find', updatedAt: now });
      }
    } else {
      out.setProfile(covKey, value, now);
    }
    saved.push([covKey, now]);
    const entry = { ...value, runId: input.runId, source, pass: pass.pass };
    if (earlier < 0) recorded.push(entry);
    else recorded[earlier] = entry;
  }
  if (wrong.length) correct(askedFor(wrong, mine), missing.length ? missing : undefined);

  let finalWrites = out.writes;
  let askStore = working;
  if (ctx.version === 2) {
    let covLedger = null;
    if (updateHistoryCoverage) {
      const textVal = JSON.stringify(historyNow);
      const prevCov = ctx.tables.Profile.records.find((r) => r.key === 'historyCoverage');
      covLedger = prevCov
        ? {
          kind: 'update',
          cells: [
            { tab: 'Profile', id: 'historyCoverage', header: 'value', was: prevCov.value, want: textVal },
            { tab: 'Profile', id: 'historyCoverage', header: 'updatedAt', was: prevCov.updatedAt, want: now },
          ],
        }
        : { kind: 'append', record: { key: 'historyCoverage', value: textVal, scope: '', source: 'tapjob-find', updatedAt: now } };
    }
    const ledger = {
      runId: input.runId,
      appends: [
        ...(v2NewJobs.length ? [{ tab: 'Jobs', records: v2NewJobs }] : []),
        ...(v2.newJobHistoryRows.length ? [{ tab: APPLICATION_HISTORY_TAB, records: v2.newJobHistoryRows }] : []),
        ...(v2ProfileAppends.size ? [{ tab: 'Profile', records: [...v2ProfileAppends.values()] }] : []),
      ],
      evidence: v2.evidenceEntries,
      cells: [...v2.releaseCells, ...v2Cells, ...[...v2ProfileUpdates.values()].flat()],
      coverage: covLedger,
    };
    const emitted = emitNextFromLedger(ctx, input, ledger, { owner });
    finalWrites = emitted.writes;
    askStore = simulateWholeLedger(ctx, input, ledger);
  } else {
    alive(out, profile, owner, now);
  }

  const askList = ctx.version === 2
    ? (() => {
      const broken = notWholeJobs(askStore);
      const rest = [...ask.keys()].filter((id) => !broken.some((b) => b.jobId === id)).map((id) => askStore.jobs.find((j) => j.jobId === id)).filter(Boolean);
      return [...broken, ...rest].map((j) => describeHistoryQuestion(askStore, j, { now }));
    })()
    : [...ask.values()];

  const state = recorded.length || notCounted.length ? ending(recorded, sources, { enough, started, now }) : null;
  return {
    ok: true,
    writes: finalWrites,
    saved,
    // Worked out from the record, so that the next round needs nothing remembered.
    ...(state?.status === 'continue' && {
      next: {
        say: `This search is not over. Once these writes are read back, make round ${Math.max(...recorded.map((r) => r.pass), 0) + 1} at once, without asking.`,
        minutesLeft: Math.max(0, Math.floor(MINUTES - (Date.parse(now) - Date.parse(started)) / 60000)),
        searched: [...new Set(recorded.filter((r) => !['alerts', 'thread'].includes(r.source) && !r.exhausted).flatMap((r) => queriesOf(r.query)))].slice(-60).map((q) => q.slice(0, 160)),
      },
    }),
    summary: {
      runId: input.runId, listId, width, removed, held, known, ignored, notCounted, ask: askList,
      historyCovered: historyCovered({ historyCoverage: historyNow }),
      progress: state,
    },
  };
}

const isAnswer = (v) => v === 'yes' || v === 'no';
const plainNumber = (key) => /^[1-9]\d*$/.test(key);
const LEGACY_SHOWN = 1000;

// One answer for a waiting job: what it settles and what is left.
// A plain yes covers every question the job waits on, so every one must have
// been shown whole. A plain no says only that some requirement fails, so it
// settles a question only when there is one. Named answers settle exactly the
// questions they name.
function verdict(number, answer, held) {
  const wrong = () => refuse(`Number ${number} is not waiting on that answer. Nothing was changed.`);
  if (held.legacy) {
    if (!isAnswer(answer)) wrong();
    if (answer === 'yes' && held.text.length > LEGACY_SHOWN) refuse(`Number ${number} waits on text too long to show. Remove it instead. Nothing was changed.`);
    return { yes: [], no: [], rest: [], plain: answer, removing: answer === 'no' };
  }
  const pending = held.items;
  const sorted = { yes: [], no: [], rest: [...pending], plain: null };
  const hidden = pending.some((i) => normal(i.question) === normal(UNSHOWN));
  if (isAnswer(answer)) {
    sorted.plain = answer;
    if (answer === 'yes') {
      if (hidden) refuse(`Number ${number} waits on a requirement too long to show, or on more than can be shown. Remove it instead. Nothing was changed.`);
      Object.assign(sorted, { yes: [...pending], rest: [] });
    } else if (pending.length === 1) Object.assign(sorted, { no: [...pending], rest: [] });
  } else {
    if (!answer || typeof answer !== 'object' || Array.isArray(answer) || !Object.keys(answer).length) wrong();
    const seen = new Set();
    for (const [question, value] of Object.entries(answer)) {
      const found = pending.find((i) => normal(i.question) === normal(questionOf(question)));
      if (!found || !isAnswer(value) || seen.has(normal(found.question)) || normal(found.question) === normal(UNSHOWN)) {
        refuse(`Number ${number} is not waiting on that question, or it was answered twice. Nothing was changed.`);
      }
      seen.add(normal(found.question));
      sorted[value].push(found);
      sorted.rest = sorted.rest.filter((i) => i !== found);
    }
  }
  sorted.removing = sorted.no.length > 0 || sorted.plain === 'no';
  return sorted;
}

// The person's own changes to the list, by the numbers they were last shown.
function trim(ctx, input, env) {
  const owner = guard(ctx, input, env);
  requireLedgerClear(ctx, input, env);
  const { store } = ctx;
  const { listId, now } = input;
  const jobs = store.jobs.map(cloneJob);
  const onList = new Map(jobs.filter((j) => listId && j.listId === listId).map((j) => [j.number, j]));
  const keys = Object.keys(input.eligibility ?? {});
  if (!keys.every(plainNumber)) refuse('Some of those numbers are not on that list. Nothing was changed.');
  const answers = keys.map((n) => [Number(n), input.eligibility[n]]);
  // The person says that these are open, although a reading said closed.
  const opening = list(input.open);
  const keeping = [...list(input.keep), ...opening];
  // Adding a job back and answering it may come in one call.
  const numbers = [...list(input.remove), ...keeping, ...answers.map(([n]) => n).filter((n) => !keeping.includes(n))];
  if (!numbers.length || !numbers.every((n) => Number.isInteger(n) && onList.has(n))) refuse('Some of those numbers are not on that list. Nothing was changed.');
  if (new Set(numbers).size !== numbers.length) refuse('A number was given more than once. Nothing was changed.');
  const answered = new Set(answers.map(([n]) => n));
  const approved = new Set(Object.entries(store.profile).filter(([k]) => k.startsWith('batch/')).map(([, b]) => b.listId));
  const settled = (number, job) => {
    if (approved.has(job.listId)) refuse(`Number ${number} is on a list that was already approved. Nothing was changed.`);
  };

  const skipped = [];
  const attempted = (job) => store.applications.some((a) => a.jobId === job.jobId);
  const free = (job) => !priorAttempt(store, job) && !employerReservation(reservable(store, jobs), job, { now }).reserved;
  const blocked = (number) => refuse(`Number ${number} has an earlier application, or its employer already has a role picked or open. Nothing was changed.`);
  for (const number of list(input.remove)) {
    const job = onList.get(number);
    if (store.applications.some((a) => a.jobId === job.jobId && DISPATCHED.includes(a.state))) skipped.push(number);
    else Object.assign(job, { dismissed: true, selected: false });
  }

  // A removed job that was waiting comes back still waiting, never ticked.
  const touched = new Set();
  for (const number of opening) {
    const job = onList.get(number);
    if (job.verification !== 'closed') refuse(`Number ${number} is not recorded as closed. Nothing was changed.`);
    const waits = heldFor(job.reason) && !job.dismissed;
    job.verification = waits ? 'unverified' : 'verified';
    if (waits) touched.add(number);
  }
  for (const number of keeping) {
    const job = onList.get(number);
    const held = heldFor(job.reason);
    if (!held || !(job.dismissed || held.refused)) continue;
    settled(number, job);
    if (job.verification === 'closed') refuse(`Number ${number} is closed. Nothing was changed.`);
    if (attempted(job) || !free(job)) blocked(number);
    if (held.refused && answered.has(number)) refuse(`Number ${number} was removed after you said no. Add it back first, then answer the question again. Nothing was changed.`);
    const reason = held.refused ? (held.legacy ? job.reason.slice(REFUSED.length) : withNote(held, held.items)) : job.reason;
    Object.assign(job, { dismissed: false, selected: false, verification: 'unverified', reason });
    touched.add(number);
  }

  const decided = new Map();
  const unsaved = [];
  const record = (job, held, item, value) => {
    if (placeholder(item.question) || item.local) return;
    const field = fieldOf(item.question);
    const everyone = item.general && held.jurisdiction;
    const scope = { field, jurisdiction: held.jurisdiction, recipient: everyone ? 'any' : [job.employerKey], reuse: 'reusable' };
    const answerId = uuidFrom(`${store.profile.profileId}\u0000find-eligibility\u0000${field}\u0000${held.jurisdiction}\u0000${everyone ? '' : job.employerKey}`);
    const earlier = decided.get(answerId);
    if (earlier && earlier.value !== value) refuse('Two numbers were given different answers to the same question. Nothing was changed.');
    if (!earlier) decided.set(answerId, { answerId, question: item.question, scope, value });
  };

  // Every check comes before anything is changed or saved.
  // A repeated call skips a job its row already shows finished: a verified job
  // with no waiting reason after a yes, or a job kept removed after a no.
  const unchanged = [];
  const yesOnly = (a) => a === 'yes' || (a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length > 0 && Object.values(a).every((v) => v === 'yes'));
  const plans = answers.map(([number, answer]) => {
    const job = onList.get(number);
    const held = heldFor(job.reason);
    if (!held) {
      if (!job.dismissed && job.verification === 'verified' && yesOnly(answer) && !attempted(job)) {
        unchanged.push(number);
        return null;
      }
      refuse(`Number ${number} is not waiting on that answer. Nothing was changed.`);
    }
    if (job.dismissed) {
      if (held.refused && answer === 'no') {
        unchanged.push(number);
        return null;
      }
      refuse(`Number ${number} was removed. Nothing was changed.`);
    }
    if (job.verification === 'closed') refuse(`Number ${number} is closed. Nothing was changed.`);
    if (attempted(job)) refuse(`Number ${number} has an application. Nothing was changed.`);
    const sorted = verdict(number, answer, held);
    // An unfinished removal can only be finished.
    if (held.refused && !sorted.removing) refuse(`Number ${number} was removed after you said no. Add it back first, then answer the question again. Nothing was changed.`);
    if (!sorted.removing) settled(number, job);
    return { number, job, held, sorted };
  }).filter(Boolean);
  // Skipping is only for finishing a cut-short call. A call that changes no
  // answer at all is refused, as it always was for a job that is not waiting.
  if (!plans.length && unchanged.length) refuse(`Number ${unchanged[0]} is not waiting on that answer. Nothing was changed.`);
  for (const { number, job, held, sorted } of plans) {
    if (sorted.removing) {
      // The record of the no is the questions kept in the reason.
      const reason = held.refused ? job.reason : `${REFUSED}${held.legacy ? job.reason : withNote(held, held.items)}`;
      Object.assign(job, { dismissed: true, selected: false, reason });
      if (sorted.plain === 'no' && !sorted.no.length) unsaved.push(number);
    } else {
      place(job, held.jurisdiction, sorted.rest, remember(held.note, sorted.yes.filter((item) => item.local).map((item) => item.question)));
      if (sorted.rest.length) touched.add(number);
      else tick(store, jobs, job, now);
    }
    for (const item of sorted.yes) record(job, held, item, 'yes');
    for (const item of sorted.no) record(job, held, item, 'no');
  }

  const later = [];
  for (const number of keeping) {
    if (answered.has(number) || touched.has(number)) continue;
    const job = onList.get(number);
    if (job.reason.startsWith(WAIT_ELIGIBILITY)) refuse(`The eligibility question for number ${number} is not answered. Nothing was changed.`);
    if (job.verification !== 'verified') refuse(`Number ${number} is not verified as open. Nothing was changed.`);
    // On an approved list only a role that takes the place of another, or was wrongly
    // read as closed, comes back.
    const instead = opening.includes(number) || partsOf(job.reason, NOT_TICKED).includes(ONE_ROLE)
      || jobs.some((j) => j !== job && j.listId === job.listId && j.employerKey === job.employerKey && j.verification === 'closed');
    if (!instead) settled(number, job);
    if (!free(job)) blocked(number);
    if (approved.has(job.listId) && !attempted(job)) later.push(number);
    // What was said against it stays in sight.
    const notes = [...partsOf(job.reason, NOTE).map((note) => (note === BY_PERSON ? '' : note.replace(new RegExp(`, ${BY_PERSON}$`), ''))), ...partsOf(job.reason, NOT_TICKED)].filter(Boolean);
    Object.assign(job, { selected: true, dismissed: false, reason: lined(plainReason(job.reason), [...notes, BY_PERSON], [], answeredHere(job.reason)) });
  }

  // The answers go first, so a save cut short never leaves a ticked job without
  // its answer. Each job's reason is its record of intent: written last when the
  // job is finished and first when it goes back to waiting, so repeating the
  // same call always finds what it needs.
  const out = writer(ctx, input, input.runId);
  const saved = [];
  const trimAnswerAppends = [];
  const trimCells = [];
  for (const { answerId, question, scope, value } of decided.values()) {
    const same = store.answers.filter((a) => !a.choices.length && (a.answerId === answerId
      || (a.scope.field === scope.field && a.scope.jurisdiction === scope.jurisdiction
        && JSON.stringify(a.scope.recipient) === JSON.stringify(scope.recipient) && a.scope.reuse === 'reusable')));
    const change = { value, source: 'person', ownWording: false, answeredAt: now };
    if (!same.length) {
      const rec = { answerId, question, choices: [], scope, ...change };
      if (ctx.version === 2) trimAnswerAppends.push(rec);
      else out.append('Answers', rec);
    } else {
      const stale = same.filter((a) => normal(a.value) !== value);
      if (!stale.length) continue;
      for (const a of stale) {
        if (ctx.version === 2) {
          for (const [header, want] of Object.entries(change)) {
            trimCells.push({ tab: 'Answers', id: a.answerId, header, was: a[header], want });
          }
        } else {
          out.update('Answers', a.answerId, change);
        }
      }
    }
    saved.push({ question, value, jurisdiction: scope.jurisdiction || null });
  }
  // Rows that untick or dismiss go before rows that tick, so a cut between two
  // rows never leaves two roles ticked at one employer.
  const rows = [];
  for (const job of jobs) {
    const before = store.jobs.find((j) => j.jobId === job.jobId);
    let order = ['reason', 'dismissed', 'verification', 'selected'];
    if ((job.selected && !before.selected) || (job.verification === 'verified' && before.verification !== 'verified')) order = ['dismissed', 'verification', 'selected', 'reason'];
    else if (job.dismissed && !before.dismissed) order = ['selected', 'reason', 'dismissed', 'verification'];
    // Back from a no: the job leaves removal first, so a cut here still reads as unfinished.
    else if (before.dismissed && !job.dismissed && before.reason.startsWith(REFUSED)) order = ['dismissed', 'reason', 'verification', 'selected'];
    const changes = Object.fromEntries(order.filter((key) => before[key] !== job[key]).map((key) => [key, job[key]]));
    if (Object.keys(changes).length) rows.push({ id: job.jobId, before, changes, lowers: (before.selected && !job.selected) || (job.dismissed && !before.dismissed) });
  }
  let finalWrites = out.writes;
  if (ctx.version === 2) {
    for (const { id, before, changes } of [...rows.filter((r) => r.lowers), ...rows.filter((r) => !r.lowers)]) {
      for (const [header, want] of Object.entries(changes)) {
        trimCells.push({ tab: 'Jobs', id, header, was: before[header], want });
      }
    }
    const ledger = {
      runId: input.runId,
      appends: trimAnswerAppends.length ? [{ tab: 'Answers', records: trimAnswerAppends }] : [],
      evidence: [],
      cells: trimCells,
      coverage: null,
    };
    finalWrites = emitNextFromLedger(ctx, input, ledger, { owner }).writes;
  } else {
    for (const { id, changes } of [...rows.filter((r) => r.lowers), ...rows.filter((r) => !r.lowers)]) out.update('Jobs', id, changes);
    alive(out, store.profile, owner, now);
  }
  changeSearch(env.project, env.session, input.runId, (search) => { search.summary = { ...search.summary, listId }; });

  const waiting = [...touched].map((number) => ({ number, job: onList.get(number) }))
    .filter(({ job }) => !job.dismissed && heldFor(job.reason))
    .map(({ number, job }) => ({ number, questions: questionsOf(heldFor(job.reason)) }));
  const message = [
    ...waiting.map(({ number, questions }) => `Number ${number} still needs an answer to: ${questions.join('; ')}. It is not ticked.`),
    ...unsaved.map((number) => `Number ${number} was removed. Your no was not saved because it waited on several questions.`),
    ...later.map((number) => `Number ${number} is on a list that was already approved. It waits for the next “apply to all”.`),
    ...unchanged.map((number) => `Number ${number} already shows that answer. Nothing was changed for it.`),
  ].join(' ');
  return { ok: true, writes: finalWrites, skipped, saved, waiting, unsaved, unchanged, ...(message ? { message } : {}) };
}

// After writing, on a fresh read: what still has to be written.
// The part of `writes` that is not as a step returned it, or undefined.
function lostPart(writes, version = SCHEMA_VERSION, { checkLedger = true } = {}) {
  const { before, appends, updates, ledger } = writes ?? {};
  if (before !== undefined && !Array.isArray(before)) return 'before';
  if (!Array.isArray(appends)) return 'appends';
  if (!Array.isArray(updates)) return 'updates';
  const tabs = tabsForVersion(version);
  const tabList = version === 2 ? [...TAB_LIST, APPLICATION_HISTORY_TAB] : TAB_LIST;
  const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const faults = [
    ...list(before).map((one, i) => (tabList.includes(one?.tab) && string(one.id) && Object.hasOwn(tabs[one.tab].columns, String(one.header)) ? null : `before.${i}`)),
    ...appends.map((one, i) => (!tabList.includes(one?.tab) ? `appends.${i}.tab` : !Array.isArray(one.records) || !one.records.every((r) => isObject(r) && string(r[tabs[one.tab].id])) ? `appends.${i}.records` : null)),
    ...updates.map((one, i) => (tabList.includes(one?.tab) && string(one.id) && Object.hasOwn(tabs[one.tab].columns, String(one.header)) ? null : `updates.${i}`)),
  ];
  const firstFault = faults.find(Boolean);
  if (firstFault) return firstFault;
  if (checkLedger && version === 2 && !isRelease({ before, appends, updates })) {
    if (!isObject(ledger) || !Array.isArray(ledger.appends) || !Array.isArray(ledger.evidence) || !Array.isArray(ledger.cells)) {
      return 'ledger';
    }
  }
  return undefined;
}
// What `unlock` returned to clear the lock.
const readableCell = (u) => u.tab === 'Jobs' && ['applicationStatus', 'employerHistory'].includes(u.header);
const lockReleaseCell = (u) => u.tab === 'Profile' && u.id === 'lock' && (u.header === 'updatedAt' || (u.header === 'value' && u.value === ''));
const isRelease = ({ before = [], appends, updates }) => !before.length && !appends.length
  && updates.some((u) => u.tab === 'Profile' && u.id === 'lock' && u.header === 'value' && u.value === '')
  && updates.every(lockReleaseCell);

const isCoverageRecord = (r) => r?.key === 'historyCoverage';
const isCoverageCell = (u) => u.tab === 'Profile' && u.id === 'historyCoverage';
const isLockCell = (u) => u.tab === 'Profile' && u.id === 'lock';
const isLockOnlyLedger = (ledger) => Boolean(ledger)
  && !list(ledger.appends).length
  && !list(ledger.evidence).length
  && !ledger.coverage
  && list(ledger.cells).every(isLockCell);
const sameLedger = (a, b) => Boolean(a && b && digestOf(a) === digestOf(b));
const SAVES_RECORDS = new Set(['plan', 'trim']);
function keepLedger(project, session, writes) {
  if (!writes?.ledger || !writes.runId) return;
  const hasNonLock = Boolean(writes.before?.length || writes.appends?.length || writes.updates?.some((u) => !isLockCell(u)));
  if (!hasNonLock) return;
  setSearchLedger(project, session, writes.runId, writes.ledger);
}

function orderV2Save(writes) {
  if (writes.before?.length) {
    writes.before = [
      ...writes.before.filter(readableCell),
      ...writes.before.filter((u) => !readableCell(u) && u.tab === 'Jobs' && u.header === 'historyRows'),
      ...writes.before.filter((u) => !readableCell(u) && !(u.tab === 'Jobs' && u.header === 'historyRows')),
    ];
  }
  const jobsAppends = [];
  const histAppends = [];
  const otherAppends = [];
  const profileOther = { tab: 'Profile', records: [], rows: [] };
  const profileCoverage = { tab: 'Profile', records: [], rows: [] };
  for (const a of writes.appends) {
    if (a.tab === 'Jobs') jobsAppends.push(a);
    else if (a.tab === APPLICATION_HISTORY_TAB) histAppends.push(a);
    else if (a.tab !== 'Profile') otherAppends.push(a);
    else {
      a.records.forEach((rec, i) => {
        const target = isCoverageRecord(rec) ? profileCoverage : profileOther;
        target.records.push(rec);
        target.rows.push(a.rows[i]);
      });
    }
  }
  writes.appends = [
    ...jobsAppends,
    ...histAppends,
    ...otherAppends,
    ...(profileOther.records.length ? [profileOther] : []),
    ...(profileCoverage.records.length ? [profileCoverage] : []),
  ];
  writes.updates = [
    ...writes.updates.filter((u) => !readableCell(u) && !isLockCell(u) && !isCoverageCell(u)),
    ...writes.updates.filter(readableCell),
    ...writes.updates.filter(isLockCell),
    ...writes.updates.filter(isCoverageCell),
  ];
}

// Simulate every stage of a version 2 ledger onto raw Sheet rows through the real loader (R1),
// so `summary.ask` reflects the complete post-plan state.
function simulateWholeLedger(ctx, input, ledger) {
  const encOpts = { interpretsInput: input.interpretsInput === true, version: 2 };
  const before = [];
  const appends = [];
  const updates = [];
  const sheetIndex = createHistoryIndex(ctx.store);
  for (const { tab, records } of list(ledger.appends)) {
    if (!records.length) continue;
    appends.push({ tab, rows: records.map((r) => encodeRecord(tab, r, ctx.tables[tab].header, encOpts)) });
    if (tab === 'Jobs') for (const r of records) sheetIndex.jobIds.add(r.jobId);
    if (tab === APPLICATION_HISTORY_TAB) sheetIndex.register(records);
  }
  const extraHist = [];
  for (const ev of list(ledger.evidence)) {
    const job = ctx.store.jobs.find((j) => j.jobId === ev.jobId);
    if (!job) continue;
    let finalList = job.historyRows;
    for (const stage of ev.stages ?? []) {
      for (const r of stage.rows ?? []) extraHist.push(r);
      if (stage.historyRows !== undefined) finalList = stage.historyRows;
    }
    if (finalList !== job.historyRows) {
      before.push(...cellUpdates('Jobs', ctx.tables.Jobs, ev.jobId, { historyRows: finalList }, encOpts));
    }
  }
  if (extraHist.length) {
    appends.push({ tab: APPLICATION_HISTORY_TAB, rows: extraHist.map((r) => encodeRecord(APPLICATION_HISTORY_TAB, r, ctx.tables[APPLICATION_HISTORY_TAB].header, encOpts)) });
  }
  for (const { tab, id, header, want } of list(ledger.cells)) {
    updates.push(...cellUpdates(tab, ctx.tables[tab], id, { [header]: want }, encOpts));
  }
  if (ledger.coverage?.kind === 'append') {
    appends.push({ tab: 'Profile', rows: [encodeRecord('Profile', ledger.coverage.record, ctx.tables.Profile.header, encOpts)] });
  } else if (ledger.coverage?.kind === 'update') {
    for (const { tab, id, header, want } of list(ledger.coverage.cells)) {
      updates.push(...cellUpdates(tab, ctx.tables[tab], id, { [header]: want }, encOpts));
    }
  }
  return ctx.simulate({ before, appends, updates }, input.interpretsInput === true);
}

// Check the whole version 2 ledger against the current Sheet read and emit the next missing
// save in strict order (covering readable texts -> historyRows -> Jobs -> ApplicationHistory
// -> other rows/cells -> falling readable texts -> Profile.historyCoverage very last, in a
// save of its own if needed). Missing rows and unchanged cells are always handed out first;
// only once those have landed does verify report any changed cell, leave it alone, and close
// the ledger so the caller can run the step again.
function emitNextFromLedger(ctx, input, ledger, { owner = null, skipReadable = false } = {}) {
  const out = writer(ctx, input, ledger.runId);
  const tabs = tabsForVersion(2);
  const encOpts = { interpretsInput: input.interpretsInput === true, version: 2 };
  const sheetIndex = createHistoryIndex(ctx.store);
  let hasLaterStage = false;
  let hasHistoryConflict = false;
  const changed = [];
  const staleAnswerJobs = new Set();

  // 1. Check all owed appends (Jobs -> ApplicationHistory -> other -> Profile).
  const rawAppends = list(ledger.appends);
  const orderedAppends = [
    ...rawAppends.filter((a) => a.tab === 'Jobs'),
    ...rawAppends.filter((a) => a.tab === APPLICATION_HISTORY_TAB),
    ...rawAppends.filter((a) => a.tab !== 'Jobs' && a.tab !== APPLICATION_HISTORY_TAB && a.tab !== 'Profile'),
    ...rawAppends.filter((a) => a.tab === 'Profile'),
  ];
  for (const { tab, records } of orderedAppends) {
    if (!records?.length) continue;
    const res = reconcileAppend(tab, records, ctx.tables[tab].records, { version: 2 });
    for (const id of res.conflicting) changed.push(`${tab} (${id})`);
    for (const rec of records) {
      if (!res.missing.includes(rec[tabs[tab].id])) continue;
      out.append(tab, rec);
      if (tab === 'Jobs') sheetIndex.jobIds.add(rec.jobId);
      if (tab === APPLICATION_HISTORY_TAB) sheetIndex.register([rec]);
    }
  }

  // 2. Check every existing-job history plan (evidence, old-cell copy, and answers) across all its stages.
  for (const ev of list(ledger.evidence)) {
    const ctxJob = ctx.store.jobs.find((j) => j.jobId === ev.jobId);
    if (!ctxJob) {
      staleAnswerJobs.add(ev.jobId);
      changed.push(`Jobs (${ev.jobId})`);
      hasHistoryConflict = true;
      continue;
    }
    const rec = reconcileEvidenceLedger(ctx.store, ctxJob, ev, { now: input.now, sheetIndex });
    if (!rec.ok) {
      staleAnswerJobs.add(ev.jobId);
      changed.push(`Jobs (${ev.jobId}, history)`);
      hasHistoryConflict = true;
      continue;
    }
    if (!rec.done) {
      if (rec.conflicted) {
        staleAnswerJobs.add(ev.jobId);
        hasHistoryConflict = true;
      }
      if (rec.save.jobUpdate?.historyRows !== undefined) {
        out.beforeUpdate('Jobs', ev.jobId, { historyRows: rec.save.jobUpdate.historyRows });
      }
      for (const r of rec.save.rows) {
        out.append(APPLICATION_HISTORY_TAB, r);
        sheetIndex.register([r]);
      }
      if (rec.hasLaterStage) hasLaterStage = true;
    }
  }

  // 3. Check every owed cell update (including release cells): send again only while current === was;
  // done if current === want; otherwise leave alone and record in `changed`.
  // If an answer's Applications.evidence or Applications.updatedAt changed (e.g. a newer site warning
  // arrived, including a legacy warning whose time is updatedAt), skip every denial/release cell on that row.
  const staleReleaseApps = new Set();
  for (const { tab, id, header, was, want, answerJobId } of list(ledger.cells)) {
    if (!answerJobId || tab !== 'Applications' || !['evidence', 'updatedAt'].includes(header)) continue;
    const record = ctx.tables[tab].records.find((r) => r[tabs[tab].id] === id);
    if (!record) {
      staleReleaseApps.add(id);
      hasHistoryConflict = true;
      continue;
    }
    const cur = record[header];
    if (JSON.stringify(cur) !== JSON.stringify(want) && JSON.stringify(cur) !== JSON.stringify(was)) {
      staleReleaseApps.add(id);
      hasHistoryConflict = true;
    }
  }
  for (const { tab, id, header, was, want, answerJobId } of list(ledger.cells)) {
    if (answerJobId && (staleAnswerJobs.has(answerJobId) || staleReleaseApps.has(id))) {
      if (tab === 'Applications' && ['evidence', 'updatedAt'].includes(header)) {
        const record = ctx.tables[tab].records.find((r) => r[tabs[tab].id] === id);
        if (!record || (JSON.stringify(record[header]) !== JSON.stringify(want) && JSON.stringify(record[header]) !== JSON.stringify(was))) {
          changed.push(`${tab} (${id}, ${header})`);
        }
      }
      continue;
    }
    const record = ctx.tables[tab].records.find((r) => r[tabs[tab].id] === id);
    if (!record) {
      changed.push(`${tab} (${id}, ${header})`);
      continue;
    }
    const cur = record[header];
    if (JSON.stringify(cur) === JSON.stringify(want)) continue;
    if (JSON.stringify(cur) === JSON.stringify(was)) {
      out.update(tab, id, { [header]: want });
    } else {
      changed.push(`${tab} (${id}, ${header})`);
    }
  }

  // 5. Recompute the two readable columns from the real loader (R1, R4),
  // unless another open ledger owns them right now.
  if (!skipReadable) {
    const newJobIds = new Set(out.writes.appends.filter((a) => a.tab === 'Jobs').flatMap((a) => a.records.map((r) => r.jobId)));
    const appHistRows = out.writes.appends.filter((a) => a.tab === APPLICATION_HISTORY_TAB).flatMap((a) => a.records);
    const pendingEventJobIds = new Set(appHistRows.map((r) => r.jobId));
    const pendingAppliedJobIds = new Set(appHistRows.filter((r) => r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT).map((r) => r.jobId));
    const hasWorkBeforeReadable = Boolean(out.writes.before?.length || out.writes.appends.length || out.writes.updates.length);
    const simStore = hasWorkBeforeReadable ? ctx.simulate(out.writes, input.interpretsInput === true) : ctx.store;
    const readable = out.reconcileReadable(ctx.store, simStore, { newJobIds, pendingEventJobIds, pendingAppliedJobIds });
    const jobsAppend = out.writes.appends.find((a) => a.tab === 'Jobs');
    if (jobsAppend) {
      const finalTexts = readableTextsForStore(simStore);
      jobsAppend.records.forEach((rec, i) => {
        const texts = readable.newJobTexts.get(rec.jobId);
        if (!texts) return;
        rec.applicationStatus = texts.applicationStatus;
        rec.employerHistory = texts.employerHistory;
        jobsAppend.rows[i] = encodeRecord('Jobs', rec, ctx.tables.Jobs.header, encOpts);
        const fin = finalTexts.get(rec.jobId);
        if (fin && (texts.applicationStatus !== fin.applicationStatus || texts.employerHistory !== fin.employerHistory)) {
          hasLaterStage = true;
        }
      });
    }
    if (readable.before.length) out.writes.before = [...readable.before, ...(out.writes.before ?? [])];
    out.addReadableAfter(readable.after);
  }

  // 6. Validate Profile.historyCoverage (value + updatedAt) on every check; emit it VERY LAST.
  let coveragePending = false;
  let covConflict = false;
  const pendingCovCells = [];
  if (ledger.coverage) {
    if (ledger.coverage.kind === 'append') {
      const res = reconcileAppend('Profile', [ledger.coverage.record], ctx.tables.Profile.records, { version: 2 });
      if (res.conflicting.length) {
        changed.push('Profile (historyCoverage)');
        covConflict = true;
      } else {
        coveragePending = res.missing.length > 0;
      }
    } else {
      const row = ctx.tables.Profile.records.find((r) => r.key === 'historyCoverage');
      if (!row) {
        changed.push('Profile (historyCoverage)');
        covConflict = true;
      } else {
        for (const cell of list(ledger.coverage.cells)) {
          const cur = row[cell.header];
          if (JSON.stringify(cur) === JSON.stringify(cell.want)) continue;
          if (JSON.stringify(cur) === JSON.stringify(cell.was)) pendingCovCells.push(cell);
          else {
            changed.push(`Profile (historyCoverage, ${cell.header})`);
            if (cell.header === 'value') covConflict = true;
          }
        }
        coveragePending = !covConflict && pendingCovCells.length > 0;
      }
    }
  }

  let emitCoverageUpdate = false;
  if (coveragePending && !hasLaterStage && !hasHistoryConflict && !covConflict) {
    if (ledger.coverage.kind === 'append') {
      // Appends run before updates in Sheets: defer a new Profile.historyCoverage row to a save
      // of its own whenever any update (including a falling readable text) still runs in this save.
      if (!out.writes.updates.length) out.append('Profile', ledger.coverage.record);
    } else {
      emitCoverageUpdate = true;
    }
  }

  const hasPending = Boolean(out.writes.before?.length || out.writes.appends.length || out.writes.updates.length || emitCoverageUpdate);
  if (owner) alive(out, ctx.store.profile, owner, input.now);
  if (emitCoverageUpdate) {
    for (const cell of pendingCovCells) out.update('Profile', 'historyCoverage', { [cell.header]: cell.want });
  }
  orderV2Save(out.writes);
  if (owner || hasPending) {
    out.writes.ledger = ledger;
    return { done: !hasPending, changed, writes: out.writes };
  }
  if (changed.length) {
    return {
      done: false,
      ledgerClosed: true,
      changed,
      reason: `Changed in the Sheet since the plan was made: ${changed.join('; ')}. Those cells were left alone. Run the step again.`,
    };
  }
  return { done: true, changed: [], writes: out.writes };
}

function verify(ctx, input, env) {
  const { writes } = input;
  const lost = lostPart(writes, ctx.version, { checkLedger: false });
  if (lost) refuse(missingInput([`writes.${lost}`], 'Give `writes` whole, as it was returned.').reason, [`writes.${lost}`]);
  if (isRelease(writes)) {
    // This run holds no lock any more, and has nothing else to write.
    preflight(ctx, input);
    if (ctx.store.profile.lock?.run === writes.runId) correct('The Sheet still shows this run. Run `unlock` again, make its writes and read the Sheet again.');
    return { ok: true, writes: writer(ctx, input, writes.runId).writes };
  }
  guard(ctx, input, env, writes.runId);
  const missingLedger = lostPart(writes, ctx.version, { checkLedger: true });
  if (missingLedger) refuse(missingInput([`writes.${missingLedger}`], 'Give `writes` whole, as it was returned.').reason, [`writes.${missingLedger}`]);
  if (ctx.version === 2) {
    const openLedger = searchOf(env.project, env.session, writes.runId)?.ledger;
    const isSameOpen = sameLedger(openLedger, writes.ledger);
    const isOpen = isLockOnlyLedger(writes.ledger) || isSameOpen;
    const skipReadable = !isSameOpen && hasPendingLedger(env.project, writes.runId, env.session);
    const emitted = emitNextFromLedger(ctx, input, writes.ledger, { skipReadable });
    if (!isOpen) {
      if (emitted.done && !emitted.changed.length) return { ok: true, writes: writer(ctx, input, writes.runId).writes };
      if (openLedger) {
        return { ok: false, reason: 'This save is not the open save for this run; a newer step is still open. Nothing was changed. Run `tapjob-find` `verify` with the open save.' };
      }
      return { ok: false, reason: 'This save is no longer open and a newer step may have come after it. Nothing was changed, and the person’s latest choice counts: read afresh with `check`, and run a step again only for something that is really missing.' };
    }
    if (emitted.done) return { ok: true, writes: emitted.writes };
    if (emitted.ledgerClosed) return { ok: false, ledgerClosed: true, changed: emitted.changed, reason: emitted.reason };
    return { ok: false, reason: 'Some writes have not landed.', writes: emitted.writes };
  }
  // Version 1: exact 795a58d behaviour.
  const out = writer(ctx, input, writes.runId);
  const tabs = tabsForVersion(ctx.version);
  const conflicting = [];
  for (const { tab, records } of writes.appends) {
    const result = reconcileAppend(tab, records, ctx.tables[tab].records, { version: ctx.version });
    conflicting.push(...result.conflicting);
    for (const record of records) if (result.missing.includes(record[tabs[tab].id])) out.append(tab, record);
  }
  for (const { tab, id, header, value } of writes.updates) {
    const record = ctx.tables[tab].records.find((r) => r[tabs[tab].id] === id);
    if (!record) {
      conflicting.push(id);
      continue;
    }
    const type = tabs[tab].columns[header];
    const raw = typeof value === 'string' && input.interpretsInput === true ? value.replace(/^'/, '') : value;
    const wanted = parseCell(type, raw, `${tab}, ${header}`);
    if (JSON.stringify(wanted) !== JSON.stringify(record[header])) out.update(tab, id, { [header]: wanted });
  }
  if (conflicting.length) refuse('A row in the Sheet does not match what was being written. Stop and check the Sheet.');
  const pending = out.writes.appends.length || out.writes.updates.length;
  return pending ? { ok: false, reason: 'Some writes have not landed.', writes: out.writes } : { ok: true, writes: out.writes };
}

// ---- The screen ----

// Nothing in the address may end the link or the cell.
const linked = (text, url) => (webUrl(url) ? `[${text}](${url.replace(/[()|<>[\]\\`"]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})` : text);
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
  // What the run kept, of the newest one when none is named. Without it the Sheet alone
  // says what there is.
  const kept = searchOf(env.project, env.session, string(input.runId) || undefined);
  const summary = kept?.summary ?? {};
  const runId = kept?.run ?? (string(input.runId) || coverageRows(profile).sort((a, b) => (String(a.at) < String(b.at) ? 1 : -1))[0]?.runId);
  const listId = summary.listId ?? openLists(store).at(-1);
  const writes = checkWriter(input.binding, profile).ok;
  const able = writes && describeLock(claimable(profile, input.binding?.sheetId, env.lockOptions).lock, { now: input.now }).state === 'free';
  const listed = store.jobs.filter((j) => listId && j.listId === listId && !j.dismissed && !heldFor(j.reason)?.refused).sort((a, b) => a.number - b.number);
  const closed = listed.filter((j) => j.verification === 'closed');
  const waits = (j) => Boolean(heldFor(j.reason));
  const ticked = listed.filter((j) => j.selected && j.verification !== 'closed' && !waits(j));
  const waiting = listed.filter((j) => waits(j) && j.verification !== 'closed');
  const keptOut = new Map();
  for (const job of listed) {
    if (!onHold(job) || waits(job) || !job.reason.startsWith(WAIT_HISTORY)) continue;
    const past = holders(store, store.jobs, job, input.now);
    if (past.length) keptOut.set(job, past);
  }
  // One row for each question, shown whole.
  const needed = (job) => {
    const held = heldFor(job.reason);
    if (held?.legacy) return [external(held.text, LEGACY_SHOWN)];
    return held.items.map((i) => external(i.question, MAX_QUESTION) + (i.general ? ` (for every employer in ${held.jurisdiction})` : '') + (i.local ? ' (answer is not saved)' : ''));
  };
  const historyReason = ([past, ...others]) => {
    const q = ctx.version === 2 ? describeHistoryQuestion(store, past, { now: input.now }) : { date: lastRealDate(past) };
    const label = [past.employer, past.title, q.date].map((v) => external(v, 60)).filter(Boolean).join(' · ');
    const info = store.historyIntegrity?.get(past.jobId);
    const detail = [describeIntegrityIssue(info), describeSiteWarnings(q.siteWarnings)].filter(Boolean).join('; ');
    return `kept out: an earlier application at ${label} is not certain${detail ? ` (${external(detail, detail.length)})` : ''}${others.length ? ` (and ${others.length} more)` : ''}`;
  };
  // Every other job on the list, so that none goes unseen. Closed ones come last.
  const unticked = [...listed.filter((j) => j.verification !== 'closed' && !ticked.includes(j) && !waiting.includes(j)), ...closed];
  const whyNot = (job) => {
    if (job.verification === 'closed') return 'closed since it was listed';
    const notes = external([...partsOf(job.reason, NOT_TICKED), ...partsOf(job.reason, NOTE)].join(', '), 200);
    if (keptOut.has(job)) return both(historyReason(keptOut.get(job)), notes);
    return notes || (job.reason.startsWith(WAIT_HISTORY) ? 'its earlier application is settled now: add it if you want it' : 'its tick was taken away');
  };
  // Across passes a job may be held more than once, or finished later.
  const held = [...new Map(list(summary.held).map((h) => [h.jobId, h])).values()].filter((h) => !store.jobs.some((j) => j.jobId === h.jobId && (['verified', 'closed'].includes(j.verification) || j.reason.startsWith('Removed: '))) && !listed.some((j) => j.jobId === h.jobId));
  const covered = historyCovered(profile);
  const rows = coverageRows(profile).filter((r) => r.runId === runId);

  // By what the Sheet says of each pass: one that was planned and never saved is none.
  const progress = rows.length && kept?.sources ? ending(rows, kept.sources.map(sourceName).filter(Boolean), { enough: kept.enough ?? enoughFor(kept.width), started: kept.started, now: rows.map((r) => String(r.at)).sort().at(-1) }) : summary.progress;
  const items = [];
  for (const source of [...new Set(rows.map((r) => r.source))]) {
    const passes = rows.filter((r) => r.source === source).sort((a, b) => a.pass - b.pass);
    const found = passes.reduce((n, r) => n + r.yield, 0);
    const made = passes.filter((r) => !r.skipped);
    const last = made.at(-1) ?? passes.at(-1);
    items.push(`${external(source)} · ${found} new · ${last.complete && passes.some((p) => p.exhausted) ? 'read to the end once' : last.complete ? `${made.length} ${made.length === 1 ? 'pass' : 'passes'} done${last === passes.at(-1) ? '' : ', then left out'}` : `${made.some((p) => p.complete) ? `${made.filter((p) => p.complete).length} done, the last ` : ''}not finished${last.gaps.length ? ` · ${external(last.gaps.join('; '), 80)}` : ''}`}`);
  }
  if (progress?.status === 'done') {
    const [ended, asked] = [rows.some((r) => r.exhausted), new Set(rows.map((r) => r.source)).size > new Set(rows.filter((r) => r.exhausted).map((r) => r.source)).size];
    items.push(asked ? `Search finished · two full passes found nothing new${ended ? ' beyond what was read to its end' : ''}` : 'Search finished · every source was read to its end');
  }
  if (progress?.status === 'partial') items.push(`Partial results · not searched to the end: ${[...new Set(list(progress.blocked).length ? progress.blocked : list(progress.left).map((l) => l.source))].map((s) => external(s)).join(', ')}`);
  if (progress?.status === 'enough') items.push(`Search stopped · ${Number(progress.ready)} jobs are ready to approve`);
  if (progress?.status === 'time') items.push(`Search stopped · it ran for ${MINUTES} minutes`);
  if (progress?.status === 'continue') items.push(`Search stopped early · ${external(kept.stop, 120) || 'it can go on'}`);
  if (!kept && rows.length) items.push('What this search removed or left out is no longer kept on this computer');
  const left = list(progress?.left);
  if (left.length) items.push(`Left to search · ${left.map(({ source, why }) => `${external(source)} (${external(why, 80)})`).join(', ')}`);
  items.push(`On the list · ${listed.length}`, `Ticked · ${ticked.length}`);
  if (closed.length) items.push(`Closed since listed · ${closed.length}`);
  if (waiting.length) items.push(`Waiting on you · ${waiting.length}`);
  if (keptOut.size) {
    const first = able && [...keptOut.keys()].find((job) => Number.isInteger(job.number) && job.number > 0);
    items.push(`Kept out by an uncertain earlier application · ${keptOut.size}${first ? ` · say “check ${first.number}” to look into one` : ''}`);
  }
  if (held.length) items.push(`Could not be verified, kept off the list · ${held.length}`);
  const lookUp = held.filter((h) => h.lookUp === true).length;
  if (lookUp) items.push(`Not looked up at the employer yet · ${lookUp}`);
  if (!covered) items.push('Earlier applications not confirmed · new job counts are provisional');
  if (unticked.some((j) => partsOf(j.reason, NOT_TICKED).includes(ONE_ROLE))) items.push(oneRoleRule(store));
  // These old or undated applications may still be open.
  const old = store.jobs.filter((j) => list(summary.ask).some((a) => a?.jobId === j.jobId) && !j.history.some((h) => unsettled(h) || h.was));
  if (old.length) items.push(`Earlier applications that may still be open · ${[...new Set(old.map((j) => j.employer))].map((name) => external(name, 40)).join(', ')}`);
  if (ctx.version === 2) {
    for (const broken of notWholeJobs(store)) {
      const q = describeHistoryQuestion(store, broken, { now: input.now });
      const label = [broken.employer, broken.title, q.date].filter(Boolean).map((v) => external(v, 60)).join(' · ');
      const detail = [describeIntegrityIssue(store.historyIntegrity.get(broken.jobId)), describeSiteWarnings(q.siteWarnings)].filter(Boolean).join('; ');
      items.push(`History records need review: ${label} (${detail})`);
    }
  }
  if (/^[A-Za-z0-9_-]+$/.test(input.binding.sheetId)) items.push(`[Open your private Sheet](https://docs.google.com/spreadsheets/d/${input.binding.sheetId}/edit)`);

  // One that came back since is on the list above.
  const removed = list(summary.removed).filter((one) => !listed.some((j) => j.jobId === one.jobId))
    .map((one) => ({ ...one, reason: one.reason || partsOf(store.jobs.find((j) => j.jobId === one.jobId)?.reason ?? '', 'Removed: ')[0] || 'no reason was kept' }));
  const capped = (all, most, cells, blank, more = (rest) => `${rest.length} more in the Sheet`) => [...all.slice(0, most).map(cells), ...(all.length > most ? [blank(more(all.slice(most)))] : [])];
  const tables = [
    { headers: ['Removed', 'Jobs', 'Examples'], rows: removedRows(removed) },
    { headers: ['Left out', 'Jobs', 'Examples'], rows: capped(kept ? leftLines(env.project, env.session, kept.run) : [], 20, ({ why, jobs, examples }) => [external(why, 120), String(jobs), external(examples.join(', '), 120)], (more) => [more, '', ''], (rest) => `${rest.length} more reasons, ${rest.reduce((n, { jobs }) => n + jobs, 0)} jobs`) },
    { headers: ['#', 'Job', 'What is needed'], rows: waiting.flatMap((j) => needed(j).map((text) => [String(j.number), jobName(j), text])) },
    { headers: ['#', 'Job', 'Fit', 'Why'], rows: capped(ticked, 30, (j) => [String(j.number), jobName(j), j.fit, both(external(plainReason(j.reason), 90), external(partsOf(j.reason, NOTE).join(', '), 200))], (more) => ['', more, '', '']) },
    { headers: ['#', 'Not ticked', 'Why'], rows: capped(unticked, 30, (j) => [String(j.number), partsOf(j.reason, NOT_TICKED).includes(CUT) ? linked(jobName(j), j.url) : jobName(j), whyNot(j)], (more) => ['', more, '']) },
    { headers: ['Not verified', 'Why', 'What would finish it'], rows: capped(held, 50, (h) => [linked(jobName(h), h.link), external(h.why, 160), external(h.finish, 300)], (more) => [more, '', '']) },
  ];

  const actions = [];
  if (able && !covered) actions.push(onlyMailGap(profile) && !needsPerson(store)
    ? 'Say “finish my history check”, so these jobs can be approved.'
    : 'Answer the questions about your earlier applications, so new jobs can be counted.');
  if (able && covered && ticked.length && env.canApply) actions.push(`Say “apply to all” to apply to the ${ticked.length} ticked ${ticked.length === 1 ? 'job' : 'jobs'}.`);
  if (able && waiting.length) actions.push('Answer what is waiting, by number.');
  if (able && listed.length) actions.push('Say “remove 4, 9” to drop jobs by number, or untick them in the Sheet.');
  if (able) actions.push(lookUp ? 'Say “find more” to look those up and keep searching.' : 'Say “find more” to keep searching.');
  if (!writes) actions.push('Continue on the machine that is set up as the writer.');
  if (!able) actions.push('Say “what’s my status?” to see where things stand.');

  return {
    ok: true,
    screen: renderScreen({ skill: 'Find', time: screenTime(input.now, profile.timeZone), items, tables, actions: actions.slice(0, 4) }),
  };
}

const COMMANDS = { check, lock, heartbeat: refresh, plan, trim, verify, report };
// What each step needs beside the reads, which their own checks look at.
const NEEDS = { heartbeat: ['runId'], unlock: ['runId'], plan: ['runId', 'width', 'sources', 'candidates'], trim: ['runId', 'listId'], verify: ['writes', 'writes.runId'] };
const canApplyHere = () => existsSync(new URL('../../tapjob-apply/SKILL.md', import.meta.url));

// What can still work when a step is refused.
const WAYS_ON = [
  [/changed during the read|not read to the end/, 'Say “find jobs” to read everything again.'],
  [/writer/, 'Say “find jobs” on the machine that is set up as the writer.'],
  [/lock/, 'Once the other run has stopped, say “set up Tapjob” to clear its lock. Until then you can untick jobs in the Sheet.'],
];

const NO_ROOT = () => missingInput(['root'], NO_ROOT_REASON);

// options: { newId?, lockRoot?, canApply?, session?, project? }. In Claude Code the
// binding and the rows come from the project, and every mail search names the mailbox.
export function find(command, given, options = {}) {
  const { session, project } = options;
  const root = typeof given?.root === 'string' ? given.root : project;
  const copyFault = copyFolderFault({ root, project, binding: given?.binding });
  if (copyFault) {
    return {
      ok: false,
      reason: copyFault,
      screen: renderScreen({
        skill: 'Find', time: screenTime(given?.now ?? new Date().toISOString(), savedZone(given?.tabs)),
        items: ['! Find cannot run', copyFault, 'Nothing was changed'],
        actions: ['Use the Sheet update command in this folder, or open your main Tapjob project folder.'],
      }),
    };
  }
  const resolved = resolveLockRoot(root, { explicit: options.lockRoot });
  retirePendingSave(resolved.project, session);
  if (isLockBlock(resolved)) {
    return steps(command, given, { ...options, project: undefined, lockRoot: undefined }, resolved.reason);
  }
  if (!resolved.ok) {
    if (command === 'searches' && !session) return steps(command, given, { ...options, project: undefined, lockRoot: undefined });
    if (session && given && typeof given === 'object') return NO_ROOT();
    return steps(command, given, { ...options, project: undefined, lockRoot: undefined });
  }
  const { lockRoot } = resolved;
  const verifiedProject = resolved.project ?? root;
  const at = given?.now ?? new Date().toISOString();
  // As every step does first: what an earlier one left ready is not for the write behind this one.
  const early = (said) => {
    if (verifiedProject) stepBegins(verifiedProject, session);
    return { ok: false, correct: true, ...said };
  };
  const keptBefore = searchOf(verifiedProject, session, given?.runId || undefined);
  const priorPlan = keptBefore?.plan;
  const keptLedgerForCmd = keptBefore?.ledger;
  // Said before the read of the Sheet is used up, so that it still serves the next try.
  let prepared;
  if (command === 'plan' && given && typeof given === 'object') {
    prepared = prepare(given, { root: verifiedProject, session, now: at });
    const { mine, keeps, faults, missing } = prepared;
    if ((mine || given.corrected !== undefined) && faults.length) return early({ reason: askedFor(faults, keeps), ...(missing?.length && { missing }) });
    given = prepared.input;
  }
  if (command === 'unlock') {
    const search = searchOf(verifiedProject, session, given?.runId || undefined);
    const minutes = (Date.parse(at) - Date.parse(search?.started)) / 60000;
    if (search && !search.over && !string(given.stop) && (search.sent ?? search).summary?.progress?.status === 'continue' && minutes < MINUTES) {
      return early({ reason: `This search is not over: it still finds jobs, and ${Math.floor(MINUTES - minutes)} minutes are left. Make the next round with other titles, other employers and other hiring systems, then \`plan\` it. What it costs is no reason to stop. If the person asked to stop, or something is in the way, run \`unlock\` again with \`"stop": "<why, in a few words for the person>"\`.` });
    }
  }
  // There no step gets rows that miss the last save, so what is left to check is the rest,
  // and for the save of `unlock` that the lock is gone. On version 2, an unfinished plan's
  // ledger stays in search.json even if another step (such as heartbeat) runs in between, and
  // `verify` with `latest` works from the ledger whatever the landing check says.
  const checking = Boolean(session) && command === 'verify' && given?.writes === 'latest';
  const last = checking ? lastSave(verifiedProject, session, { lockRoot })?.writes : undefined;
  const activeKeptLedger = (!last || !isRelease(last)) ? searchOf(verifiedProject, session)?.ledger : undefined;
  const skipLanding = Boolean(
    (checking && (!last || !isRelease(last)) && activeKeptLedger)
    || (SAVES_RECORDS.has(command) && keptLedgerForCmd),
  );
  const taken = takeRead(given, { session, lockRoot }, { project: verifiedProject, bound: true, look: ['check', 'report'].includes(command), skipLanding });
  if (taken.refusal?.missing) {
    // The run still lets go of this machine, as `unlock` does with any failed read. Not
    // when only its last save is missing in the Sheet: that one can still be sent again.
    if (command === 'unlock' && !taken.unsaved) {
      find(command, { ...given, read: undefined }, { ...options, lockRoot });
      endSearch(verifiedProject, session, given.runId, string(given.stop, 200));
    }
    if (prepared?.keeps) taken.refusal.reason += ONLY_MISSING;
    return taken.refusal;
  }
  let { input } = taken;
  options.onRead?.(taken.taken);
  // The conversation may have been compacted since, so nothing in it is needed.
  if (checking && input) {
    const activeRun = last?.runId ?? given?.runId ?? (taken.taken && ownRun(taken.taken.sheetId, session, { lockRoot }));
    const useLedger = activeKeptLedger && (!activeRun || activeKeptLedger.runId === activeRun) ? activeKeptLedger : last?.ledger;
    let isV2Sheet = Boolean(useLedger);
    if (!isV2Sheet && input?.tabs?.Profile?.pages) {
      try {
        isV2Sheet = peekSchemaVersion(parseTable('Profile', assemblePages('Profile', input.tabs.Profile.pages)).records) === 2;
      } catch {
        isV2Sheet = false;
      }
    }
    if (isV2Sheet && !useLedger && !(last && isRelease(last))) {
      if (searchOf(verifiedProject, session)?.plan) {
        return forClaude({ ok: false, correct: true, reason: 'The last `plan` was refused, so nothing of it is saved. Put right what its answer named and run it again, before you go on.' }, input);
      }
      return forClaude({
        ok: false,
        reason: 'No open save or ledger is stored for this run, so it cannot be shown that everything landed. Nothing was changed. Run the step again from a fresh read.',
      }, input);
    }
    const writes = last && isRelease(last)
      ? last
      : useLedger
        ? { runId: useLedger.runId, appends: [], updates: [], ledger: useLedger }
        : { runId: activeRun, appends: [], updates: [] };
    input = { ...input, writes: { ...writes, runId: writes.runId ?? activeRun } };
  }
  const mailbox = session && input?.binding?.mailbox;
  // Inside, an alert search goes by its plain name. One made without the account is none.
  const plain = (query) => ALERT_SEARCHES.find((search) => inMailbox(search, mailbox, session) === query) ?? (ALERT_SEARCHES.includes(query) ? `${query}, in no known mailbox` : query);
  if (session && Array.isArray(input?.passes)) {
    input = { ...input, passes: input.passes.map((pass) => (sourceName(pass?.source) === 'alerts' && pass.query !== undefined
      ? { ...pass, query: Array.isArray(pass.query) ? pass.query.map(plain) : plain(pass.query) } : pass)) };
  }
  const result = steps(command, taken.refusal ? {} : input, { ...options, lockRoot, mailbox, project: verifiedProject, prepared }, taken.refusal?.reason);
  if (prepared?.keeps && result.missing && !result.correct) result.reason += ONLY_MISSING;
  if (command === 'plan' && result.code === 'LEDGER_PENDING' && keptBefore?.run) {
    changeSearch(verifiedProject, session, keptBefore.run, (search) => {
      if (priorPlan !== undefined) search.plan = priorPlan;
      else delete search.plan;
    });
  }
  if (SAVES_RECORDS.has(command) && result.writes?.ledger) {
    keepLedger(verifiedProject, session, result.writes);
  }
  if (command === 'verify' && (result.ok || result.ledgerClosed) && input?.writes?.runId && input?.writes?.ledger) {
    let closedStored = false;
    changeSearch(verifiedProject, session, input.writes.runId, (search) => {
      if (sameLedger(search.ledger, input.writes.ledger)) {
        delete search.ledger;
        closedStored = true;
      }
    });
    if (session && closedStored) forgetKept(verifiedProject, session, ['save', 'sent']);
  }
  if (command === 'plan' && result.ok) {
    const { notSeen, bySystem } = settleLists(verifiedProject, session, given.runId, { done: prepared.done, input: given, saved: result.saved, summary: result.summary, now: at });
    delete result.saved;
    if (result.next) {
      Object.assign(result.next, {
        ...(bySystem && Object.keys(bySystem).length && { listsRead: bySystem }), ...(notSeen && { toShow: notSeen }),
        how: `${notSeen ? 'First run `lists.mjs` `read` again for those in `toShow`. ' : ''}Search for other titles for this work, other kinds of employer and the hiring systems least read so far, not what is in \`searched\`. Read all the lists it leads to in one call.`,
      });
    }
  }
  // A `plan` that was refused handed out nothing to save. To say that all is saved would hide it.
  if (checking && result.ok && searchOf(verifiedProject, session)?.plan) return { ok: false, correct: true, reason: 'The last `plan` was refused, so nothing of it is saved. Put right what its answer named and run it again, before you go on.' };
  if (command === 'unlock' && result.ok) {
    changeSearch(verifiedProject, session, given.runId, (search) => { delete search.ledger; });
    endSearch(verifiedProject, session, given.runId, string(given.stop, 200));
  }
  if (session && !result.ok && !result.missing && input?.binding?.sheetId) forgetMailbox({ binding: input.binding, runId: input.runId, lockRoot });
  return session ? forClaude(result, input ?? {}) : result;
}

function steps(command, input, options, refused) {
  const now = input?.now ?? new Date().toISOString();
  const versions = options.versions ?? SCHEMA_VERSIONS;
  const env = { prepared: options.prepared, mailbox: options.mailbox, session: options.session, project: options.project, newId: options.newId ?? randomUUID, lockOptions: { root: options.lockRoot }, canApply: options.canApply ?? canApplyHere(), versions };
  const blocked = (reason, missing, code) => {
    // The report needs no writer, and `searches` reads no Sheet.
    const found = missing && command !== 'searches' && proven(input, input?.binding, { writer: command !== 'report', tabs: TAB_LIST, versions });
    if (missing && !found) return { ok: false, ...(code && { code }), reason, missing };
    const why = found ? found.refusal.reason : reason;
    return {
      ok: false, ...(code && { code }), reason: why,
      screen: renderScreen({
        skill: 'Find', time: screenTime(now, savedZone(input?.tabs)), items: ['! Find cannot run', external(why, 400), 'Nothing was changed'],
        actions: [WAYS_ON.find(([pattern]) => pattern.test(why))?.[1] ?? 'Fix what is described above, then say “find jobs” again.'],
      }),
    };
  };
  let ctxVersion = null;
  const detectVersion = () => {
    if (ctxVersion !== null) return ctxVersion;
    try {
      const pages = input?.tabs?.Profile?.pages;
      if (!pages) return SCHEMA_VERSION;
      const raw = assemblePages('Profile', pages);
      try {
        return peekSchemaVersion(parseTable('Profile', raw).records);
      } catch {
        const [hdr, ...rows] = raw ?? [];
        const k = Array.isArray(hdr) ? hdr.indexOf('key') : -1;
        const v = Array.isArray(hdr) ? hdr.indexOf('value') : -1;
        if (k >= 0 && v >= 0) {
          const hit = rows.find((r) => r?.[k] === 'schemaVersion');
          if (hit && (hit[v] === 2 || String(hit[v]).trim() === '2')) return 2;
        }
      }
    } catch { /* unreadable Profile -> default to version 1 */ }
    return SCHEMA_VERSION;
  };
  if (refused) return blocked(refused);
  const gap = lacks(input, NEEDS[command] ?? []);
  try {
    if (command === 'searches') {
      if (env.session && !env.lockOptions.root) return blocked(NO_ROOT().reason, NO_ROOT().missing);
      return searches({ ...input, now }, env);
    }
    if (command !== 'unlock' && !Object.hasOwn(COMMANDS, command)) correct('That step is not known.');
    if (!env.lockOptions.root && typeof input?.root === 'string' && input.root.trim()) return blocked(NO_ROOT().reason, NO_ROOT().missing);
    if (gap) return blocked(gap.reason, gap.missing);
    if (command === 'unlock') {
      if (!env.lockOptions.root) return blocked(NO_ROOT().reason, NO_ROOT().missing);
      return unlock({ ...input, now }, env);
    }
    const ctx = read(input, versions);
    ctxVersion = ctx.version;
    if (!env.lockOptions.root) return blocked(NO_ROOT().reason, NO_ROOT().missing);
    prove(env.project, env.session, ctx.store);
    return COMMANDS[command](ctx, { ...input, now }, env);
  } catch (error) {
    if (error instanceof Correction) return { ok: false, correct: true, reason: error.message, ...(error.missing && { missing: error.missing }) };
    const lockReason = lockErrorReason(error);
    if (lockReason) return blocked(lockReason);
    if (!(error instanceof TapjobError) && !(error instanceof Refusal)) throw error;
    const code = error.code && (detectVersion() === 2 || error instanceof Refusal) ? error.code : undefined;
    return blocked(error.message, error.missing, code);
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const session = claudeSession();
  let taken;
  let result;
  try {
    const copyFault = copyFolderFault(input);
    if (copyFault) {
      result = { ok: false, reason: copyFault };
    } else {
      const [, , named] = process.argv;
      const project = typeof input?.root === 'string' ? input.root : undefined;
      const resolved = resolveLockRoot(project);
      const lockRoot = resolved.ok ? resolved.lockRoot : undefined;
      const twice = named && input?.step && input.step !== named;
      // No SAVE behind it sends what an earlier step left.
      if (twice) retirePendingSave(resolved.project, session);
      result = twice ? { ok: false, reason: `The step is named twice: \`${named}\` as an argument and another in \`step\`. Name one.` } : find(named ?? input?.step, input, { session, onRead: (read) => { taken = read; } });
      if (taken) {
        const { writes, ...answer } = result;
        result = keepSave(answer, { ...writes, writes }, { session, project: resolved.project ?? project, taken, step: named ?? input?.step, lockRoot });
      }
    }
  } catch (error) {
    // The message is left out: it may hold private text.
    result = { ok: false, reason: lockErrorReason(error) ?? `The step stopped (${error.code ?? error.name}), and nothing was planned. Check that its input is as the guide says, then run it again.` };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

// Shared version 2 readable columns for Jobs (`applicationStatus` and `employerHistory`)
// and their cautious write ordering across every saving step.
// No decision reads these texts; every saving step puts right any text that differs from the records.
import { HISTORY_OUTCOMES, openHistory, samePosting, toldApplied, unsettled } from './history.mjs';
import { isIntegrityHoldEntry, NOT_KEPT } from './history-events.mjs';
import { SENT, UNRESOLVED } from './states.mjs';

export const APPLICATION_STATUS = {
  NOT_CONFIRMED: 'May have applied, not confirmed',
  APPLIED: 'Applied',
  NEEDS_REVIEW: 'May have applied, needs review',
  ENDED: 'Earlier application ended',
  NONE: 'No application recorded',
};

export const NO_EMPLOYER_HISTORY = 'None recorded under this employer name';

export const STATUS_RANK = {
  [APPLICATION_STATUS.NONE]: 0,
  [APPLICATION_STATUS.ENDED]: 1,
  [APPLICATION_STATUS.NEEDS_REVIEW]: 2,
  [APPLICATION_STATUS.APPLIED]: 3,
  [APPLICATION_STATUS.NOT_CONFIRMED]: 4,
};

const ENDED_OUTCOMES = ['rejected', 'withdrawn', 'closed'];
const counts = (h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous' || h.confidence === NOT_KEPT;
const isCertain = (h) => HISTORY_OUTCOMES.includes(h.outcome) && h.outcome !== 'uncertain' && h.confidence !== 'ambiguous' && h.confidence !== NOT_KEPT;

function isClosedAttempt(app, repliesByApp) {
  if (ENDED_OUTCOMES.includes(app.replyState)) return true;
  const replies = repliesByApp.get(app.applicationId);
  return Boolean(replies?.some((r) => r.kind === 'rejection' && r.match === 'matched'));
}

// Compute both `applicationStatus` and the `employerHistory` group for one posting
// (given all job records of that posting, their applications, replies, and integrity).
function classifyPosting(sameJobs, apps, repliesByApp, integrity, toldJobIds) {
  // 1. May have applied, not confirmed: an attempt by Tapjob is submitting or uncertain
  if (apps.some((a) => UNRESOLVED.includes(a.state))) {
    return { status: APPLICATION_STATUS.NOT_CONFIRMED, group: 'notConfirmed' };
  }

  const sentApps = apps.filter((a) => SENT.includes(a.state));
  const hasOpenSentAttempt = sentApps.some((a) => !isClosedAttempt(a, repliesByApp));
  const hasOpenCertainHistory = sameJobs.some((other) => {
    const certain = (other.history ?? []).filter((h) => !isIntegrityHoldEntry(h) && isCertain(h) && h.outcome !== 'notApplied');
    return certain.length > 0 && openHistory({ history: certain });
  });

  const anyNotWhole = sameJobs.some((other) => integrity?.get(other.jobId)?.whole === false);
  const anyTold = sameJobs.some((other) => toldJobIds.has(other.jobId));
  const anyOpenHistory = sameJobs.some((other) => openHistory(other));
  const anyUnsettledOpen = sameJobs.some((other) => openHistory(other) && (other.history ?? []).some((h) => isIntegrityHoldEntry(h) || unsettled(h) || h.confidence === NOT_KEPT));

  const anyEndedAttempt = sentApps.length > 0;
  const anyEndedHistory = sameJobs.some((other) => (other.history ?? []).some((h) => !isIntegrityHoldEntry(h) && counts(h)));

  // applicationStatus table order: not confirmed > Applied > needs review > ended > none
  let status = APPLICATION_STATUS.NONE;
  if (hasOpenSentAttempt || hasOpenCertainHistory) status = APPLICATION_STATUS.APPLIED;
  else if (anyNotWhole || anyTold || anyOpenHistory) status = APPLICATION_STATUS.NEEDS_REVIEW;
  else if (anyEndedAttempt || anyEndedHistory) status = APPLICATION_STATUS.ENDED;

  // employerHistory group order: not confirmed > needs review > open > ended
  let group = null;
  if (anyNotWhole || anyTold || anyUnsettledOpen) group = 'needsReview';
  else if (hasOpenSentAttempt || hasOpenCertainHistory) group = 'open';
  else if (anyOpenHistory) group = 'needsReview';
  else if (anyEndedAttempt || anyEndedHistory) group = 'ended';

  return { status, group };
}

export function formatEmployerHistory(c) {
  const parts = [];
  if (c.notConfirmed) parts.push(`Not confirmed: ${c.notConfirmed}.`);
  if (c.needsReview) parts.push(`Needs review: ${c.needsReview}.`);
  if (c.open) parts.push(`Open: ${c.open}.`);
  if (c.ended) parts.push(`Ended: ${c.ended}.`);
  return parts.length ? parts.join(' ') : NO_EMPLOYER_HISTORY;
}

export function parseEmployerHistoryCounts(text) {
  const out = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
  if (typeof text !== 'string' || !text.trim() || text === NO_EMPLOYER_HISTORY) return out;
  const read = (label) => {
    const m = new RegExp(`(?:^|\\. )${label}: (\\d+)\\.`).exec(text);
    return m ? Number(m[1]) : 0;
  };
  out.notConfirmed = read('Not confirmed');
  out.needsReview = read('Needs review');
  out.open = read('Open');
  out.ended = read('Ended');
  return out;
}

// Group jobs into connected components of `samePosting`, in near-linear time.
function groupByPosting(jobs) {
  const n = jobs.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const nxt = parent[cur];
      parent[cur] = r;
      cur = nxt;
    }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Index by (employerKey, postingId) and by exact/canonical URLs; fall back to samePosting
  // inside any shared bucket so the grouping matches `samePosting` 100%.
  const byPostingKey = new Map();
  const byEmployer = new Map();
  for (let i = 0; i < n; i += 1) {
    const j = jobs[i];
    if (j.postingId) {
      const k = `${j.employerKey ?? ''}\0${j.postingId}`;
      const first = byPostingKey.get(k);
      if (first !== undefined) union(first, i);
      else byPostingKey.set(k, i);
    }
    const ek = j.employerKey ?? '';
    let bucket = byEmployer.get(ek);
    if (!bucket) byEmployer.set(ek, (bucket = []));
    bucket.push(i);
  }
  // Check URL/alias overlap across all jobs (canonicalUrl is already memoized in history.mjs)
  const byUrl = new Map();
  for (let i = 0; i < n; i += 1) {
    const j = jobs[i];
    const refs = [j.url, ...(j.aliases ?? [])].filter(Boolean);
    if (!refs.length) continue;
    for (const raw of refs) {
      // Normalize using samePosting via a representative per normalized key
      let norm;
      try {
        const u = new URL(raw);
        u.hash = '';
        for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key)) u.searchParams.delete(key);
        u.searchParams.sort();
        norm = `${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
      } catch {
        norm = raw.trim();
      }
      const first = byUrl.get(norm);
      if (first !== undefined) {
        if (samePosting(jobs[first], j)) union(first, i);
      } else {
        byUrl.set(norm, i);
      }
    }
  }

  const components = new Map();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    let list = components.get(r);
    if (!list) components.set(r, (list = []));
    list.push(jobs[i]);
  }
  return [...components.values()];
}

// Compute `{ applicationStatus, employerHistory, counts, group }` for every job in `store` in O(N).
export function readableTextsForStore(store, { pendingEventJobIds = new Set(), pendingAppliedJobIds = new Set() } = {}) {
  const jobs = store?.jobs ?? [];
  const appsByJob = new Map();
  const toldJobIds = new Set();
  for (const app of (store?.applications ?? [])) {
    let list = appsByJob.get(app.jobId);
    if (!list) appsByJob.set(app.jobId, (list = []));
    list.push(app);
    if (app.blockers?.includes('history') && app.state !== 'failed') toldJobIds.add(app.jobId);
  }
  const repliesByApp = new Map();
  for (const reply of (store?.replies ?? [])) {
    if (!reply.applicationId) continue;
    let list = repliesByApp.get(reply.applicationId);
    if (!list) repliesByApp.set(reply.applicationId, (list = []));
    list.push(reply);
  }

  const components = groupByPosting(jobs);
  const compInfo = [];
  const compByJobId = new Map();
  const employerTotals = new Map();

  for (const comp of components) {
    const apps = comp.flatMap((j) => appsByJob.get(j.jobId) ?? []);
    const classified = classifyPosting(comp, apps, repliesByApp, store?.historyIntegrity, toldJobIds);
    // A job with pending `ApplicationHistory` rows is temporarily not whole until all its
    // rows land — and if one of those rows is a certain `applied` row paired with a later
    // ending row, mid-save (after `applied` lands and before the ending row lands) its
    // record-derived status temporarily rises to `Applied` (Rank 3)!
    const hasPendingApplied = comp.some((j) => pendingAppliedJobIds.has(j.jobId));
    const hasPendingEvents = comp.some((j) => pendingEventJobIds.has(j.jobId));
    let { status, group } = classified;
    if (hasPendingApplied && STATUS_RANK[status] < STATUS_RANK[APPLICATION_STATUS.APPLIED]) {
      status = APPLICATION_STATUS.APPLIED;
      if (group !== 'notConfirmed' && group !== 'open') group = 'needsReview';
    } else if (hasPendingEvents && STATUS_RANK[status] < STATUS_RANK[APPLICATION_STATUS.NEEDS_REVIEW]) {
      status = APPLICATION_STATUS.NEEDS_REVIEW;
      group = 'needsReview';
    }
    const employers = new Set(comp.map((j) => j.employerKey).filter(Boolean));
    const entry = { comp, status, group, employers };
    compInfo.push(entry);
    for (const j of comp) compByJobId.set(j.jobId, entry);
    if (group) {
      for (const ek of employers) {
        let tot = employerTotals.get(ek);
        if (!tot) employerTotals.set(ek, (tot = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 }));
        tot[group] += 1;
      }
    }
  }

  const result = new Map();
  for (const job of jobs) {
    const entry = compByJobId.get(job.jobId);
    const counts = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
    if (job.employerKey) {
      const tot = employerTotals.get(job.employerKey);
      if (tot) {
        counts.notConfirmed = tot.notConfirmed;
        counts.needsReview = tot.needsReview;
        counts.open = tot.open;
        counts.ended = tot.ended;
        // Subtract this posting's own group so only OTHER postings at the employer are counted.
        if (entry.group && entry.employers.has(job.employerKey)) {
          counts[entry.group] -= 1;
        }
      }
    }
    result.set(job.jobId, {
      applicationStatus: entry.status,
      employerHistory: formatEmployerHistory(counts),
      counts,
      group: entry.group,
    });
  }
  return result;
}

export function applicationStatusFor(store, job) {
  return readableTextsForStore(store).get(job.jobId)?.applicationStatus ?? APPLICATION_STATUS.NONE;
}

export function employerHistoryFor(store, job) {
  return readableTextsForStore(store).get(job.jobId)?.employerHistory ?? NO_EMPLOYER_HISTORY;
}

export function employerHistoryCountsFor(store, job) {
  return readableTextsForStore(store).get(job.jobId)?.counts ?? { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
}

// Whether a job's written `applicationStatus` or `employerHistory` text says less than the records.
export function textSaysLessThanRecords(store, job) {
  const actual = readableTextsForStore(store).get(job.jobId);
  if (!actual) return false;
  const writtenRank = Object.hasOwn(STATUS_RANK, job.applicationStatus) ? STATUS_RANK[job.applicationStatus] : -1;
  if (writtenRank < STATUS_RANK[actual.applicationStatus]) return true;
  const writtenCounts = parseEmployerHistoryCounts(job.employerHistory);
  const writtenActive = writtenCounts.notConfirmed + writtenCounts.needsReview + writtenCounts.open;
  const actualActive = actual.counts.notConfirmed + actual.counts.needsReview + actual.counts.open;
  if (writtenActive < actualActive) return true;
  const writtenTotal = writtenActive + writtenCounts.ended;
  const actualTotal = actualActive + actual.counts.ended;
  if (writtenTotal < actualTotal) return true;
  return false;
}

// Plan version 2 readable column updates for every job in `afterStore`, split into:
// - `before`: status moves UP the table, or summary changes without any of its first three counts falling
// - `after`: status moves DOWN the table, or one of the summary's first three counts falls
// - `newJobTexts`: Map<jobId, { applicationStatus, employerHistory }> for newly appended jobs
// When `pendingEventJobIds` is non-empty, jobs whose `ApplicationHistory` rows have not landed yet
// are temporarily not whole during the save; if their final status is below `May have applied, needs review`,
// an intermediate cautious value goes in `before` (or on the appended row) and the final value goes in `after`.
// Returns empty lists on version 1.
export function planReadableUpdates(beforeStore, afterStore, updateFn, { newJobIds = new Set(), pendingEventJobIds = new Set(), pendingAppliedJobIds = new Set() } = {}) {
  if (afterStore?.profile?.schemaVersion !== 2) {
    return { before: [], after: [], newJobTexts: new Map() };
  }
  const finalMap = readableTextsForStore(afterStore);
  const midMap = (pendingEventJobIds.size || pendingAppliedJobIds.size)
    ? readableTextsForStore(afterStore, { pendingEventJobIds, pendingAppliedJobIds })
    : finalMap;
  const beforeById = new Map((beforeStore?.jobs ?? []).map((j) => [j.jobId, j]));
  const before = [];
  const after = [];
  const newJobTexts = new Map();

  for (const job of (afterStore.jobs ?? [])) {
    const finalTarget = finalMap.get(job.jobId);
    const midTarget = midMap.get(job.jobId);
    if (!finalTarget || !midTarget) continue;
    if (newJobIds.has(job.jobId) || !beforeById.has(job.jobId)) {
      newJobTexts.set(job.jobId, {
        applicationStatus: midTarget.applicationStatus,
        employerHistory: midTarget.employerHistory,
      });
      continue;
    }
    const cur = beforeById.get(job.jobId);
    // Application status
    const curRank = Object.hasOwn(STATUS_RANK, cur.applicationStatus) ? STATUS_RANK[cur.applicationStatus] : -1;
    const midRank = STATUS_RANK[midTarget.applicationStatus];
    const finalRank = STATUS_RANK[finalTarget.applicationStatus];
    if (midTarget.applicationStatus !== finalTarget.applicationStatus) {
      if (cur.applicationStatus !== midTarget.applicationStatus && midRank > curRank) {
        before.push(...updateFn('Jobs', job.jobId, { applicationStatus: midTarget.applicationStatus }));
      }
      if ((midRank > curRank ? midTarget.applicationStatus : cur.applicationStatus) !== finalTarget.applicationStatus) {
        after.push(...updateFn('Jobs', job.jobId, { applicationStatus: finalTarget.applicationStatus }));
      }
    } else if (cur.applicationStatus !== finalTarget.applicationStatus) {
      const cells = updateFn('Jobs', job.jobId, { applicationStatus: finalTarget.applicationStatus });
      if (finalRank > curRank) before.push(...cells);
      else after.push(...cells);
    }

    // Employer history summary
    const firstThreeFell = (fromCounts, toCounts) => toCounts.notConfirmed < fromCounts.notConfirmed
      || toCounts.needsReview < fromCounts.needsReview
      || toCounts.open < fromCounts.open;
    const curCounts = parseEmployerHistoryCounts(cur.employerHistory);
    if (midTarget.employerHistory !== finalTarget.employerHistory) {
      let currentShown = cur.employerHistory;
      if (cur.employerHistory !== midTarget.employerHistory && !firstThreeFell(curCounts, midTarget.counts)) {
        before.push(...updateFn('Jobs', job.jobId, { employerHistory: midTarget.employerHistory }));
        currentShown = midTarget.employerHistory;
      }
      if (currentShown !== finalTarget.employerHistory) {
        after.push(...updateFn('Jobs', job.jobId, { employerHistory: finalTarget.employerHistory }));
      }
    } else if (cur.employerHistory !== finalTarget.employerHistory) {
      const cells = updateFn('Jobs', job.jobId, { employerHistory: finalTarget.employerHistory });
      if (firstThreeFell(curCounts, finalTarget.counts)) after.push(...cells);
      else before.push(...cells);
    }
  }

  return { before, after, newJobTexts };
}

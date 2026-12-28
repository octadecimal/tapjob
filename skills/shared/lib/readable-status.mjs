// Shared version 2 readable columns for Jobs (`applicationStatus` and `employerHistory`)
// and their cautious write ordering across every saving step.
// No decision reads these texts; every saving step puts right any text that differs from the records.
import { hasOpenSiteWarning, HISTORY_OUTCOMES, openHistory, samePosting, unsettled } from './history.mjs';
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

const RANK_TO_STATUS = [
  APPLICATION_STATUS.NONE,
  APPLICATION_STATUS.ENDED,
  APPLICATION_STATUS.NEEDS_REVIEW,
  APPLICATION_STATUS.APPLIED,
  APPLICATION_STATUS.NOT_CONFIRMED,
];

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

const EMP_TEXT_RE = /^(?:Not confirmed: \d+\.)?(?: ?Needs review: \d+\.)?(?: ?Open: \d+\.)?(?: ?Ended: \d+\.)?$/;
export function isValidEmployerHistory(text) {
  if (typeof text !== 'string') return false;
  if (text === NO_EMPLOYER_HISTORY) return true;
  if (!text || !EMP_TEXT_RE.test(text)) return false;
  return formatEmployerHistory(parseEmployerHistoryCounts(text)) === text;
}

const GROUP_RANK = { null: 0, ended: 1, open: 2, needsReview: 3, notConfirmed: 4 };
const RANK_TO_GROUP = [null, 'ended', 'open', 'needsReview', 'notConfirmed'];
const groupRank = (g) => (g ? (GROUP_RANK[g] ?? 0) : 0);

// A higher group covers a lower one: Not confirmed > Needs review > Open > Ended.
// `shown` covers `required` iff every cumulative prefix count of `shown` is >= `required`.
function countsCover(shown, required) {
  const s1 = shown.notConfirmed;
  const r1 = required.notConfirmed;
  const s2 = s1 + shown.needsReview;
  const r2 = r1 + required.needsReview;
  const s3 = s2 + shown.open;
  const r3 = r2 + required.open;
  const s4 = s3 + shown.ended;
  const r4 = r3 + required.ended;
  return s1 >= r1 && s2 >= r2 && s3 >= r3 && s4 >= r4;
}

// Least upper bound (join) under cumulative dominance: covers every histogram in `list`
// without inflating the total count beyond the maximum total in `list`.
function coveringCounts(...list) {
  const t1 = Math.max(0, ...list.map((c) => c.notConfirmed));
  const t2 = Math.max(t1, ...list.map((c) => c.notConfirmed + c.needsReview));
  const t3 = Math.max(t2, ...list.map((c) => c.notConfirmed + c.needsReview + c.open));
  const t4 = Math.max(t3, ...list.map((c) => c.notConfirmed + c.needsReview + c.open + c.ended));
  return { notConfirmed: t1, needsReview: t2 - t1, open: t3 - t2, ended: t4 - t3 };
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
  const version = store?.profile?.schemaVersion === 2 ? 2 : 1;
  const appsByJob = new Map();
  const toldJobIds = new Set();
  for (const app of (store?.applications ?? [])) {
    let list = appsByJob.get(app.jobId);
    if (!list) appsByJob.set(app.jobId, (list = []));
    list.push(app);
    if (hasOpenSiteWarning(app, { version })) toldJobIds.add(app.jobId);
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
    } else if (hasPendingEvents && STATUS_RANK[status] < STATUS_RANK[APPLICATION_STATUS.NEEDS_REVIEW]) {
      status = APPLICATION_STATUS.NEEDS_REVIEW;
    }
    if (hasPendingEvents && group !== 'notConfirmed') {
      group = 'needsReview';
    } else if (hasPendingApplied && group !== 'notConfirmed' && group !== 'open') {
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
  if (!isValidEmployerHistory(job.employerHistory)) return true;
  return !countsCover(parseEmployerHistoryCounts(job.employerHistory), actual.counts);
}

// Plan version 2 readable column updates for every job in `afterStore`, split into:
// - `before`: a covering text written ahead of the records whenever the current cell
//   says less than the records before, during, or after the save (or is invalid)
// - `after`: the final text written after the records whenever the covering/current
//   text says more than the final records (e.g. a status or group count falls)
// - `newJobTexts`: Map<jobId, { applicationStatus, employerHistory }> for newly appended jobs
// Returns empty lists on version 1.
export function planReadableUpdates(beforeStore, afterStore, updateFn, { newJobIds = new Set(), pendingEventJobIds = new Set(), pendingAppliedJobIds = new Set() } = {}) {
  if (afterStore?.profile?.schemaVersion !== 2) {
    return { before: [], after: [], newJobTexts: new Map() };
  }
  const beforeMap = readableTextsForStore(beforeStore);
  const finalMap = readableTextsForStore(afterStore);
  const midMap = (pendingEventJobIds.size || pendingAppliedJobIds.size)
    ? readableTextsForStore(afterStore, { pendingEventJobIds, pendingAppliedJobIds })
    : finalMap;
  const beforeById = new Map((beforeStore?.jobs ?? []).map((j) => [j.jobId, j]));
  const before = [];
  const after = [];
  const newJobTexts = new Map();

  // Compute each posting's peak status and peak group across before, mid, and final
  // so that any intermediate cut where one posting has risen before another has fallen
  // is still covered without over-counting a single posting.
  const afterComponents = groupByPosting(afterStore.jobs ?? []);
  const compPeakByJobId = new Map();
  const employerPeakTotals = new Map();
  for (const comp of afterComponents) {
    let peakStatusRank = 0;
    let peakGroupRank = 0;
    for (const j of comp) {
      for (const map of [beforeMap, midMap, finalMap]) {
        const entry = map.get(j.jobId);
        if (!entry) continue;
        const sr = STATUS_RANK[entry.applicationStatus] ?? 0;
        if (sr > peakStatusRank) peakStatusRank = sr;
        const gr = groupRank(entry.group);
        if (gr > peakGroupRank) peakGroupRank = gr;
      }
    }
    const peakGroup = RANK_TO_GROUP[peakGroupRank];
    const employers = new Set(comp.map((j) => j.employerKey).filter(Boolean));
    const info = { peakStatusRank, peakGroup, employers };
    for (const j of comp) compPeakByJobId.set(j.jobId, info);
    if (peakGroup) {
      for (const ek of employers) {
        let tot = employerPeakTotals.get(ek);
        if (!tot) employerPeakTotals.set(ek, (tot = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 }));
        tot[peakGroup] += 1;
      }
    }
  }

  const peakCountsFor = (job) => {
    const info = compPeakByJobId.get(job.jobId);
    const out = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
    if (job.employerKey) {
      const tot = employerPeakTotals.get(job.employerKey);
      if (tot) {
        out.notConfirmed = tot.notConfirmed;
        out.needsReview = tot.needsReview;
        out.open = tot.open;
        out.ended = tot.ended;
        if (info?.peakGroup && info.employers.has(job.employerKey)) {
          out[info.peakGroup] -= 1;
        }
      }
    }
    return out;
  };

  for (const job of (afterStore.jobs ?? [])) {
    const finalTarget = finalMap.get(job.jobId);
    const midTarget = midMap.get(job.jobId);
    if (!finalTarget || !midTarget) continue;
    const compPeak = compPeakByJobId.get(job.jobId);
    const peakCounts = peakCountsFor(job);

    if (newJobIds.has(job.jobId) || !beforeById.has(job.jobId)) {
      const statusRank = Math.max(compPeak?.peakStatusRank ?? 0, STATUS_RANK[midTarget.applicationStatus], STATUS_RANK[finalTarget.applicationStatus]);
      const empCounts = coveringCounts(peakCounts, midTarget.counts, finalTarget.counts);
      newJobTexts.set(job.jobId, {
        applicationStatus: RANK_TO_STATUS[statusRank],
        employerHistory: formatEmployerHistory(empCounts),
      });
      continue;
    }
    const cur = beforeById.get(job.jobId);
    const beforeTarget = beforeMap.get(job.jobId) ?? midTarget;

    // Application status: cover before, mid, and final before records; lower to final after records.
    const curRank = Object.hasOwn(STATUS_RANK, cur.applicationStatus) ? STATUS_RANK[cur.applicationStatus] : -1;
    const reqRank = Math.max(
      compPeak?.peakStatusRank ?? 0,
      STATUS_RANK[beforeTarget.applicationStatus],
      STATUS_RANK[midTarget.applicationStatus],
      STATUS_RANK[finalTarget.applicationStatus],
    );
    const reqStatus = RANK_TO_STATUS[reqRank];
    if (curRank < reqRank) {
      before.push(...updateFn('Jobs', job.jobId, { applicationStatus: reqStatus }));
      if (reqStatus !== finalTarget.applicationStatus) {
        after.push(...updateFn('Jobs', job.jobId, { applicationStatus: finalTarget.applicationStatus }));
      }
    } else if (cur.applicationStatus !== finalTarget.applicationStatus) {
      after.push(...updateFn('Jobs', job.jobId, { applicationStatus: finalTarget.applicationStatus }));
    }

    // Employer history summary: cover per-posting peaks (and before/mid/final) before records;
    // lower to final counts after records.
    const reqCounts = coveringCounts(peakCounts, beforeTarget.counts, midTarget.counts, finalTarget.counts);
    const curValid = isValidEmployerHistory(cur.employerHistory);
    const curCounts = curValid ? parseEmployerHistoryCounts(cur.employerHistory) : null;
    const curCovers = curValid && countsCover(curCounts, reqCounts);
    if (!curCovers) {
      const beforeText = countsCover(finalTarget.counts, reqCounts)
        ? finalTarget.employerHistory
        : formatEmployerHistory(reqCounts);
      before.push(...updateFn('Jobs', job.jobId, { employerHistory: beforeText }));
      if (beforeText !== finalTarget.employerHistory) {
        after.push(...updateFn('Jobs', job.jobId, { employerHistory: finalTarget.employerHistory }));
      }
    } else if (cur.employerHistory !== finalTarget.employerHistory) {
      after.push(...updateFn('Jobs', job.jobId, { employerHistory: finalTarget.employerHistory }));
    }
  }

  return { before, after, newJobTexts };
}

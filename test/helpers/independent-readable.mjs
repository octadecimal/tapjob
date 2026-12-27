// Independent readable-text checker written directly from the plan's two tables
// (`applicationStatus` and `employerHistory`). Does NOT import production
// comparison helpers from `readable-status.mjs`.
import assert from 'node:assert/strict';
import { samePosting, openHistory, HISTORY_OUTCOMES } from '../../skills/shared/lib/history.mjs';
import { SENT, UNRESOLVED } from '../../skills/shared/lib/states.mjs';

export function independentCheckReadableTexts(store, label = '', { exact = false } = {}) {
  const rankOf = {
    'No application recorded': 0,
    'Earlier application ended': 1,
    'May have applied, needs review': 2,
    'Applied': 3,
    'May have applied, not confirmed': 4,
  };
  const endedOutcomes = new Set(['rejected', 'withdrawn', 'closed']);
  // Walk evidence once from first to last: a denial lifts only earlier warnings it names, once each.
  const openWarningOnApp = (app) => {
    if (app.state === 'failed') return false;
    const open = [];
    for (const e of (app.evidence ?? [])) {
      if (e.kind === 'historyWarning' && typeof e.at === 'string') {
        open.push(e);
      } else if (e.kind === 'historyDenied') {
        if (Array.isArray(e.warnings)) {
          for (const at of e.warnings) {
            const idx = open.findIndex((w) => w.at === at);
            if (idx >= 0) open.splice(idx, 1);
          }
        } else if (typeof e.at === 'string') {
          for (let i = open.length - 1; i >= 0; i -= 1) {
            if (open[i].at <= e.at) open.splice(i, 1);
          }
        }
      }
    }
    if (open.length > 0) return true;
    return app.blockers.includes('history');
  };
  const isClosedAttempt = (app) => endedOutcomes.has(app.replyState)
    || (store.replies ?? []).some((r) => r.applicationId === app.applicationId && r.kind === 'rejection' && r.match === 'matched');
  const isCertain = (h) => !h._integrityHold && HISTORY_OUTCOMES.includes(h.outcome) && h.outcome !== 'uncertain' && h.confidence !== 'ambiguous' && h.confidence !== 'notKept';
  const countsHist = (h) => !h._integrityHold && (h.outcome !== 'notApplied' || h.confidence === 'ambiguous' || h.confidence === 'notKept');

  // Group jobs into postings via samePosting connected components
  const visited = new Set();
  const postings = [];
  for (const job of store.jobs) {
    if (visited.has(job.jobId)) continue;
    const comp = [job];
    visited.add(job.jobId);
    for (let i = 0; i < comp.length; i += 1) {
      for (const other of store.jobs) {
        if (!visited.has(other.jobId) && samePosting(comp[i], other)) {
          visited.add(other.jobId);
          comp.push(other);
        }
      }
    }
    const apps = store.applications.filter((a) => comp.some((j) => j.jobId === a.jobId));
    const sent = apps.filter((a) => SENT.includes(a.state));
    const hasUnresolved = apps.some((a) => UNRESOLVED.includes(a.state));
    const hasOpenSent = sent.some((a) => !isClosedAttempt(a));
    const hasOpenCertain = comp.some((j) => {
      const c = (j.history ?? []).filter((h) => isCertain(h) && h.outcome !== 'notApplied');
      return c.length > 0 && openHistory({ history: c });
    });
    const anyNotWhole = comp.some((j) => store.historyIntegrity?.get(j.jobId)?.whole === false);
    const anyWarning = apps.some(openWarningOnApp);
    const anyOpenHist = comp.some((j) => openHistory(j));
    const anyUnsettledOpen = comp.some((j) => openHistory(j) && (j.history ?? []).some((h) => h._integrityHold || h.confidence === 'ambiguous' || h.confidence === 'notKept' || h.outcome === 'uncertain' || !HISTORY_OUTCOMES.includes(h.outcome)));
    const anyEnded = sent.length > 0 || comp.some((j) => (j.history ?? []).some(countsHist));

    // Plan table 1 (applicationStatus): Not confirmed > Applied > Needs review > Ended > None
    let status = 'No application recorded';
    if (hasUnresolved) status = 'May have applied, not confirmed';
    else if (hasOpenSent || hasOpenCertain) status = 'Applied';
    else if (anyNotWhole || anyWarning || anyOpenHist) status = 'May have applied, needs review';
    else if (anyEnded) status = 'Earlier application ended';

    // Plan table 2 (employerHistory): Not confirmed > Needs review > Open > Ended
    let group = null;
    if (hasUnresolved) group = 'notConfirmed';
    else if (anyNotWhole || anyWarning || anyUnsettledOpen) group = 'needsReview';
    else if (hasOpenSent || hasOpenCertain) group = 'open';
    else if (anyOpenHist) group = 'needsReview';
    else if (anyEnded) group = 'ended';

    postings.push({ comp, status, group, employers: new Set(comp.map((j) => j.employerKey).filter(Boolean)) });
  }

  const formatEmp = (c) => {
    const parts = [];
    if (c.notConfirmed) parts.push(`Not confirmed: ${c.notConfirmed}.`);
    if (c.needsReview) parts.push(`Needs review: ${c.needsReview}.`);
    if (c.open) parts.push(`Open: ${c.open}.`);
    if (c.ended) parts.push(`Ended: ${c.ended}.`);
    return parts.length ? parts.join(' ') : 'None recorded under this employer name';
  };

  const parseEmp = (text) => {
    if (text === 'None recorded under this employer name') return { ok: true, notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
    if (typeof text !== 'string' || !text) return { ok: false };
    const re = /^(?:Not confirmed: (\d+)\.)?(?: ?Needs review: (\d+)\.)?(?: ?Open: (\d+)\.)?(?: ?Ended: (\d+)\.)?$/;
    const m = re.exec(text);
    if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return { ok: false };
    return { ok: true, notConfirmed: Number(m[1] ?? 0), needsReview: Number(m[2] ?? 0), open: Number(m[3] ?? 0), ended: Number(m[4] ?? 0) };
  };

  for (const p of postings) {
    for (const job of p.comp) {
      const wRank = Object.hasOwn(rankOf, job.applicationStatus) ? rankOf[job.applicationStatus] : -1;
      const eRank = rankOf[p.status];
      assert.ok(wRank >= eRank, `${label}: applicationStatus "${job.applicationStatus}" < expected "${p.status}" for ${job.employer} (${job.jobId})`);
      if (exact) {
        assert.equal(job.applicationStatus, p.status, `${label}: applicationStatus "${job.applicationStatus}" != exact "${p.status}" for ${job.employer} (${job.jobId})`);
      }

      const expectedCounts = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
      if (job.employerKey) {
        for (const other of postings) {
          if (other === p || !other.group || !other.employers.has(job.employerKey)) continue;
          expectedCounts[other.group] += 1;
        }
      }
      const written = parseEmp(job.employerHistory);
      assert.equal(written.ok, true, `${label}: invalid employerHistory "${job.employerHistory}" for ${job.employer}`);
      // Cumulative dominance: a higher group covers a lower one.
      const w1 = written.notConfirmed;
      const e1 = expectedCounts.notConfirmed;
      const w2 = w1 + written.needsReview;
      const e2 = e1 + expectedCounts.needsReview;
      const w3 = w2 + written.open;
      const e3 = e2 + expectedCounts.open;
      const w4 = w3 + written.ended;
      const e4 = e3 + expectedCounts.ended;
      assert.ok(w1 >= e1, `${label}: notConfirmed fell below actual (${w1} < ${e1}) for ${job.employer}`);
      assert.ok(w2 >= e2, `${label}: notConfirmed+needsReview fell below actual (${w2} < ${e2}) for ${job.employer}`);
      assert.ok(w3 >= e3, `${label}: notConfirmed+needsReview+open fell below actual (${w3} < ${e3}) for ${job.employer}`);
      assert.ok(w4 >= e4, `${label}: total fell below actual (${w4} < ${e4}) for ${job.employer}`);
      if (exact) {
        const expectedText = formatEmp(expectedCounts);
        assert.equal(job.employerHistory, expectedText, `${label}: employerHistory "${job.employerHistory}" != exact "${expectedText}" for ${job.employer} (${job.jobId})`);
      }
    }
  }
}

// Independent readable-text checker written directly from the plan's two tables
// (`applicationStatus` and `employerHistory`). Does NOT import production
// comparison helpers from `readable-status.mjs`.
import assert from 'node:assert/strict';
import { samePosting, openHistory, HISTORY_OUTCOMES } from '../../skills/shared/lib/history.mjs';
import { SENT, UNRESOLVED } from '../../skills/shared/lib/states.mjs';

export function independentCheckReadableTexts(store, label = '') {
  const rankOf = {
    'No application recorded': 0,
    'Earlier application ended': 1,
    'May have applied, needs review': 2,
    'Applied': 3,
    'May have applied, not confirmed': 4,
  };
  const endedOutcomes = new Set(['rejected', 'withdrawn', 'closed']);
  const openWarningOnApp = (app) => {
    if (app.state === 'failed') return false;
    const warns = (app.evidence ?? []).filter((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
    if (warns.length) {
      const counts = new Map();
      for (const w of warns) counts.set(w.at, (counts.get(w.at) ?? 0) + 1);
      for (const d of (app.evidence ?? []).filter((e) => e.kind === 'historyDenied')) {
        if (Array.isArray(d.warnings)) {
          for (const at of d.warnings) if ((counts.get(at) ?? 0) > 0) counts.set(at, counts.get(at) - 1);
        } else if (typeof d.at === 'string') {
          for (const [at] of counts) if (at <= d.at) counts.set(at, 0);
        }
      }
      if ([...counts.values()].some((n) => n > 0)) return true;
    }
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

      const expectedCounts = { notConfirmed: 0, needsReview: 0, open: 0, ended: 0 };
      if (job.employerKey) {
        for (const other of postings) {
          if (other === p || !other.group || !other.employers.has(job.employerKey)) continue;
          expectedCounts[other.group] += 1;
        }
      }
      const written = parseEmp(job.employerHistory);
      assert.equal(written.ok, true, `${label}: invalid employerHistory "${job.employerHistory}" for ${job.employer}`);
      assert.ok(written.notConfirmed >= expectedCounts.notConfirmed, `${label}: notConfirmed fell below actual (${written.notConfirmed} < ${expectedCounts.notConfirmed}) for ${job.employer}`);
      assert.ok(written.needsReview >= expectedCounts.needsReview, `${label}: needsReview fell below actual (${written.needsReview} < ${expectedCounts.needsReview}) for ${job.employer}`);
      assert.ok(written.open >= expectedCounts.open, `${label}: open fell below actual (${written.open} < ${expectedCounts.open}) for ${job.employer}`);
      const wTot = written.notConfirmed + written.needsReview + written.open + written.ended;
      const eTot = expectedCounts.notConfirmed + expectedCounts.needsReview + expectedCounts.open + expectedCounts.ended;
      assert.ok(wTot >= eTot, `${label}: total fell below actual (${wTot} < ${eTot}) for ${job.employer}`);
    }
  }
}

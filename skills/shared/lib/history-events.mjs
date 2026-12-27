// Version 2 application history events, integrity list (`historyRows`),
// question marks, and shared planning for evidence, answers and old-cell copies.
import { APPLICATION_HISTORY_TAB, eventContent, SCHEMA_VERSION, tabsForVersion, TapjobError } from './schema.mjs';
import { digestOf, sha256 } from './digest.mjs';
import { ANSWERS, hasOpenSiteWarning, HISTORY_OUTCOMES, openExplicitWarnings, settleHistory, unsettled } from './history.mjs';
import { isDate, isObject, isTime } from './values.mjs';

export const HISTORY_ROWS_MAX_CHARS = 50000;
export const HISTORY_ROWS_MAX_ENTRIES = 1999;
export const MAX_CELL_CHARS = 50000;
export const MISSING_ROW_SEARCH_LIMIT = 5000;
export const NOT_KEPT = 'notKept';
export const INTEGRITY_HOLD_SOURCE = 'history check';

// 1,282 36-char UUIDs in a JSON array take 1 + 39 * 1282 = 49,999 chars <= 50,000.
const MAX_REPLACES_PER_ROW = 1282;
const ENDED = ['rejected', 'withdrawn', 'closed'];
const LIST_RE = /^[0-9a-f]{12}(?: [0-9a-f]{24})*$/;
const MARK_RE = /^(v1|v2):(\d{4}-\d{2}-\d{2}):(\d+):([01]):([^:|]*):([0-9a-f]{12}):([0-9a-f]{16})$/;

const counts = (h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous' || h.confidence === NOT_KEPT;
const isUnsettled = (h) => unsettled(h) || h.confidence === NOT_KEPT;
const isCertain = (h) => HISTORY_OUTCOMES.includes(h.outcome) && h.outcome !== 'uncertain' && h.confidence !== 'ambiguous' && h.confidence !== NOT_KEPT;
const when = (h) => (isDate(h.date) || isTime(h.date) ? Date.parse(h.date) : NaN);
export const isIntegrityHoldEntry = (entry) => Boolean(entry && entry._integrityHold === true);
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortRows = (rows) => [...rows].sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));
const sameStrings = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

// ---- postingMatch, eventId, digests and historyRows -------------------------

export function hasPostingRef(job) {
  return Boolean(
    (typeof job?.postingId === 'string' && job.postingId.trim())
    || (typeof job?.url === 'string' && job.url.trim())
    || (Array.isArray(job?.aliases) && job.aliases.some((a) => typeof a === 'string' && a.trim())),
  );
}

// `employerOnly` when the job has no posting ID, URL or alias (even if confirmed).
// Otherwise `exact` for a confirmed entry and `unclear` for any other.
export function postingMatchFor(job, entry) {
  if (!hasPostingRef(job)) return 'employerOnly';
  return entry?.confidence === 'confirmed' ? 'exact' : 'unclear';
}

export function eventIdFor(row) {
  const h = digestOf(['historyEventId', eventContent(row)]);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Foundation I: the 12-character row digest fingerprints the full eventId AND
// every rule-read field including `replaces` (excluding recordedAt and postingMatch).
export function eventDigest(row) {
  return digestOf(['historyEventRow', row.eventId, eventContent(row)]).slice(0, 12);
}

export const eventIdPrefix = (eventId) => String(eventId).replaceAll('-', '').slice(0, 12).toLowerCase();
export const rowToken = (row) => `${eventIdPrefix(row.eventId)}${eventDigest(row)}`;
export const oldHistoryDigest = (rawText = '') => sha256(typeof rawText === 'string' ? rawText : '').slice(0, 12);
export const formatHistoryRows = (oldHistoryText, rows) => [oldHistoryDigest(oldHistoryText), ...rows.map(rowToken)].join(' ');

export function parseHistoryRows(cell) {
  if (cell === '' || cell === null || cell === undefined) {
    return { ok: false, blank: true, malformed: false, oldDigest: null, tokens: [] };
  }
  if (typeof cell !== 'string' || cell.length > HISTORY_ROWS_MAX_CHARS || !LIST_RE.test(cell)) {
    return { ok: false, blank: false, malformed: true, oldDigest: null, tokens: [] };
  }
  const [oldDigest, ...tokens] = cell.split(' ');
  return { ok: true, blank: false, malformed: false, oldDigest, tokens };
}

function sameHistoryRows(a, b) {
  const pa = parseHistoryRows(a);
  const pb = parseHistoryRows(b);
  if (!pa.ok || !pb.ok || pa.oldDigest !== pb.oldDigest || pa.tokens.length !== pb.tokens.length) return false;
  const sa = [...pa.tokens].sort();
  const sb = [...pb.tokens].sort();
  return sa.every((tok, i) => tok === sb[i]);
}

function buildEvent(job, fields, now) {
  const base = {
    jobId: job.jobId,
    position: fields.position,
    date: fields.date ?? '',
    outcome: fields.outcome ?? '',
    confidence: fields.confidence ?? '',
    source: fields.source ?? '',
    postingMatch: fields.postingMatch ?? postingMatchFor(job, fields),
    role: fields.role ?? '',
    recordedAt: now,
    replaces: [...new Set(fields.replaces ?? [])].sort(),
    answerTo: fields.answerTo ?? '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

// Safe next position ignores tampered/bad-ID rows; any row with a valid eventId
// keeps and counts its safe-integer position >= 1.
function safeNextPosition(rows) {
  let max = 0;
  for (const r of rows) {
    if (r.eventId === eventIdFor(r) && Number.isSafeInteger(r.position) && r.position >= 1 && r.position > max) {
      max = r.position;
    }
  }
  return max + 1;
}

// Shared next-position rule for evidence and old-cell copy:
// max(highest valid position present, rows present + missing from list, restored gap positions) + 1.
function nextAppendPosition(existingRows, missingCount, gapRows) {
  const baseMaxPos = safeNextPosition(existingRows) - 1;
  return Math.max(baseMaxPos, existingRows.length + missingCount, ...gapRows.map((r) => r.position)) + 1;
}

// ---- Loader -----------------------------------------------------------------

function ancestorsOf(row, rowById, followRow, cache) {
  if (cache.has(row.eventId)) return cache.get(row.eventId);
  const set = new Set();
  if (followRow(row)) {
    for (const id of row.replaces) {
      set.add(id);
      const target = rowById.get(id);
      if (target) for (const anc of ancestorsOf(target, rowById, followRow, cache)) set.add(anc);
    }
  }
  cache.set(row.eventId, set);
  return set;
}

function rootAncestorsOf(row, rowById, followRow) {
  const roots = new Map();
  const visited = new Set();
  const walk = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = rowById.get(id);
    if (!node) return;
    const existingParents = followRow(node) ? node.replaces.filter((p) => rowById.has(p)) : [];
    if (!existingParents.length) {
      roots.set(node.eventId, node);
      return;
    }
    for (const p of existingParents) walk(p);
  };
  if (followRow(row)) for (const id of row.replaces) walk(id);
  return [...roots.values()].sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));
}

function findCompetingGroups(currentRows, rowById, followRow) {
  const cache = new Map();
  const ancs = new Map(currentRows.map((r) => [r.eventId, ancestorsOf(r, rowById, followRow, cache)]));
  const byAncestor = new Map();
  for (const r of currentRows) {
    for (const anc of ancs.get(r.eventId)) {
      if (!byAncestor.has(anc)) byAncestor.set(anc, []);
      byAncestor.get(anc).push(r);
    }
  }
  const adj = new Map(currentRows.map((r) => [r.eventId, new Set()]));
  for (const list of byAncestor.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        adj.get(list[i].eventId).add(list[j].eventId);
        adj.get(list[j].eventId).add(list[i].eventId);
      }
    }
  }
  const byId = new Map(currentRows.map((r) => [r.eventId, r]));
  const seen = new Set();
  const groups = [];
  for (const r of currentRows) {
    if (seen.has(r.eventId)) continue;
    const comp = [];
    const queue = [r.eventId];
    seen.add(r.eventId);
    while (queue.length) {
      const id = queue.shift();
      comp.push(byId.get(id));
      for (const nxt of adj.get(id)) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (comp.length > 1) {
      comp.sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));
      groups.push(comp);
    }
  }
  return groups;
}

function matchListTokens(parsed, jobRows) {
  const remaining = new Map();
  for (const tok of parsed.tokens) remaining.set(tok, (remaining.get(tok) ?? 0) + 1);
  const listedRowSet = new Set();
  const unexpectedRows = [];
  for (const r of jobRows) {
    const tok = rowToken(r);
    const n = remaining.get(tok) ?? 0;
    if (n > 0) {
      remaining.set(tok, n - 1);
      listedRowSet.add(r);
    } else {
      unexpectedRows.push(r);
    }
  }
  const missingTokens = [];
  for (const [tok, n] of remaining.entries()) {
    for (let i = 0; i < n; i += 1) missingTokens.push(tok);
  }
  const missingPrefixes = new Set(missingTokens.map((t) => t.slice(0, 12)));
  const changedRows = unexpectedRows.filter((r) => missingPrefixes.has(eventIdPrefix(r.eventId)));
  const extraRows = unexpectedRows.filter((r) => !missingPrefixes.has(eventIdPrefix(r.eventId)));
  return { listedRowSet, unexpectedRows, missingTokens, changedRows, extraRows };
}

function makeIntegrityHold() {
  return { source: INTEGRITY_HOLD_SOURCE, date: '', outcome: 'uncertain', confidence: 'ambiguous', _integrityHold: true };
}

// Loads ApplicationHistory rows onto jobs for schema version 2.
// Hard stops: one ID with different contents, an unknown job, a loop, and a row
// that replaces one of another job.
export function loadApplicationHistory(jobs, rawRows) {
  const jobsById = new Map(jobs.map((j) => [j.jobId, j]));
  const byId = new Map();
  const contentHash = new Map();
  const rows = [];
  for (const row of rawRows) {
    const hash = digestOf(eventContent(row));
    if (byId.has(row.eventId)) {
      if (contentHash.get(row.eventId) !== hash) {
        throw new TapjobError('DUPLICATE_ID', `The ${APPLICATION_HISTORY_TAB} tab has eventId ${row.eventId} twice with different contents.`);
      }
      continue;
    }
    byId.set(row.eventId, row);
    contentHash.set(row.eventId, hash);
    rows.push(row);
  }

  for (const row of rows) {
    if (!jobsById.has(row.jobId)) {
      throw new TapjobError('REFERENCE', 'An ApplicationHistory row points to a job that is not in the Sheet.');
    }
    for (const targetId of row.replaces) {
      if (targetId === row.eventId) {
        throw new TapjobError('REFERENCE', 'ApplicationHistory replacements loop back on themselves.');
      }
      const target = byId.get(targetId);
      if (target && target.jobId !== row.jobId) {
        throw new TapjobError('REFERENCE', 'An ApplicationHistory row replaces a row of another job.');
      }
    }
  }

  // Cycle detection (3-color DFS)
  const color = new Map();
  const dfs = (id) => {
    const state = color.get(id);
    if (state === 1) throw new TapjobError('REFERENCE', 'ApplicationHistory replacements loop back on themselves.');
    if (state === 2) return;
    color.set(id, 1);
    const node = byId.get(id);
    if (node) for (const next of node.replaces) dfs(next);
    color.set(id, 2);
  };
  for (const row of rows) dfs(row.eventId);

  const byJob = new Map(jobs.map((j) => [j.jobId, []]));
  for (const row of rows) byJob.get(row.jobId).push(row);

  const integrity = new Map();
  for (const job of jobs) {
    const jobRows = byJob.get(job.jobId);
    const jobRowById = new Map(jobRows.map((r) => [r.eventId, r]));
    const oldHistoryText = typeof job._oldHistory === 'string' ? job._oldHistory : '';
    const oldHistoryColumn = Boolean(job._hasOldHistory);
    const parsed = parseHistoryRows(job.historyRows);
    const expectedOldDigest = oldHistoryDigest(oldHistoryText);
    const oldCellChanged = parsed.ok && parsed.oldDigest !== expectedOldDigest;
    const oldCellUnreadable = oldHistoryText !== '' && !parseOldCellEntries(oldHistoryText).ok;
    const { listedRowSet, unexpectedRows, missingTokens, changedRows, extraRows } = matchListTokens(parsed, jobRows);

    // Foundation I: rows that do not fit the list, or whose eventId or replaces do not check out,
    // are unsound and MUST NOT hide, replace, settle, or cover anything.
    const hasValidId = (r) => r.eventId === eventIdFor(r);
    const hasValidReplaces = (r) => r.replaces.every((id) => jobRowById.has(id));
    const isSound = (r) => listedRowSet.has(r) && hasValidId(r) && hasValidReplaces(r);

    const soundRows = jobRows.filter(isSound);
    const replacedIds = new Set(soundRows.flatMap((r) => r.replaces));
    const currentRows = jobRows
      .filter((r) => !replacedIds.has(r.eventId))
      .sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));
    const competingGroups = findCompetingGroups(currentRows, jobRowById, isSound);
    const badIdRows = currentRows.filter((r) => !hasValidId(r));
    const danglingReplacesRows = currentRows.filter((r) => !hasValidReplaces(r));

    const history = currentRows.map((r) => {
      const roots = r.replaces.length && isSound(r) ? rootAncestorsOf(r, jobRowById, isSound) : [];
      return {
        source: r.source,
        date: r.date,
        outcome: r.outcome,
        confidence: r.confidence === NOT_KEPT ? 'ambiguous' : r.confidence,
        ...(roots.length && { was: roots[0].outcome }),
      };
    });

    const whole = parsed.ok
      && !oldCellChanged
      && !oldCellUnreadable
      && missingTokens.length === 0
      && unexpectedRows.length === 0
      && competingGroups.length === 0
      && badIdRows.length === 0
      && danglingReplacesRows.length === 0;
    if (!whole) history.push(makeIntegrityHold());
    job.history = history;

    integrity.set(job.jobId, {
      whole,
      listBlank: parsed.blank,
      listMalformed: parsed.malformed,
      oldCellChanged,
      oldCellUnreadable,
      oldHistoryText,
      oldHistoryColumn,
      missingTokens,
      unexpectedRows,
      changedRows,
      extraRows,
      competingGroups,
      badIdRows,
      danglingReplacesRows,
      listedRowSet,
      soundRows,
      rows: jobRows,
      currentRows,
    });
  }

  return { rows, integrity };
}

// ---- Site warnings & question marks -----------------------------------------

const listDigestOf = (historyRows) => sha256(typeof historyRows === 'string' ? historyRows : '').slice(0, 12);

// Reconstructs open site warnings for a job from the pre-answer blocked set and
// pre-answer evidence (excluding a mark's own denial when reconstructing for retry).
// On version 2, an un-denied `historyWarning` entry in `evidence` is an open warning
// even when parking stopped before writing the `history` blocker.
// A legacy warning (no explicit `historyWarning` entry) carries its `updatedAt` time
// (or the time recorded in the mark once this answer's denial or blocker removal landed).
export function openSiteWarnings(applications, jobId, { blockedIdSet, legacyTimes, excludeMark } = {}) {
  const open = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    const hadBlocker = blockedIdSet ? blockedIdSet.has(app.applicationId) : app.blockers.includes('history');
    const explicitOpen = openExplicitWarnings(app, { excludeMark });
    if (!hadBlocker && explicitOpen.length === 0) continue;
    if (explicitOpen.length > 0) {
      for (const e of explicitOpen) {
        open.push({ applicationId: app.applicationId, at: e.at, kind: 'warning', detail: typeof e.detail === 'string' ? e.detail : '' });
      }
    } else {
      const evidenceBefore = excludeMark
        ? app.evidence.filter((e) => !(e.kind === 'historyDenied' && e.mark === excludeMark))
        : app.evidence;
      const hasAnyExplicit = evidenceBefore.some((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
      if (hasAnyExplicit) {
        open.push({ applicationId: app.applicationId, at: '', kind: 'blocker', detail: '' });
      } else {
        const legacyAt = legacyTimes && Object.hasOwn(legacyTimes, app.applicationId)
          ? legacyTimes[app.applicationId]
          : (typeof app.updatedAt === 'string' ? app.updatedAt : '');
        open.push({ applicationId: app.applicationId, at: legacyAt, kind: 'legacy', detail: '' });
      }
    }
  }
  return open.sort((a, b) => cmpStr(a.applicationId, b.applicationId) || cmpStr(a.at, b.at) || cmpStr(a.kind, b.kind));
}

function priorDenialsOf(applications, jobId, { excludeMark } = {}) {
  const out = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    for (const e of app.evidence) {
      if (e.kind !== 'historyDenied') continue;
      if (excludeMark && e.mark === excludeMark) continue;
      out.push([app.applicationId, e.mark ?? '', e.at ?? '', e.date ?? '', Array.isArray(e.warnings) ? e.warnings : []]);
    }
  }
  return out.sort((a, b) => cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]) || cmpStr(a[2], b[2]));
}

function rowSummaryOf(rows) {
  return rows
    .map((r) => [r.eventId, eventContent(r)])
    .sort(([a], [b]) => cmpStr(a, b));
}

function baseDigestOf(jobId, day, nextPosition, whole, blockedSpecs, listDigest, oldText, rows, warnings, priorDenials = []) {
  return digestOf(['markBase', jobId, day, nextPosition, whole ? 1 : 0, blockedSpecs, listDigest, oldText, rowSummaryOf(rows), warnings, priorDenials]).slice(0, 16);
}

function evidenceBaseDigestOf(jobId, oldText, rows) {
  return digestOf(['evidenceBase', jobId, oldText, rowSummaryOf(rows)]).slice(0, 16);
}

export function buildHistoryMark(store, job, { now }) {
  const version = store?.profile?.schemaVersion === 2 ? 2 : 1;
  const day = String(now).slice(0, 10);
  const info = store?.historyIntegrity?.get(job.jobId);
  const rows = info ? info.rows : [];
  const nextPosition = safeNextPosition(rows);
  const whole = info ? info.whole : true;
  const oldText = info ? info.oldHistoryText : JSON.stringify(job.history ?? []);
  const apps = store?.applications ?? [];
  const blockedApps = apps
    .filter((r) => r.jobId === job.jobId && r.state !== 'failed' && r.blockers.includes('history'))
    .sort((a, b) => cmpStr(a.applicationId, b.applicationId));
  const blockedIds = blockedApps.map((r) => r.applicationId);
  const blockedSpecs = blockedApps.map((app) => {
    const hasExplicit = app.evidence.some((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
    if (hasExplicit) return app.applicationId;
    const at = typeof app.updatedAt === 'string' ? app.updatedAt : '';
    return `${app.applicationId}@${encodeURIComponent(at)}`;
  });
  const listDigest = listDigestOf(job.historyRows ?? '');
  const warnings = openSiteWarnings(apps, job.jobId, { blockedIdSet: new Set(blockedIds) });
  const priorDenials = priorDenialsOf(apps, job.jobId);
  const bd = baseDigestOf(job.jobId, day, nextPosition, whole, blockedSpecs, listDigest, oldText, rows, warnings, priorDenials);
  return `v${version}:${day}:${nextPosition}:${whole ? 1 : 0}:${blockedSpecs.join(',')}:${listDigest}:${bd}`;
}

export function parseHistoryMark(mark) {
  if (typeof mark !== 'string') return null;
  const [core, suffixDate, suffixOutcome, ...extra] = mark.split('|');
  if (extra.length) return null;
  if (suffixDate !== undefined && !isDate(suffixDate)) return null;
  if (suffixOutcome !== undefined && !ANSWERS.includes(suffixOutcome)) return null;
  const m = MARK_RE.exec(core);
  if (!m) return null;
  const [, prefix, day, posStr, wholeBit, blockedCsv, listDigest, baseDigest] = m;
  const nextPosition = Number(posStr);
  if (!isDate(day) || !Number.isSafeInteger(nextPosition) || nextPosition < 1) return null;
  const blockedSpecs = blockedCsv ? blockedCsv.split(',') : [];
  const blockedIds = [];
  const legacyTimes = {};
  for (const spec of blockedSpecs) {
    if (!spec || /\s/.test(spec)) return null;
    const parts = spec.split('@');
    if (parts.length > 2) return null;
    const [id, rawAt] = parts;
    if (!id) return null;
    if (rawAt !== undefined) {
      let decoded;
      try {
        decoded = decodeURIComponent(rawAt);
      } catch {
        return null;
      }
      if (decoded !== '' && !isTime(decoded)) return null;
      legacyTimes[id] = decoded;
    }
    blockedIds.push(id);
  }
  for (let i = 1; i < blockedIds.length; i += 1) {
    if (!(blockedIds[i - 1] < blockedIds[i])) return null;
  }
  return {
    version: prefix === 'v2' ? 2 : 1,
    day,
    nextPosition,
    whole: wholeBit === '1',
    blockedIds,
    blockedSpecs,
    legacyTimes,
    listDigest,
    baseDigest,
    ...(suffixDate !== undefined && { answerDate: suffixDate }),
    ...(suffixOutcome !== undefined && { answerOutcome: suffixOutcome }),
  };
}

// ---- Shared helpers: refusals, cell sizes, old-cell parsing & Foundation II --

function limitRefusal(job) {
  return {
    ok: false,
    code: 'HISTORY_ROWS_LIMIT',
    jobId: job.jobId,
    reason: `Job ${job.jobId} exceeds the ${MAX_CELL_CHARS}-character cell limit. Nothing was saved.`,
  };
}

function planInvalidRefusal(job) {
  return {
    ok: false,
    code: 'PLAN_INVALID',
    jobId: job.jobId,
    reason: `Planned history save for job ${job.jobId} failed integrity verification. Nothing was saved.`,
  };
}

function checkAllWrittenCellSizes(job, { rows = [], jobUpdate = null, warningDenials = [] }) {
  if (jobUpdate && typeof jobUpdate.historyRows === 'string' && jobUpdate.historyRows.length > MAX_CELL_CHARS) {
    return limitRefusal(job);
  }
  for (const r of rows) {
    for (const val of Object.values(r)) {
      const encoded = Array.isArray(val) ? JSON.stringify(val) : typeof val === 'string' ? val : String(val ?? '');
      if (encoded.length > MAX_CELL_CHARS) return limitRefusal(job);
    }
  }
  for (const d of warningDenials) {
    if (JSON.stringify(d.evidence ?? []).length > MAX_CELL_CHARS) return limitRefusal(job);
    if (JSON.stringify(d.blockers ?? []).length > MAX_CELL_CHARS) return limitRefusal(job);
  }
  return null;
}

// ---- Whole-Sheet history index (shared across jobs in a batch) --------------

export function createHistoryIndex(store) {
  const jobs = store?.jobs ?? [];
  const rawRows = store?.applicationHistory ?? [];
  const jobIds = new Set(jobs.map((j) => j.jobId));
  const byId = new Map();
  const replacesByTarget = new Map();
  let valid = true;

  for (const row of rawRows) {
    const contentHash = digestOf(eventContent(row));
    const existing = byId.get(row.eventId);
    if (existing) {
      if (existing.contentHash !== contentHash) {
        valid = false;
        break;
      }
      continue;
    }
    byId.set(row.eventId, { jobId: row.jobId, contentHash, row });
  }

  if (valid) {
    for (const { row } of byId.values()) {
      if (!jobIds.has(row.jobId)) {
        valid = false;
        break;
      }
      for (const targetId of row.replaces) {
        if (targetId === row.eventId) {
          valid = false;
          break;
        }
        const target = byId.get(targetId);
        if (target && target.jobId !== row.jobId) {
          valid = false;
          break;
        }
        let set = replacesByTarget.get(targetId);
        if (!set) replacesByTarget.set(targetId, (set = new Set()));
        set.add(row.jobId);
      }
      if (!valid) break;
    }
  }

  if (valid) {
    const color = new Map();
    const dfs = (id) => {
      const state = color.get(id);
      if (state === 1) return false;
      if (state === 2) return true;
      color.set(id, 1);
      const entry = byId.get(id);
      if (entry) {
        for (const next of entry.row.replaces) {
          if (!dfs(next)) return false;
        }
      }
      color.set(id, 2);
      return true;
    };
    for (const id of byId.keys()) {
      if (!dfs(id)) {
        valid = false;
        break;
      }
    }
  }

  const index = {
    jobsRef: store?.jobs,
    rowsRef: store?.applicationHistory,
    jobsLen: jobs.length,
    rowsLen: rawRows.length,
    valid,
    jobIds,
    byId,
    replacesByTarget,
    otherJobReplaces(jobId, eventId) {
      const set = replacesByTarget.get(eventId);
      if (!set) return false;
      for (const srcJobId of set) {
        if (srcJobId !== jobId) return true;
      }
      return false;
    },
    register(addedRows) {
      for (const row of addedRows) {
        jobIds.add(row.jobId);
        const contentHash = digestOf(eventContent(row));
        if (!byId.has(row.eventId)) byId.set(row.eventId, { jobId: row.jobId, contentHash, row });
        for (const targetId of row.replaces) {
          let set = replacesByTarget.get(targetId);
          if (!set) replacesByTarget.set(targetId, (set = new Set()));
          set.add(row.jobId);
        }
      }
    },
  };
  return index;
}

function indexForStore(store, sheetIndex) {
  if (sheetIndex) return sheetIndex;
  if (!store) return null;
  return createHistoryIndex(store);
}

// Foundation II: every planner applies its planned save to an in-memory copy,
// checks every written cell <= 50,000 chars and every position is a safe integer >= 1,
// runs the real loader on the full Sheet (indexed across other jobs) for the post-save
// state and on partial landings, and refuses (naming only jobId) unless valid.
function verifyPlannedSave(store, job, baseRows, beforeList, save, { expectedWhole, sheetIndex } = {}) {
  const sizeErr = checkAllWrittenCellSizes(job, save);
  if (sizeErr) return sizeErr;

  const plannedRows = save.rows ?? [];
  for (const r of plannedRows) {
    if (!Number.isSafeInteger(r.position) || r.position < 1) {
      return planInvalidRefusal(job);
    }
  }
  const nextList = save.jobUpdate?.historyRows !== undefined ? save.jobUpdate.historyRows : beforeList;
  const index = indexForStore(store, sheetIndex);
  if (index && !index.valid) return planInvalidRefusal(job);

  const jobAllRows = [...baseRows, ...plannedRows];
  const localById = new Map();
  for (const r of jobAllRows) {
    if (r.jobId !== job.jobId) return planInvalidRefusal(job);
    const h = digestOf(eventContent(r));
    if (localById.has(r.eventId) && localById.get(r.eventId) !== h) {
      return planInvalidRefusal(job);
    }
    localById.set(r.eventId, h);
    if (index) {
      const other = index.byId.get(r.eventId);
      if (other && (other.jobId !== job.jobId || other.contentHash !== h)) {
        return planInvalidRefusal(job);
      }
      if (index.otherJobReplaces(job.jobId, r.eventId)) {
        return planInvalidRefusal(job);
      }
      for (const targetId of r.replaces) {
        const target = index.byId.get(targetId);
        if (target && target.jobId !== job.jobId) {
          return planInvalidRefusal(job);
        }
      }
    }
  }

  const makeSimJob = (listValue) => ({
    ...job,
    historyRows: listValue,
    _oldHistory: job._oldHistory ?? '',
    _hasOldHistory: Boolean(job._hasOldHistory),
  });
  const runJobLoader = (listValue, appendedRows) => {
    const loaded = loadApplicationHistory([makeSimJob(listValue)], [...baseRows, ...appendedRows]);
    return loaded.integrity.get(job.jobId);
  };

  let beforeInfo;
  let afterInfo;
  try {
    beforeInfo = runJobLoader(beforeList, []);
    afterInfo = runJobLoader(nextList, plannedRows);
  } catch {
    return planInvalidRefusal(job);
  }
  if (afterInfo.whole !== expectedWhole) {
    return planInvalidRefusal(job);
  }

  // Every partial landing of this save must leave the job held unless it is literally the set before.
  const hasListChange = save.jobUpdate?.historyRows !== undefined && nextList !== beforeList;
  const beforeRowIds = baseRows.map((r) => r.eventId).sort().join(',');
  const isExactBefore = (listVal, rowsSubset) => (
    listVal === beforeList && [...baseRows, ...rowsSubset].map((r) => r.eventId).sort().join(',') === beforeRowIds
  );
  const checkPartial = (listVal, rowsSubset) => {
    if (isExactBefore(listVal, rowsSubset)) return true;
    try {
      const info = runJobLoader(listVal, rowsSubset);
      return info.whole === false;
    } catch {
      return false;
    }
  };

  const partCount = (hasListChange ? 1 : 0) + plannedRows.length;
  if (partCount >= 2 && partCount <= 6) {
    const fullMask = (1 << partCount) - 1;
    for (let mask = 1; mask < fullMask; mask += 1) {
      let bit = 0;
      const useList = hasListChange ? Boolean(mask & (1 << bit++)) : false;
      const subset = [];
      for (const r of plannedRows) {
        if (mask & (1 << bit)) subset.push(r);
        bit += 1;
      }
      if (!checkPartial(useList ? nextList : beforeList, subset)) {
        return planInvalidRefusal(job);
      }
    }
  } else if (partCount > 6) {
    const beforeMissing = new Set(beforeInfo.missingTokens);
    const gapSubset = plannedRows.filter((r) => beforeMissing.has(rowToken(r)));
    const candidates = [
      ...(hasListChange ? [[nextList, []], [beforeList, plannedRows]] : []),
      ...(plannedRows.length > 0 ? [[beforeList, [plannedRows[0]]], [beforeList, [plannedRows.at(-1)]]] : []),
      ...(gapSubset.length > 0 && gapSubset.length < plannedRows.length ? [[beforeList, gapSubset]] : []),
      ...(hasListChange && plannedRows.length > 1 ? [[nextList, plannedRows.slice(1)], [nextList, plannedRows.slice(0, -1)]] : []),
    ];
    for (const [listVal, subset] of candidates) {
      if (!checkPartial(listVal, subset)) return planInvalidRefusal(job);
    }
  }

  return null;
}

function appendTokensToList(job, currentList, newRows, totalRowCount) {
  if (totalRowCount > HISTORY_ROWS_MAX_ENTRIES) {
    return { error: limitRefusal(job) };
  }
  const parsed = parseHistoryRows(currentList);
  // Blank or malformed historyRows stays untouched on non-repair saves ("a blank cell stays blank").
  if (!parsed.ok) return { historyRows: currentList ?? '', changed: false };
  const tokens = [...parsed.tokens];
  const existing = new Set(tokens);
  let changed = false;
  for (const r of newRows) {
    const tok = rowToken(r);
    if (!existing.has(tok)) {
      tokens.push(tok);
      existing.add(tok);
      changed = true;
    }
  }
  const next = [parsed.oldDigest, ...tokens].join(' ');
  if (tokens.length > HISTORY_ROWS_MAX_ENTRIES || next.length > HISTORY_ROWS_MAX_CHARS) return { error: limitRefusal(job) };
  return { historyRows: next, changed };
}

// Accept everything version 1 `parseCell('objects', ...)` reads (JSON array of objects),
// converting non-string field values like numeric dates to strings, while refusing unparseable
// text and any reserved `notKept` confidence value (no version 1 step writes `notKept`).
function parseOldCellEntries(rawText) {
  if (!rawText) return { ok: true, entries: [] };
  try {
    const parsed = JSON.parse(rawText);
    if (!Array.isArray(parsed) || !parsed.every(isObject)) return { ok: false, entries: [] };
    const entries = [];
    for (const item of parsed) {
      const fields = {};
      for (const key of ['source', 'date', 'outcome', 'confidence']) {
        const v = item[key];
        if (v === undefined || v === null) fields[key] = '';
        else if (typeof v === 'string') fields[key] = v;
        else if (typeof v === 'object') fields[key] = JSON.stringify(v);
        else fields[key] = String(v);
      }
      if (fields.confidence === NOT_KEPT) return { ok: false, entries: [] };
      entries.push(fields);
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, entries: [] };
  }
}

const exactEntryKey = (e) => JSON.stringify([e.source ?? '', e.date ?? '', e.outcome ?? '', e.confidence ?? '']);

// Only sound rows (or structurally valid rows matching exact content) satisfy old-cell copy;
// an edited/bad-ID row cannot pretend an old-cell entry was already copied.
function uncopiedOldEntries(oldText, candidateRows) {
  const parsed = parseOldCellEntries(oldText);
  if (!parsed.ok) return { parseable: false, missing: [] };
  const pool = new Map();
  for (const r of candidateRows) {
    if (r.eventId !== eventIdFor(r)) continue;
    const key = exactEntryKey(r);
    pool.set(key, (pool.get(key) ?? 0) + 1);
  }
  const missing = [];
  for (const entry of parsed.entries) {
    const key = exactEntryKey(entry);
    const n = pool.get(key) ?? 0;
    if (n > 0) pool.set(key, n - 1);
    else missing.push(entry);
  }
  return { parseable: true, missing };
}

function refuseBadEntries(job, entries) {
  if (entries.some(isIntegrityHoldEntry)) {
    return { ok: false, code: 'MALFORMED', jobId: job.jobId, reason: `Job ${job.jobId} cannot save an in-memory integrity hold entry.` };
  }
  if (entries.some((e) => e?.confidence === NOT_KEPT)) {
    return { ok: false, code: 'MALFORMED', jobId: job.jobId, reason: `Job ${job.jobId} cannot write reserved confidence value outside migration.` };
  }
  return null;
}

function unreadableOldCellRefusal(job) {
  return {
    ok: false,
    code: 'UNPARSEABLE_OLD_HISTORY',
    jobId: job.jobId,
    unparseableOldCell: true,
    reason: `Job ${job.jobId} has an unparseable old history cell. Repair the old cell before settling.`,
  };
}

// ---- Planning functions -----------------------------------------------------

// New job in v1 or v2. When `store` is supplied (as through planHistoryChange),
// skips IDs named in another job's `replaces` or already in use with other contents,
// and verifies against the whole Sheet.
export function planNewJobHistory(job, entries = [], { now, version = SCHEMA_VERSION, store = null, sheetIndex } = {}) {
  const bad = refuseBadEntries(job, entries);
  if (bad) return bad;
  if (version === 1) {
    const history = [];
    for (const e of entries) {
      const rec = { source: e.source ?? '', date: e.date ?? '', outcome: e.outcome ?? '', confidence: e.confidence ?? '' };
      if (!history.some((h) => h.source === rec.source && h.date === rec.date && h.outcome === rec.outcome)) {
        history.push(rec);
      }
    }
    return { ok: true, version: 1, history, rows: [], jobUpdate: { history } };
  }
  const uniqueEntries = [];
  for (const e of entries) {
    if (!uniqueEntries.some((h) => (h.source ?? '') === (e.source ?? '') && (h.date ?? '') === (e.date ?? '') && (h.outcome ?? '') === (e.outcome ?? ''))) {
      uniqueEntries.push(e);
    }
  }
  if (uniqueEntries.length > HISTORY_ROWS_MAX_ENTRIES) {
    return limitRefusal(job);
  }
  const index = indexForStore(store, sheetIndex);
  const localById = new Map();

  let nextPos = 1;
  const rows = [];
  for (const e of uniqueEntries) {
    let built;
    while (true) {
      if (!Number.isSafeInteger(nextPos)) return planInvalidRefusal(job);
      const pos = nextPos;
      nextPos += 1;
      built = buildEvent(job, {
        position: pos,
        date: e.date ?? '',
        outcome: e.outcome ?? '',
        confidence: e.confidence ?? '',
        source: e.source ?? '',
        role: e.role ?? '',
        replaces: [],
        answerTo: '',
      }, now);
      if (index?.otherJobReplaces(job.jobId, built.eventId)) continue;
      const col = localById.get(built.eventId) ?? index?.byId.get(built.eventId)?.row;
      if (!col || digestOf(eventContent(col)) === digestOf(eventContent(built))) break;
    }
    rows.push(built);
    localById.set(built.eventId, built);
  }
  const historyRows = formatHistoryRows('', rows);
  const save = { rows, historyRows, jobUpdate: { historyRows } };
  const err = verifyPlannedSave(store, { ...job, _oldHistory: '', _hasOldHistory: false }, [], '', save, { expectedWhole: true, sheetIndex: index });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Same-run repeat of a previously planned evidence save (`repeating` = earlier plan, one of its saves, or a returned retry).
function repeatEvidencePlan(store, job, info, repeating, now, sheetIndex) {
  const orig = repeating.originalPlan ?? repeating;
  const existingRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const plannedById = new Map((orig.rows ?? []).map((r) => [r.eventId, r]));
  const presentPlanned = new Map();
  const baseRowsNow = [];
  for (const r of existingRows) {
    if (plannedById.has(r.eventId)) {
      const target = plannedById.get(r.eventId);
      if (digestOf(eventContent(r)) !== digestOf(eventContent(target))) {
        return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason: `Job ${job.jobId} changed since the save was planned.` };
      }
      presentPlanned.set(r.eventId, r);
    } else {
      baseRowsNow.push(r);
    }
  }
  if (evidenceBaseDigestOf(job.jobId, oldText, baseRowsNow) !== orig.baseStateDigest) {
    return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason: `Job ${job.jobId} changed since the save was planned.` };
  }
  const currentList = job.historyRows ?? '';
  if (currentList !== orig.baseHistoryRows && !sameHistoryRows(currentList, orig.historyRows)) {
    return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason: `Job ${job.jobId} changed since the save was planned.` };
  }
  const missingRows = (orig.rows ?? [])
    .filter((r) => !presentPlanned.has(r.eventId))
    .map((r) => ({ ...r, recordedAt: now }));
  const targetList = currentList === orig.baseHistoryRows ? orig.historyRows : currentList;
  const simBaseWhole = loadApplicationHistory(
    [{ ...job, historyRows: orig.baseHistoryRows, _oldHistory: oldText, _hasOldHistory: Boolean(job._hasOldHistory) }],
    baseRowsNow,
  ).integrity.get(job.jobId).whole;
  const expectedWhole = orig.expectedWhole ?? simBaseWhole;
  const originalPlan = {
    rows: orig.rows ?? [],
    historyRows: orig.historyRows,
    baseStateDigest: orig.baseStateDigest,
    baseHistoryRows: orig.baseHistoryRows,
    expectedWhole,
  };
  const save = {
    rows: missingRows,
    historyRows: targetList,
    jobUpdate: targetList !== currentList ? { historyRows: targetList } : null,
    baseStateDigest: orig.baseStateDigest,
    baseHistoryRows: orig.baseHistoryRows,
    expectedWhole,
    originalPlan,
  };
  const err = verifyPlannedSave(store, job, existingRows, currentList, save, { expectedWhole, sheetIndex });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Evidence on an existing job (v1 or v2).
// Pass `repeating: priorPlan` (or one entry of `priorPlan.saves`) only in the SAME run repeating its own partial save.
// Without `repeating`, evidence fills exact missing tokens in `historyRows` and adds new entries;
// if both occur together, returns two ordered saves (`saves: [new+list, gap]`) so a partial save can never free the employer.
export function planHistoryEvidence(store, job, entries, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION, repeating, sheetIndex } = {}) {
  const bad = refuseBadEntries(job, entries);
  if (bad) return bad;
  if (version === 1) {
    let history = [...(job.history ?? [])];
    for (const record of entries) {
      const seen = history.some((h) => h.source === record.source && h.date === record.date && (h.outcome === record.outcome || h.was === record.outcome));
      if (!seen) history = [...history, { source: record.source, date: record.date, outcome: record.outcome, confidence: record.confidence }];
    }
    return { ok: true, version: 1, history, rows: [], jobUpdate: { history } };
  }

  const index = indexForStore(store, sheetIndex);
  const info = store.historyIntegrity?.get(job.jobId);
  if (repeating) return repeatEvidencePlan(store, job, info, repeating, now, index);

  const existingRows = info ? info.rows : [];
  const isWhole = Boolean(info?.whole);
  const currentRows = info ? info.currentRows : [];
  const soundSet = new Set(info ? info.soundRows : []);
  const listedRowSet = info ? info.listedRowSet : new Set();
  const jobRowById = new Map(existingRows.map((r) => [r.eventId, r]));
  const oldText = info ? info.oldHistoryText : '';
  const currentList = job.historyRows ?? '';

  const localById = new Map(existingRows.map((r) => [r.eventId, r]));
  const existingRowFor = (id) => localById.get(id) ?? index?.byId.get(id)?.row;

  const missingTokenSet = new Set(info ? info.missingTokens : []);
  const missingPrefixSet = new Set([...missingTokenSet].map((t) => t.slice(0, 12)));
  const missingCount = missingTokenSet.size;

  // Known evidence: version 1's rule on current history ((source, date, outcome) and (source, date, was)),
  // plus every ending row of the job that is sound OR replaced by a same-job row with a valid eventId
  // (so an overruled edited ending stays known even while the job is held, while an unreplaced edited
  // ending in a held job still covers nothing).
  const entryKey = (source, date, outcome) => `${source ?? ''}\0${date ?? ''}\0${outcome ?? ''}`;
  const knownKeys = new Set();
  for (const r of currentRows) {
    if (!isWhole && !soundSet.has(r)) continue;
    knownKeys.add(entryKey(r.source, r.date, r.outcome));
    if (r.replaces.length && soundSet.has(r)) {
      const roots = rootAncestorsOf(r, jobRowById, (node) => soundSet.has(node));
      if (roots.length) knownKeys.add(entryKey(r.source, r.date, roots[0].outcome));
    }
  }
  const replacedByValidRow = new Set();
  for (const r of existingRows) {
    if (r.eventId === eventIdFor(r)) {
      for (const id of r.replaces) replacedByValidRow.add(id);
    }
  }
  for (const r of existingRows) {
    if (!ENDED.includes(r.outcome)) continue;
    if (!isWhole && !soundSet.has(r) && !replacedByValidRow.has(r.eventId)) continue;
    knownKeys.add(entryKey(r.source, r.date, r.outcome));
  }
  const jobHasDamage = existingRows.some(
    (r) => r.eventId !== eventIdFor(r) || r.replaces.some((id) => !jobRowById.has(id)),
  );
  const batchKeys = new Set();

  const gapRows = [];
  const pendingNew = [];

  const tryFillGap = (candidateEntry, key) => {
    for (let p = 1; p <= MISSING_ROW_SEARCH_LIMIT; p += 1) {
      const candFields = {
        jobId: job.jobId,
        position: p,
        date: candidateEntry.date ?? '',
        outcome: candidateEntry.outcome ?? '',
        confidence: candidateEntry.confidence ?? '',
        source: candidateEntry.source ?? '',
        postingMatch: postingMatchFor(job, candidateEntry),
        role: candidateEntry.role ?? '',
        recordedAt: now,
        replaces: [],
        answerTo: '',
      };
      const candId = eventIdFor(candFields);
      if (!missingPrefixSet.has(eventIdPrefix(candId))) continue;
      const cand = { ...candFields, eventId: candId };
      const tok = rowToken(cand);
      if (!missingTokenSet.has(tok)) continue;

      // Never reuse an eventId already present with different contents or named in another job's replaces.
      if (index?.otherJobReplaces(job.jobId, candId)) break;
      const collision = existingRowFor(candId);
      if (collision) {
        if (digestOf(eventContent(collision)) === digestOf(eventContent(cand))) {
          batchKeys.add(key);
          return true;
        }
        break;
      }

      gapRows.push(cand);
      localById.set(candId, cand);
      missingTokenSet.delete(tok);
      batchKeys.add(key);
      return true;
    }
    return false;
  };

  for (const e of entries) {
    const key = entryKey(e.source, e.date, e.outcome);
    if (batchKeys.has(key)) continue;

    // In a job with a damaged row (wrong eventId or dangling replaces),
    // a new ending is never saved as certain.
    const entry = jobHasDamage && ENDED.includes(e.outcome) ? { ...e, confidence: 'ambiguous' } : e;

    // 1. Try filling an exact missing token in historyRows (probing 1..MISSING_ROW_SEARCH_LIMIT).
    // In a damaged job for an ending, try the incoming entry first, then its doubtful form.
    if (missingTokenSet.size > 0) {
      if (tryFillGap(e, key)) continue;
      if (entry !== e && (e.confidence ?? '') !== 'ambiguous' && tryFillGap(entry, key)) continue;
    }

    // 2. Known against current history (outcome or was) or any job ending?
    if (knownKeys.has(key)) {
      batchKeys.add(key);
      continue;
    }

    // 3. Unlisted identical valid-ID row from a prior partial save: leave alone in a later session!
    const identicalUnlisted = existingRows.some(
      (r) => !listedRowSet.has(r) && r.eventId === eventIdFor(r) && r.replaces.length === 0 && r.answerTo === ''
        && r.source === (entry.source ?? '') && r.date === (entry.date ?? '') && r.outcome === (entry.outcome ?? '')
        && r.confidence === (entry.confidence ?? '') && r.role === (entry.role ?? ''),
    );
    if (identicalUnlisted) {
      batchKeys.add(key);
      continue;
    }

    pendingNew.push(entry);
    batchKeys.add(key);
  }

  // Allocate positions for new rows using the shared nextAppendPosition rule.
  // If a row past MISSING_ROW_SEARCH_LIMIT lands on the exact position of a missing token,
  // classify it as a gap row so it still splits safely behind any new rows.
  let nextPos = nextAppendPosition(existingRows, missingCount, gapRows);
  const newRows = [];
  for (const e of pendingNew) {
    let built;
    while (true) {
      if (!Number.isSafeInteger(nextPos)) return planInvalidRefusal(job);
      const pos = nextPos;
      nextPos += 1;
      built = buildEvent(job, {
        position: pos,
        date: e.date ?? '',
        outcome: e.outcome ?? '',
        confidence: e.confidence ?? '',
        source: e.source ?? '',
        role: e.role ?? '',
        replaces: [],
        answerTo: '',
      }, now);
      if (index?.otherJobReplaces(job.jobId, built.eventId)) continue;
      const col = existingRowFor(built.eventId);
      if (!col || digestOf(eventContent(col)) === digestOf(eventContent(built))) break;
    }
    const tok = rowToken(built);
    if (missingTokenSet.has(tok)) {
      gapRows.push(built);
      missingTokenSet.delete(tok);
    } else {
      newRows.push(built);
    }
    localById.set(built.eventId, built);
  }

  const baseStateDigest = evidenceBaseDigestOf(job.jobId, oldText, existingRows);

  // Item 3: if filling a gap AND adding new rows, return two ordered saves so the gap holds
  // the job while the new rows + list land, and the gap row lands last.
  if (gapRows.length > 0 && newRows.length > 0) {
    const list1 = appendTokensToList(job, currentList, newRows, existingRows.length + newRows.length + gapRows.length);
    if (list1.error) return list1.error;
    const save1 = {
      rows: newRows,
      historyRows: list1.historyRows,
      jobUpdate: list1.changed ? { historyRows: list1.historyRows } : null,
      baseStateDigest,
      baseHistoryRows: currentList,
      expectedWhole: false,
    };
    const err1 = verifyPlannedSave(store, job, existingRows, currentList, save1, { expectedWhole: false, sheetIndex: index });
    if (err1) return err1;

    const after1Rows = [...existingRows, ...newRows];
    const after1List = save1.historyRows;
    const expectedAfterAll = loadApplicationHistory(
      [{ ...job, historyRows: after1List, _oldHistory: oldText, _hasOldHistory: Boolean(job._hasOldHistory) }],
      [...after1Rows, ...gapRows],
    ).integrity.get(job.jobId).whole;
    const save2 = {
      rows: gapRows,
      historyRows: after1List,
      jobUpdate: null,
      baseStateDigest: evidenceBaseDigestOf(job.jobId, oldText, after1Rows),
      baseHistoryRows: after1List,
      expectedWhole: expectedAfterAll,
    };
    const err2 = verifyPlannedSave(store, job, after1Rows, after1List, save2, { expectedWhole: expectedAfterAll, sheetIndex: index });
    if (err2) return err2;

    return {
      ok: true,
      version: 2,
      saves: [save1, save2],
      ...save1,
    };
  }

  const rowsToAppend = [...newRows, ...gapRows];
  const listResult = appendTokensToList(job, currentList, newRows, existingRows.length + rowsToAppend.length);
  if (listResult.error) return listResult.error;
  const expectedWhole = loadApplicationHistory(
    [{ ...job, historyRows: listResult.historyRows, _oldHistory: oldText, _hasOldHistory: Boolean(job._hasOldHistory) }],
    [...existingRows, ...rowsToAppend],
  ).integrity.get(job.jobId).whole;
  const save = {
    rows: rowsToAppend,
    historyRows: listResult.historyRows,
    jobUpdate: listResult.changed ? { historyRows: listResult.historyRows } : null,
    baseStateDigest,
    baseHistoryRows: currentList,
    expectedWhole,
  };
  const err = verifyPlannedSave(store, job, existingRows, currentList, save, { expectedWhole, sheetIndex: index });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Copy late entries from the frozen old `history` cell into ApplicationHistory rows.
// Keeps the first 12 characters (old digest) unchanged so the job stays held until answered.
export function planOldCellCopy(store, job, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION, sheetIndex } = {}) {
  if (version === 1) return { ok: true, version: 1, rows: [], jobUpdate: null };
  const info = store.historyIntegrity?.get(job.jobId);
  if (!info) return { ok: true, version: 2, saves: [], rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  const { parseable, missing } = uncopiedOldEntries(info.oldHistoryText, info.rows);
  if (!parseable) {
    return unreadableOldCellRefusal(job);
  }
  if (!missing.length) {
    return { ok: true, version: 2, saves: [], rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  }
  const bad = refuseBadEntries(job, missing);
  if (bad) return bad;

  const index = indexForStore(store, sheetIndex);
  const currentList = job.historyRows ?? '';
  const localById = new Map(info.rows.map((r) => [r.eventId, r]));
  const existingRowFor = (id) => localById.get(id) ?? index?.byId.get(id)?.row;

  const missingTokenSet = new Set(info.missingTokens);
  const missingPrefixSet = new Set([...missingTokenSet].map((t) => t.slice(0, 12)));
  const missingCount = missingTokenSet.size;

  const gapRows = [];
  const pendingNew = [];

  for (const e of missing) {
    let matchedGap = false;
    if (missingTokenSet.size > 0) {
      for (let p = 1; p <= MISSING_ROW_SEARCH_LIMIT; p += 1) {
        const candFields = {
          jobId: job.jobId,
          position: p,
          date: e.date,
          outcome: e.outcome,
          confidence: e.confidence,
          source: e.source,
          postingMatch: postingMatchFor(job, e),
          role: '',
          recordedAt: now,
          replaces: [],
          answerTo: '',
        };
        const candId = eventIdFor(candFields);
        if (!missingPrefixSet.has(eventIdPrefix(candId))) continue;
        const cand = { ...candFields, eventId: candId };
        const tok = rowToken(cand);
        if (!missingTokenSet.has(tok)) continue;
        if (index?.otherJobReplaces(job.jobId, candId)) break;
        const collision = existingRowFor(candId);
        if (collision) {
          if (digestOf(eventContent(collision)) === digestOf(eventContent(cand))) matchedGap = true;
          break;
        }
        gapRows.push(cand);
        localById.set(candId, cand);
        missingTokenSet.delete(tok);
        matchedGap = true;
        break;
      }
    }
    if (!matchedGap) pendingNew.push(e);
  }

  let nextPos = nextAppendPosition(info.rows, missingCount, gapRows);
  const newRows = [];
  for (const e of pendingNew) {
    let built;
    while (true) {
      if (!Number.isSafeInteger(nextPos)) return planInvalidRefusal(job);
      const pos = nextPos;
      nextPos += 1;
      built = buildEvent(job, {
        position: pos,
        date: e.date,
        outcome: e.outcome,
        confidence: e.confidence,
        source: e.source,
        role: '',
        replaces: [],
        answerTo: '',
      }, now);
      if (index?.otherJobReplaces(job.jobId, built.eventId)) continue;
      const col = existingRowFor(built.eventId);
      if (!col || digestOf(eventContent(col)) === digestOf(eventContent(built))) break;
    }
    const tok = rowToken(built);
    if (missingTokenSet.has(tok)) {
      gapRows.push(built);
      missingTokenSet.delete(tok);
    } else {
      newRows.push(built);
    }
    localById.set(built.eventId, built);
  }

  const baseStateDigest = evidenceBaseDigestOf(job.jobId, info.oldHistoryText, info.rows);
  if (gapRows.length > 0 && newRows.length > 0) {
    const list1 = appendTokensToList(job, currentList, newRows, info.rows.length + newRows.length + gapRows.length);
    if (list1.error) return list1.error;
    const save1 = {
      rows: newRows,
      historyRows: list1.historyRows,
      jobUpdate: list1.changed ? { historyRows: list1.historyRows } : null,
      baseStateDigest,
      baseHistoryRows: currentList,
      expectedWhole: false,
    };
    const err1 = verifyPlannedSave(store, job, info.rows, currentList, save1, { expectedWhole: false, sheetIndex: index });
    if (err1) return err1;
    const after1Rows = [...info.rows, ...newRows];
    const expectedAfterAll = loadApplicationHistory(
      [{ ...job, historyRows: save1.historyRows, _oldHistory: info.oldHistoryText, _hasOldHistory: Boolean(job._hasOldHistory) }],
      [...after1Rows, ...gapRows],
    ).integrity.get(job.jobId).whole;
    const save2 = {
      rows: gapRows,
      historyRows: save1.historyRows,
      jobUpdate: null,
      baseStateDigest: evidenceBaseDigestOf(job.jobId, info.oldHistoryText, after1Rows),
      baseHistoryRows: save1.historyRows,
      expectedWhole: expectedAfterAll,
    };
    const err2 = verifyPlannedSave(store, job, after1Rows, save1.historyRows, save2, { expectedWhole: expectedAfterAll, sheetIndex: index });
    if (err2) return err2;
    return { ok: true, version: 2, saves: [save1, save2], ...save1 };
  }

  const rowsToAppend = [...newRows, ...gapRows];
  const listResult = appendTokensToList(job, currentList, newRows, info.rows.length + rowsToAppend.length);
  if (listResult.error) return listResult.error;
  const expectedWhole = loadApplicationHistory(
    [{ ...job, historyRows: listResult.historyRows, _oldHistory: info.oldHistoryText, _hasOldHistory: Boolean(job._hasOldHistory) }],
    [...info.rows, ...rowsToAppend],
  ).integrity.get(job.jobId).whole;
  const save = {
    rows: rowsToAppend,
    historyRows: listResult.historyRows,
    jobUpdate: listResult.changed ? { historyRows: listResult.historyRows } : null,
    baseStateDigest,
    baseHistoryRows: currentList,
    expectedWhole,
  };
  const err = verifyPlannedSave(store, job, info.rows, currentList, save, { expectedWhole, sheetIndex: index });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// ---- Answer planning (D1-D4) ------------------------------------------------

// Pick the strongest certain row in a competing group when the person answers "did not apply":
// a certain application beats anything else (undated wins, else latest-dated);
// otherwise, among certain endings (`ENDED` only), the earliest-dated ending wins.
function strongestCertainInGroup(group) {
  const certainApps = group.filter((r) => isCertain(r) && r.outcome === 'applied');
  if (certainApps.length) {
    return certainApps.sort((a, b) => {
      const ta = when(a);
      const tb = when(b);
      if (Number.isNaN(ta) !== Number.isNaN(tb)) return Number.isNaN(ta) ? -1 : 1;
      if (!Number.isNaN(ta) && ta !== tb) return tb - ta;
      return cmpStr(a.eventId, b.eventId);
    })[0];
  }
  const certainEnds = group.filter((r) => isCertain(r) && ENDED.includes(r.outcome));
  if (certainEnds.length) {
    return certainEnds.sort((a, b) => {
      const ta = when(a);
      const tb = when(b);
      if (Number.isNaN(ta) !== Number.isNaN(tb)) return Number.isNaN(ta) ? 1 : -1;
      if (!Number.isNaN(ta) && ta !== tb) return ta - tb;
      return cmpStr(a.eventId, b.eventId);
    })[0];
  }
  return null;
}

function chunkList(list, size) {
  const chunks = [];
  for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
  return chunks;
}

// Pure function (stateBefore, answer) -> target { rows, historyRows, denials }.
// Uses ONLY facts that no save changes (baseRows without this mark's rows, oldText,
// warningsBefore, and the mark) — NEVER job.historyRows.
function computeAnswerTarget(job, { baseRows, oldText, warningsBefore }, { outcome, answerDate, mark, parsedMark, now }) {
  const baseById = new Map(baseRows.map((r) => [r.eventId, r]));
  const hasValidId = (r) => r.eventId === eventIdFor(r);
  const structurallySound = (r) => hasValidId(r) && r.replaces.every((id) => baseById.has(id));
  const replacedIds = new Set(baseRows.filter(structurallySound).flatMap((r) => r.replaces));
  const currentRows = baseRows.filter((r) => !replacedIds.has(r.eventId));
  const ended = ENDED.includes(outcome);
  const repair = !parsedMark.whole;
  const rowAnswerTo = `${mark}|${answerDate}|${outcome}`;
  let allocPos = parsedMark.nextPosition;
  const safePosOf = (r) => (hasValidId(r) && Number.isSafeInteger(r.position) && r.position >= 1 ? r.position : allocPos++);

  const rows = [];
  if (!repair) {
    const covered = (r) => (ended ? counts(r) : isUnsettled(r));
    let anyCountsAfter = false;
    for (const r of currentRows) {
      if (covered(r)) {
        const repl = buildEvent(job, {
          position: r.position, date: r.date, outcome, confidence: 'confirmed',
          source: r.source, role: r.role, replaces: [r.eventId], answerTo: rowAnswerTo,
        }, now);
        rows.push(repl);
        if (counts(repl)) anyCountsAfter = true;
      } else if (counts(r)) {
        anyCountsAfter = true;
      }
    }
    if (ended || (outcome === 'applied' && !anyCountsAfter)) {
      rows.push(buildEvent(job, {
        position: allocPos++, date: answerDate, outcome, confidence: 'confirmed',
        source: 'your answer', role: '', replaces: [], answerTo: rowAnswerTo,
      }, now));
    }
  } else {
    const competingGroups = findCompetingGroups(currentRows, baseById, structurallySound);
    const inCompeting = new Set(competingGroups.flat().map((r) => r.eventId));
    const ownReplaces = [];
    const ownTime = Date.parse(answerDate);

    for (const group of competingGroups) {
      const groupIds = group.map((r) => r.eventId).sort();
      const minPos = Math.min(...group.map((r) => (hasValidId(r) && Number.isSafeInteger(r.position) && r.position >= 1 ? r.position : allocPos)));
      const keep = outcome === 'notApplied' ? strongestCertainInGroup(group) : null;
      const chosen = keep ?? { date: group[0].date, outcome, source: group[0].source, role: group[0].role };
      if (groupIds.length <= MAX_REPLACES_PER_ROW) {
        rows.push(buildEvent(job, {
          position: minPos, date: chosen.date, outcome: chosen.outcome, confidence: 'confirmed',
          source: chosen.source, role: chosen.role, replaces: groupIds, answerTo: rowAnswerTo,
        }, now));
      } else {
        const midIds = [];
        for (const chunk of chunkList(groupIds, MAX_REPLACES_PER_ROW)) {
          const mid = buildEvent(job, {
            position: allocPos++, date: chosen.date, outcome: chosen.outcome, confidence: 'confirmed',
            source: chosen.source, role: chosen.role, replaces: chunk, answerTo: rowAnswerTo,
          }, now);
          rows.push(mid);
          midIds.push(mid.eventId);
        }
        rows.push(buildEvent(job, {
          position: minPos, date: chosen.date, outcome: chosen.outcome, confidence: 'confirmed',
          source: chosen.source, role: chosen.role, replaces: midIds.sort(), answerTo: rowAnswerTo,
        }, now));
      }
    }

    for (const r of currentRows) {
      if (inCompeting.has(r.eventId)) continue;
      const bad = !structurallySound(r);
      if (ended) {
        if (counts(r) || bad) {
          rows.push(buildEvent(job, {
            position: safePosOf(r), date: r.date, outcome: counts(r) ? outcome : 'notApplied',
            confidence: 'confirmed', source: r.source, role: r.role, replaces: [r.eventId], answerTo: rowAnswerTo,
          }, now));
        }
      } else if (outcome === 'applied') {
        if (ENDED.includes(r.outcome) && !(when(r) < ownTime)) {
          ownReplaces.push(r.eventId);
        } else if (isUnsettled(r) || bad) {
          rows.push(buildEvent(job, {
            position: safePosOf(r), date: r.date,
            outcome: isUnsettled(r) || r.outcome === 'applied' ? 'applied' : 'notApplied',
            confidence: 'confirmed', source: r.source, role: r.role, replaces: [r.eventId], answerTo: rowAnswerTo,
          }, now));
        }
      } else if (isUnsettled(r) || bad) {
        rows.push(buildEvent(job, {
          position: safePosOf(r), date: r.date,
          outcome: !isUnsettled(r) && r.outcome === 'applied' ? 'applied' : 'notApplied',
          confidence: 'confirmed', source: r.source, role: r.role, replaces: [r.eventId], answerTo: rowAnswerTo,
        }, now));
      }
    }

    const ownChunks = ownReplaces.length ? chunkList(ownReplaces.sort(), MAX_REPLACES_PER_ROW) : [[]];
    for (const chunk of ownChunks) {
      rows.push(buildEvent(job, {
        position: allocPos++, date: answerDate, outcome, confidence: 'confirmed',
        source: 'your answer', role: '', replaces: chunk, answerTo: rowAnswerTo,
      }, now));
    }
  }

  const historyRows = repair || rows.length > 0 ? formatHistoryRows(oldText, [...baseRows, ...rows]) : null;
  const denials = new Map();
  if (outcome === 'notApplied') {
    for (const [applicationId, list] of Map.groupBy(warningsBefore, (w) => w.applicationId)) {
      const warnings = list.filter((w) => w.kind === 'warning' || (w.kind === 'legacy' && w.at)).map((w) => w.at);
      denials.set(applicationId, {
        at: now,
        kind: 'historyDenied',
        detail: 'Person said they did not apply',
        mark,
        date: answerDate,
        warnings,
      });
    }
  }
  return { rows, historyRows, denials };
}

const isRowForMark = (r, mark) => r.answerTo === mark || r.answerTo.startsWith(`${mark}|`);

// Person's answer (v1 or v2, normal or repair).
export function planHistoryAnswer(store, job, { outcome, date = '', mark, confidence }, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION, sheetIndex } = {}) {
  if (confidence === NOT_KEPT) {
    return { ok: false, code: 'MALFORMED', jobId: job.jobId, reason: `Job ${job.jobId} cannot write reserved confidence value outside migration.` };
  }
  if (!ANSWERS.includes(outcome)) {
    return { ok: false, code: 'MALFORMED', jobId: job.jobId, reason: `Unknown history answer for job ${job.jobId}.` };
  }
  if (version === 1) {
    const history = settleHistory(job.history ?? [], { outcome, date }, now);
    return { ok: true, version: 1, history, rows: [], jobUpdate: { history }, warningDenials: [] };
  }

  const parsedMark = parseHistoryMark(mark);
  if (!parsedMark || parsedMark.version !== 2 || parsedMark.answerDate !== undefined) {
    return { ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `The history question mark for job ${job.jobId} is missing or malformed. Ask the person again.` };
  }

  const info = store.historyIntegrity?.get(job.jobId);
  const allRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const repair = !parsedMark.whole;
  const answerRowsNow = allRows.filter((r) => isRowForMark(r, mark));
  const baseRows = sortRows(allRows.filter((r) => !isRowForMark(r, mark)));

  if (repair && oldText !== '') {
    const checkOld = uncopiedOldEntries(oldText, baseRows);
    if (!checkOld.parseable) {
      return unreadableOldCellRefusal(job);
    }
    if (checkOld.missing.length > 0) {
      return { ok: false, code: 'UNCOPIED_OLD_HISTORY', jobId: job.jobId, reason: `Job ${job.jobId} has uncopied entries in the old history cell. Copy them first and ask the person again.` };
    }
  }

  const apps = (store.applications ?? []).filter((r) => r.jobId === job.jobId && r.state !== 'failed');
  const blockedIdSet = new Set(parsedMark.blockedIds);
  const stale = () => ({ ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `Job ${job.jobId} changed since the question was shown. Ask the person again.` });

  // For legacy warnings (no explicit `historyWarning` entry), while neither this answer's denial
  // nor its blocker removal has landed, `updatedAt` must still match the time carried in the mark.
  for (const app of apps) {
    if (!Object.hasOwn(parsedMark.legacyTimes, app.applicationId)) continue;
    const ownDenialsNow = app.evidence.filter((e) => e.kind === 'historyDenied' && e.mark === mark);
    const hasBlockerNow = app.blockers.includes('history');
    if (ownDenialsNow.length === 0 && hasBlockerNow) {
      const currentAt = typeof app.updatedAt === 'string' ? app.updatedAt : '';
      if (currentAt !== parsedMark.legacyTimes[app.applicationId]) return stale();
    }
  }

  const warningsBefore = openSiteWarnings(apps, job.jobId, {
    blockedIdSet,
    legacyTimes: parsedMark.legacyTimes,
    excludeMark: mark,
  });
  const priorDenialsBefore = priorDenialsOf(apps, job.jobId, { excludeMark: mark });

  if (
    safeNextPosition(baseRows) !== parsedMark.nextPosition
    || baseDigestOf(job.jobId, parsedMark.day, parsedMark.nextPosition, parsedMark.whole, parsedMark.blockedSpecs, parsedMark.listDigest, oldText, baseRows, warningsBefore, priorDenialsBefore) !== parsedMark.baseDigest
  ) {
    return stale();
  }

  const answerDate = isDate(date) ? date : parsedMark.day;
  const target = computeAnswerTarget(job, { baseRows, oldText, warningsBefore }, { outcome, answerDate, mark, parsedMark, now });

  // Every row with this mark must be one of the target's rows.
  const targetById = new Map(target.rows.map((r) => [r.eventId, r]));
  for (const existing of answerRowsNow) {
    const match = targetById.get(existing.eventId);
    if (!match || digestOf(eventContent(existing)) !== digestOf(eventContent(match))) {
      return { ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `Another answer was saved for job ${job.jobId}. Ask the person about what is there now.` };
    }
  }

  // The list cell must match either its digest from before or exactly the target list.
  const currentList = job.historyRows ?? '';
  const listIsBefore = listDigestOf(currentList) === parsedMark.listDigest;
  const listIsTarget = target.historyRows !== null && currentList === target.historyRows;
  if (!listIsBefore && !listIsTarget) return stale();

  // Every application's evidence and history blocker must be at its before or target state.
  const warningDenials = [];
  for (const app of apps) {
    const hadBlocker = blockedIdSet.has(app.applicationId);
    const hasBlockerNow = app.blockers.includes('history');
    const ownDenialsNow = app.evidence.filter((e) => e.kind === 'historyDenied' && e.mark === mark);
    const targetEntry = target.denials.get(app.applicationId);
    if (!targetEntry) {
      if (ownDenialsNow.length > 0 || hasBlockerNow !== hadBlocker) return stale();
      continue;
    }
    if (ownDenialsNow.length > 1) return stale();
    const hasDenialNow = ownDenialsNow.length === 1;
    if (hasDenialNow) {
      const d = ownDenialsNow[0];
      if (d.mark !== mark || d.date !== answerDate || d.detail !== targetEntry.detail || !sameStrings(d.warnings, targetEntry.warnings)) {
        return stale();
      }
      const hasExplicit = app.evidence.some((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
      if (!hasExplicit && hasBlockerNow && typeof app.updatedAt === 'string' && typeof d.at === 'string' && app.updatedAt > d.at) {
        return stale();
      }
    }
    if (!hasDenialNow || hasBlockerNow) {
      warningDenials.push({
        applicationId: app.applicationId,
        ...(hasDenialNow ? {} : { entry: targetEntry }),
        evidence: hasDenialNow ? app.evidence : [...app.evidence, targetEntry],
        blockers: hasBlockerNow ? app.blockers.filter((b) => b !== 'history') : app.blockers,
        writeEvidence: !hasDenialNow,
        writeBlocker: hasBlockerNow,
      });
    }
  }

  const presentIds = new Set(answerRowsNow.map((r) => r.eventId));
  const missingRows = target.rows.filter((r) => !presentIds.has(r.eventId));
  const needList = target.historyRows !== null && !listIsTarget;
  const save = {
    rows: missingRows,
    historyRows: target.historyRows ?? currentList,
    jobUpdate: needList ? { historyRows: target.historyRows } : null,
    warningDenials,
    baseStateDigest: evidenceBaseDigestOf(job.jobId, oldText, allRows),
    baseHistoryRows: currentList,
    expectedWhole: true,
  };
  const err = verifyPlannedSave(store, job, allRows, currentList, save, { expectedWhole: true, sheetIndex });
  if (err) return err;

  return { ok: true, version: 2, saves: [save], ...save };
}

// Unified entry point turning evidence, an answer, a new job or an old cell into rows or a cell.
export function planHistoryChange(store, job, request, options = {}) {
  const version = options.version ?? store?.profile?.schemaVersion ?? SCHEMA_VERSION;
  const opts = { ...options, version };
  switch (request?.kind) {
    case 'init': return planNewJobHistory(job, request.entries ?? [], { ...opts, store });
    case 'evidence': return planHistoryEvidence(store, job, request.entries ?? [], opts);
    case 'oldCell': return planOldCellCopy(store, job, opts);
    case 'answer': return planHistoryAnswer(store, job, request, opts);
    default: throw new TapjobError('MALFORMED', 'Unknown history change kind.');
  }
}

// Check one whole multi-stage evidence / old-cell ledger entry against the current read.
// Returns `{ ok: true, done: true }` when every stage has landed, `{ ok: true, done: false,
// hasLaterStage, conflicted?, save }` for the next incomplete stage, or `{ ok: false, code, reason }`
// if anything outside this plan changed in the Sheet and no ApplicationHistory rows are still missing.
// Rule: every ApplicationHistory row that has not landed is handed out first, even when that job's
// list, old cell or another row was changed by hand (rows are only ever added, overwriting nothing).
export function reconcileEvidenceLedger(store, job, entry, { now, sheetIndex } = {}) {
  const info = store.historyIntegrity?.get(job.jobId);
  const existingRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const currentList = job.historyRows ?? '';
  const stages = entry.stages ?? [];
  const allPlannedById = new Map();
  for (const stage of stages) {
    for (const r of stage.rows ?? []) allPlannedById.set(r.eventId, r);
  }
  const existingById = new Map(existingRows.map((r) => [r.eventId, r]));
  const presentPlanned = new Map();
  const baseRowsNow = [];
  let rowContentConflict = false;
  for (const r of existingRows) {
    if (allPlannedById.has(r.eventId)) {
      const target = allPlannedById.get(r.eventId);
      if (digestOf(eventContent(r)) !== digestOf(eventContent(target))) {
        rowContentConflict = true;
      } else {
        presentPlanned.set(r.eventId, r);
      }
    } else {
      baseRowsNow.push(r);
    }
  }
  const baseConflict = evidenceBaseDigestOf(job.jobId, oldText, baseRowsNow) !== entry.baseStateDigest;
  const validLists = [entry.baseHistoryRows, ...stages.map((s) => s.historyRows).filter((v) => v !== undefined)];
  const listConflict = !validLists.some((v) => currentList === v || sameHistoryRows(currentList, v));

  const missingRowsAcrossStages = () => {
    const out = [];
    const seen = new Set();
    for (const stage of stages) {
      for (const r of stage.rows ?? []) {
        if (existingById.has(r.eventId) || seen.has(r.eventId)) continue;
        seen.add(r.eventId);
        out.push({ ...r, recordedAt: now });
      }
    }
    return out;
  };

  const rescueMissingRowsOrConflict = (reason) => {
    const missingAll = missingRowsAcrossStages();
    if (!missingAll.length) {
      return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason };
    }
    const save = { rows: missingAll, historyRows: currentList, jobUpdate: null };
    const sizeErr = checkAllWrittenCellSizes(job, save);
    if (sizeErr) return sizeErr;
    const index = indexForStore(store, sheetIndex);
    for (const r of missingAll) {
      if (r.jobId !== job.jobId || !Number.isSafeInteger(r.position) || r.position < 1) {
        return planInvalidRefusal(job);
      }
      if (index) {
        const other = index.byId.get(r.eventId);
        if (other && other.jobId !== job.jobId) return planInvalidRefusal(job);
      }
    }
    try {
      loadApplicationHistory([{ ...job, historyRows: currentList, _oldHistory: job._oldHistory ?? '', _hasOldHistory: Boolean(job._hasOldHistory) }], [...existingRows, ...missingAll]);
    } catch {
      return planInvalidRefusal(job);
    }
    return { ok: true, done: false, hasLaterStage: false, conflicted: true, save };
  };

  if (rowContentConflict || baseConflict) {
    return rescueMissingRowsOrConflict(`Job ${job.jobId} history changed since the save was planned.`);
  }
  if (listConflict) {
    return rescueMissingRowsOrConflict(`Job ${job.jobId} historyRows changed since the save was planned.`);
  }

  for (let i = 0; i < stages.length; i += 1) {
    const stage = stages[i];
    const missingRows = (stage.rows ?? [])
      .filter((r) => !presentPlanned.has(r.eventId))
      .map((r) => ({ ...r, recordedAt: now }));
    const needList = stage.historyRows !== undefined
      && currentList !== stage.historyRows
      && !sameHistoryRows(currentList, stage.historyRows);
    if (!missingRows.length && !needList) continue;

    const prevList = i === 0 ? entry.baseHistoryRows : (stages[i - 1].historyRows ?? entry.baseHistoryRows);
    if (needList && currentList !== prevList && !sameHistoryRows(currentList, prevList)) {
      return rescueMissingRowsOrConflict(`Job ${job.jobId} historyRows changed since the save was planned.`);
    }
    const listAfter = needList ? stage.historyRows : currentList;
    const hasLaterStage = stages.slice(i + 1).some((later) => (
      (later.rows ?? []).some((r) => !presentPlanned.has(r.eventId))
      || (later.historyRows !== undefined && listAfter !== later.historyRows && !sameHistoryRows(listAfter, later.historyRows))
    ));
    const expectedWhole = hasLaterStage ? stage.expectedWhole : stages.at(-1).expectedWhole;
    const save = {
      rows: missingRows,
      historyRows: listAfter,
      jobUpdate: needList ? { historyRows: stage.historyRows } : null,
    };
    const err = verifyPlannedSave(store, job, existingRows, currentList, save, { expectedWhole, sheetIndex });
    if (err) return err;
    return { ok: true, done: false, hasLaterStage, save };
  }

  return { ok: true, done: true, hasLaterStage: false, save: null };
}

// Shared helper for every caller of a history planner: returns all ordered saves
// (`saves`, plus `first` and `rest`) so no caller drops a second or later save.
export function plannedSavesOf(planned) {
  if (!planned?.ok) return { saves: [], first: null, rest: [] };
  const saves = Array.isArray(planned.saves)
    ? planned.saves
    : (planned.rows?.length || planned.jobUpdate || planned.warningDenials?.length ? [planned] : []);
  return { saves, first: saves[0] ?? null, rest: saves.slice(1) };
}

// ---- Version 2 history question helpers -------------------------------------

export function lastRealDate(job) {
  const dates = (job?.history ?? [])
    .filter((h) => !isIntegrityHoldEntry(h) && typeof h.date === 'string' && h.date)
    .map((h) => h.date)
    .sort(cmpStr);
  return dates.at(-1) ?? '';
}

export function notWholeJobs(store) {
  if (store?.profile?.schemaVersion !== 2 || !store.historyIntegrity) return [];
  return (store.jobs ?? []).filter((j) => store.historyIntegrity.get(j.jobId)?.whole === false);
}

export function describeIntegrityIssue(info) {
  if (!info || info.whole) return '';
  const parts = [];
  if (info.oldCellUnreadable) parts.push('the old history cell cannot be read');
  else if (info.oldCellChanged) parts.push('the old history cell changed');
  if (info.listBlank) parts.push('the historyRows list is blank');
  else if (info.listMalformed) parts.push('the historyRows list is malformed');
  if (info.missingTokens.length) parts.push(`${info.missingTokens.length} missing ${info.missingTokens.length === 1 ? 'row' : 'rows'}`);
  if (info.changedRows.length) parts.push(`${info.changedRows.length} changed ${info.changedRows.length === 1 ? 'row' : 'rows'}`);
  if (info.badIdRows.length) parts.push(`${info.badIdRows.length} damaged row ${info.badIdRows.length === 1 ? 'ID' : 'IDs'}`);
  if (info.danglingReplacesRows.length) parts.push(`${info.danglingReplacesRows.length} ${info.danglingReplacesRows.length === 1 ? 'row replaces' : 'rows replace'} a missing row`);
  if (info.extraRows.length) parts.push(`${info.extraRows.length} unlisted ${info.extraRows.length === 1 ? 'row' : 'rows'}`);
  if (info.competingGroups.length) parts.push(`${info.competingGroups.length} competing ${info.competingGroups.length === 1 ? 'group' : 'groups'} of rows`);
  return parts.join('; ') || 'history records do not match historyRows';
}

export function describeSiteWarnings(siteWarnings) {
  if (!siteWarnings?.length) return '';
  return siteWarnings
    .map((w) => (w.date ? `site warning on ${w.date}` : 'site warning (undated)'))
    .join('; ');
}

// Structured question item for a version 2 history question (doubtful entry, site warning, or repair).
// Always identifies employer, role, date, mark, and every open site warning it would lift,
// and for a not-whole job says what is missing, changed or competing and shows the remaining entries on record.
export function describeHistoryQuestion(store, job, { now, includeEntries = false }) {
  const info = store?.historyIntegrity?.get(job.jobId);
  const openWarnings = openSiteWarnings(store?.applications ?? [], job.jobId);
  const siteWarnings = openWarnings.map((w) => ({
    applicationId: w.applicationId,
    at: w.at,
    date: typeof w.at === 'string' && w.at.length >= 10 ? w.at.slice(0, 10) : '',
    ...(w.detail && { detail: w.detail }),
  }));
  const date = lastRealDate(job) || siteWarnings.map((w) => w.date).filter(Boolean).sort(cmpStr).at(-1) || '';
  const mark = buildHistoryMark(store, job, { now });
  const entries = (info?.currentRows ?? []).map((r) => ({
    source: r.source,
    date: r.date,
    outcome: r.outcome,
    confidence: r.confidence === NOT_KEPT ? 'ambiguous' : r.confidence,
    ...(r.role && { role: r.role }),
  }));
  const base = {
    jobId: job.jobId,
    employer: job.employer,
    role: job.title,
    date,
    mark,
    ...(siteWarnings.length && { siteWarnings }),
  };
  if (!info || info.whole) return includeEntries ? { ...base, entries } : base;
  const oldCheck = info.oldHistoryText ? uncopiedOldEntries(info.oldHistoryText, info.rows) : { parseable: true, missing: [] };
  return {
    ...base,
    repair: true,
    issue: describeIntegrityIssue(info),
    entries,
    ...(info.oldCellUnreadable && { unparseableOldCell: true }),
    ...(oldCheck.parseable && oldCheck.missing.length > 0 && { uncopiedOldHistory: true, uncopiedEntries: oldCheck.missing }),
  };
}

// A job's site warnings no longer ask a question once the job is whole, has no
// unsettled entry, and a current certain answer row (`answerTo` set) was recorded
// at or after the time of every open warning of that job.
function siteWarningAnswered(store, job) {
  const info = store?.historyIntegrity?.get(job.jobId);
  if (!info || !info.whole || job.history.some(unsettled)) return false;
  const warnings = openSiteWarnings(store.applications ?? [], job.jobId);
  if (!warnings.length) return false;
  const warningTimes = warnings.map((w) => (isTime(w.at) ? Date.parse(w.at) : NaN));
  if (warningTimes.some(Number.isNaN)) return false;
  const latestWarning = Math.max(...warningTimes);
  return (info.currentRows ?? []).some((r) => Boolean(r.answerTo)
    && isCertain(r)
    && isTime(r.recordedAt)
    && Date.parse(r.recordedAt) >= latestWarning);
}

// Version 2 jobs with an open site warning that still needs a question.
export function v2WarnedJobs(store) {
  if (store?.profile?.schemaVersion !== 2) return [];
  return (store.jobs ?? []).filter((j) => (store.applications ?? []).some((app) => app.jobId === j.jobId && hasOpenSiteWarning(app, { version: 2 }))
    && !siteWarningAnswered(store, j));
}

// Version 2 jobs that have something to ask the person about their history:
// damaged or uncopied old-cell jobs first, then open site warnings, then unsettled records.
export function v2HistoryQuestions(store) {
  if (store?.profile?.schemaVersion !== 2) return [];
  const broken = notWholeJobs(store);
  const warned = v2WarnedJobs(store);
  const unsettledJobs = (store.jobs ?? []).filter((j) => j.history.some(unsettled));
  const seen = new Set();
  const out = [];
  for (const j of [...broken, ...warned, ...unsettledJobs]) {
    if (seen.has(j.jobId)) continue;
    seen.add(j.jobId);
    out.push(j);
  }
  return out;
}

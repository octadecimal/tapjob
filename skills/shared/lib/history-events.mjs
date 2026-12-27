// Version 2 application history events, integrity list (`historyRows`),
// question marks, and shared planning for evidence, answers and old-cell copies.
import { APPLICATION_HISTORY_TAB, eventContent, SCHEMA_VERSION, TapjobError } from './schema.mjs';
import { digestOf, sha256 } from './digest.mjs';
import { ANSWERS, HISTORY_OUTCOMES, settleHistory, unsettled } from './history.mjs';
import { isDate, isObject, isTime } from './values.mjs';

export const HISTORY_ROWS_MAX_CHARS = 50000;
export const HISTORY_ROWS_MAX_ENTRIES = 1999;
export const MAX_CELL_CHARS = 50000;
export const NOT_KEPT = 'notKept';
export const INTEGRITY_HOLD_SOURCE = 'history check';

// 1,282 36-char UUIDs in a JSON array take 1 + 39 * 1282 = 49,999 chars <= 50,000.
const MAX_REPLACES_PER_ROW = 1282;
const ENDED = ['rejected', 'withdrawn', 'closed'];
const LIST_RE = /^[0-9a-f]{12}(?: [0-9a-f]{24})*$/;
const MARK_RE = /^(v1|v2):(\d{4}-\d{2}-\d{2}):(\d+):([01]):([0-9a-f]{16}):([0-9a-f]{16})$/;

const counts = (h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous' || h.confidence === NOT_KEPT;
const isUnsettled = (h) => unsettled(h) || h.confidence === NOT_KEPT;
const isCertain = (h) => HISTORY_OUTCOMES.includes(h.outcome) && h.confidence !== 'ambiguous' && h.confidence !== NOT_KEPT;
const when = (h) => (isDate(h.date) || isTime(h.date) ? Date.parse(h.date) : NaN);
const isIntegrityHoldEntry = (entry) => Boolean(entry && (entry._integrityHold === true || entry.source === INTEGRITY_HOLD_SOURCE));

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

export function eventDigest(row) {
  return digestOf(['historyEventContent', eventContent(row)]).slice(0, 12);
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

// ---- Loader -----------------------------------------------------------------

function ancestorsOf(row, rowById, cache) {
  if (cache.has(row.eventId)) return cache.get(row.eventId);
  const set = new Set();
  for (const id of row.replaces) {
    set.add(id);
    const target = rowById.get(id);
    if (target) for (const anc of ancestorsOf(target, rowById, cache)) set.add(anc);
  }
  cache.set(row.eventId, set);
  return set;
}

function rootAncestorsOf(row, rowById) {
  const roots = new Map();
  const visited = new Set();
  const walk = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = rowById.get(id);
    if (!node) return;
    const existingParents = node.replaces.filter((p) => rowById.has(p));
    if (!existingParents.length) {
      roots.set(node.eventId, node);
      return;
    }
    for (const p of existingParents) walk(p);
  };
  for (const id of row.replaces) walk(id);
  return [...roots.values()].sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
}

function findCompetingGroups(currentRows, rowById) {
  const cache = new Map();
  const ancs = new Map(currentRows.map((r) => [r.eventId, ancestorsOf(r, rowById, cache)]));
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
      comp.sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
      groups.push(comp);
    }
  }
  return groups;
}

// Rows cleared by a valid repair row: strict ancestors of a row whose eventId matches
// eventIdFor, whose answerTo carries a repair mark (whole === false), and whose own
// replaces targets all exist in the job's rows.
function clearedByRepairSet(jobRows, jobRowById) {
  const cache = new Map();
  const cleared = new Set();
  for (const r of jobRows) {
    if (r.eventId !== eventIdFor(r)) continue;
    const parsed = parseHistoryMark(r.answerTo);
    if (!parsed || parsed.whole !== false) continue;
    if (!r.replaces.every((id) => jobRowById.has(id))) continue;
    for (const anc of ancestorsOf(r, jobRowById, cache)) cleared.add(anc);
  }
  return cleared;
}

function makeIntegrityHold() {
  const hold = { source: INTEGRITY_HOLD_SOURCE, date: '', outcome: 'uncertain', confidence: 'ambiguous' };
  Object.defineProperty(hold, '_integrityHold', { value: true });
  return hold;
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

  // Validate references and cross-job replacements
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
  const color = new Map(); // 1 = visiting, 2 = done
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
    const replacedIds = new Set(jobRows.flatMap((r) => r.replaces));
    const currentRows = jobRows
      .filter((r) => !replacedIds.has(r.eventId))
      .sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
    const competingGroups = findCompetingGroups(currentRows, jobRowById);
    const cleared = clearedByRepairSet(jobRows, jobRowById);
    const badIdRows = jobRows.filter((r) => r.eventId !== eventIdFor(r) && !cleared.has(r.eventId));
    const danglingReplacesRows = jobRows.filter((r) => r.replaces.some((id) => !jobRowById.has(id)) && !cleared.has(r.eventId));

    const history = currentRows.map((r) => {
      const roots = r.replaces.length ? rootAncestorsOf(r, jobRowById) : [];
      return {
        source: r.source,
        date: r.date,
        outcome: r.outcome,
        confidence: r.confidence === NOT_KEPT ? 'ambiguous' : r.confidence,
        ...(roots.length && { was: roots[0].outcome }),
      };
    });

    const oldHistoryText = typeof job._oldHistory === 'string' ? job._oldHistory : '';
    const oldHistoryColumn = Boolean(job._hasOldHistory);
    const parsed = parseHistoryRows(job.historyRows);
    const expectedOldDigest = oldHistoryDigest(oldHistoryText);
    const oldCellChanged = parsed.ok && parsed.oldDigest !== expectedOldDigest;

    // Multiset comparison between parsed.tokens and jobRows tokens
    const remaining = new Map();
    for (const tok of parsed.tokens) remaining.set(tok, (remaining.get(tok) ?? 0) + 1);
    const unexpectedRows = [];
    for (const r of jobRows) {
      const tok = rowToken(r);
      const n = remaining.get(tok) ?? 0;
      if (n > 0) remaining.set(tok, n - 1);
      else unexpectedRows.push(r);
    }
    const missingTokens = [];
    for (const [tok, n] of remaining.entries()) {
      for (let i = 0; i < n; i += 1) missingTokens.push(tok);
    }
    const missingPrefixes = new Set(missingTokens.map((t) => t.slice(0, 12)));
    const changedRows = unexpectedRows.filter((r) => missingPrefixes.has(eventIdPrefix(r.eventId)));
    const extraRows = unexpectedRows.filter((r) => !missingPrefixes.has(eventIdPrefix(r.eventId)));

    const whole = parsed.ok
      && !oldCellChanged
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
      oldHistoryText,
      oldHistoryColumn,
      missingTokens,
      unexpectedRows,
      changedRows,
      extraRows,
      competingGroups,
      badIdRows,
      danglingReplacesRows,
      rows: jobRows,
      currentRows,
    });
  }

  return { rows, integrity };
}

// ---- Site warnings & question marks -----------------------------------------

export function openSiteWarnings(applications, jobId, { includeDeniedByMark } = {}) {
  const open = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    const explicitWarnings = app.evidence
      .filter((e) => e.kind === 'historyWarning' && typeof e.at === 'string')
      .map((e) => ({ applicationId: app.applicationId, at: e.at }));
    const ownDenials = includeDeniedByMark
      ? app.evidence.filter((e) => e.kind === 'historyDenied' && e.mark === includeDeniedByMark)
      : [];
    const warnings = [...explicitWarnings];

    // Recover warnings that this mark's own denial lifted (essential for legacy warnings
    // that had no `historyWarning` evidence before the denial removed the blocker and moved updatedAt).
    for (const d of ownDenials) {
      if (Array.isArray(d.warnings)) {
        for (const at of d.warnings) {
          if (typeof at === 'string') warnings.push({ applicationId: app.applicationId, at });
        }
      }
    }

    if (!explicitWarnings.length && app.blockers.includes('history')) {
      const latestOwnDenyAt = ownDenials.reduce((max, d) => (typeof d.at === 'string' && d.at > max ? d.at : max), '');
      // Only synthesize a legacy warning from `updatedAt` if this mark did NOT already record
      // the pre-denial warning, or if `updatedAt` moved strictly after the denial (a newer warning).
      if (!ownDenials.length || (typeof app.updatedAt === 'string' && latestOwnDenyAt && app.updatedAt > latestOwnDenyAt)) {
        warnings.push({ applicationId: app.applicationId, at: app.updatedAt });
      }
    }

    if (!app.blockers.includes('history') && !ownDenials.length) continue;

    const lifted = new Set();
    for (const e of app.evidence) {
      if (e.kind !== 'historyDenied') continue;
      if (includeDeniedByMark && e.mark === includeDeniedByMark) continue;
      if (Array.isArray(e.warnings)) {
        for (const at of e.warnings) lifted.add(`${app.applicationId}|${at}`);
      } else if (typeof e.at === 'string') {
        for (const w of warnings) if (w.at <= e.at) lifted.add(`${app.applicationId}|${w.at}`);
      }
    }
    for (const w of warnings) {
      if (!lifted.has(`${w.applicationId}|${w.at}`)) open.push(w);
    }
  }
  const unique = new Map(open.map((w) => [`${w.applicationId}|${w.at}`, w]));
  return [...unique.values()].sort((a, b) => a.applicationId.localeCompare(b.applicationId) || a.at.localeCompare(b.at));
}

function rowSummaryOf(rows) {
  return rows
    .map((r) => [r.eventId, eventContent(r)])
    .sort(([a], [b]) => a.localeCompare(b));
}

function baseDigestOf(oldText, rows, warnings) {
  return digestOf([oldText, rowSummaryOf(rows), warnings]).slice(0, 16);
}

function stateDigestOf(oldText, rows, historyRows, warnings) {
  return digestOf([oldText, rowSummaryOf(rows), historyRows ?? '', warnings]).slice(0, 16);
}

export function buildHistoryMark(store, job, { now }) {
  const version = store?.profile?.schemaVersion === 2 ? 2 : 1;
  const day = String(now).slice(0, 10);
  const info = store?.historyIntegrity?.get(job.jobId);
  const rows = info ? info.rows : [];
  const nextPosition = rows.reduce((max, r) => Math.max(max, r.position), 0) + 1;
  const whole = info ? info.whole : true;
  const oldText = info ? info.oldHistoryText : JSON.stringify(job.history ?? []);
  const warnings = openSiteWarnings(store?.applications ?? [], job.jobId);
  const sd = stateDigestOf(oldText, rows, job.historyRows ?? '', warnings);
  const bd = baseDigestOf(oldText, rows, warnings);
  return `v${version}:${day}:${nextPosition}:${whole ? 1 : 0}:${sd}:${bd}`;
}

export function parseHistoryMark(mark) {
  if (typeof mark !== 'string') return null;
  const [core, suffix, ...extra] = mark.split('|');
  if (extra.length) return null;
  if (suffix !== undefined && !isDate(suffix)) return null;
  const m = MARK_RE.exec(core);
  if (!m) return null;
  const [, prefix, day, posStr, wholeBit, stateDigest, baseDigest] = m;
  const nextPosition = Number(posStr);
  if (!isDate(day) || !Number.isSafeInteger(nextPosition) || nextPosition < 1) return null;
  return {
    version: prefix === 'v2' ? 2 : 1,
    day,
    nextPosition,
    whole: wholeBit === '1',
    stateDigest,
    baseDigest,
    ...(suffix !== undefined && { answerDate: suffix }),
  };
}

// ---- Shared helpers for size limit, list updates & old-cell parsing ---------

function limitRefusal(job, chars, what = 'historyRows') {
  return {
    ok: false,
    code: 'HISTORY_ROWS_LIMIT',
    jobId: job.jobId,
    reason: `Job ${job.jobId} (${job.employer ?? 'unknown'}) exceeds the ${MAX_CELL_CHARS}-character cell limit in ${what} (${chars} characters). Nothing was saved.`,
  };
}

function checkWriteCellSizes(job, rows, historyRows) {
  if (typeof historyRows === 'string' && historyRows.length > MAX_CELL_CHARS) {
    return limitRefusal(job, historyRows.length, 'historyRows');
  }
  for (const r of rows) {
    for (const [key, val] of Object.entries(r)) {
      const encoded = Array.isArray(val) ? JSON.stringify(val) : typeof val === 'string' ? val : String(val ?? '');
      if (encoded.length > MAX_CELL_CHARS) return limitRefusal(job, encoded.length, key);
    }
  }
  return null;
}

function appendTokensToList(job, currentList, newRows, totalRowCount) {
  if (totalRowCount > HISTORY_ROWS_MAX_ENTRIES) {
    return { error: limitRefusal(job, 12 + totalRowCount * 25) };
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
  if (next.length > HISTORY_ROWS_MAX_CHARS) return { error: limitRefusal(job, next.length) };
  return { historyRows: next, changed };
}

function parseOldCellEntries(rawText) {
  if (!rawText) return { ok: true, entries: [] };
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, entries: [] };
  }
  if (!Array.isArray(parsed) || !parsed.every(isObject)) return { ok: false, entries: [] };
  const entries = [];
  for (const item of parsed) {
    const fields = {};
    for (const key of ['source', 'date', 'outcome', 'confidence']) {
      const v = item[key];
      if (v === undefined || v === null) fields[key] = '';
      else if (typeof v === 'string') fields[key] = v;
      else return { ok: false, entries: [] };
    }
    entries.push(fields);
  }
  return { ok: true, entries };
}

const exactEntryKey = (e) => JSON.stringify([e.source ?? '', e.date ?? '', e.outcome ?? '', e.confidence ?? '']);

function uncopiedOldEntries(oldText, existingRows) {
  const parsed = parseOldCellEntries(oldText);
  if (!parsed.ok) return { parseable: false, missing: [] };
  const pool = new Map();
  for (const r of existingRows) {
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

function refuseIntegrityHold(entries) {
  if (entries.some(isIntegrityHoldEntry)) {
    return { ok: false, code: 'MALFORMED', reason: 'The in-memory integrity hold entry cannot be saved.' };
  }
  return null;
}

// ---- Planning functions -----------------------------------------------------

// New job in v1 or v2
export function planNewJobHistory(job, entries = [], { now, version = SCHEMA_VERSION } = {}) {
  const bad = refuseIntegrityHold(entries);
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
    return limitRefusal(job, 12 + uniqueEntries.length * 25);
  }
  const rows = uniqueEntries.map((e, i) => buildEvent(job, {
    position: i + 1,
    date: e.date ?? '',
    outcome: e.outcome ?? '',
    confidence: e.confidence ?? '',
    source: e.source ?? '',
    role: e.role ?? '',
    replaces: [],
    answerTo: '',
  }, now));
  const historyRows = formatHistoryRows('', rows);
  const sizeErr = checkWriteCellSizes(job, rows, historyRows);
  if (sizeErr) return sizeErr;
  return { ok: true, version: 2, rows, historyRows, jobUpdate: { historyRows } };
}

// Same-run repeat of a previously planned evidence save (`repeating` = earlier plan result).
function repeatEvidencePlan(job, info, repeating, now) {
  const existingRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const plannedById = new Map((repeating.rows ?? []).map((r) => [r.eventId, r]));
  const presentPlanned = new Map();
  const baseRowsNow = [];
  for (const r of existingRows) {
    if (plannedById.has(r.eventId)) {
      const target = plannedById.get(r.eventId);
      if (digestOf(eventContent(r)) !== digestOf(eventContent(target))) {
        return { ok: false, code: 'STALE_REPEAT', reason: 'A row from the repeated save changed in the Sheet.' };
      }
      presentPlanned.set(r.eventId, r);
    } else {
      baseRowsNow.push(r);
    }
  }
  if (baseDigestOf(oldText, baseRowsNow, []) !== repeating.baseStateDigest) {
    return { ok: false, code: 'STALE_REPEAT', reason: 'The job changed since the save was planned.' };
  }
  const currentList = job.historyRows ?? '';
  if (currentList !== repeating.baseHistoryRows && !sameHistoryRows(currentList, repeating.historyRows)) {
    return { ok: false, code: 'STALE_REPEAT', reason: 'The job’s historyRows changed since the save was planned.' };
  }
  const missingRows = (repeating.rows ?? [])
    .filter((r) => !presentPlanned.has(r.eventId))
    .map((r) => ({ ...r, recordedAt: now }));
  const targetList = currentList === repeating.baseHistoryRows ? repeating.historyRows : currentList;
  const sizeErr = checkWriteCellSizes(job, missingRows, targetList);
  if (sizeErr) return sizeErr;
  return {
    ok: true,
    version: 2,
    rows: missingRows,
    historyRows: targetList,
    jobUpdate: targetList !== currentList ? { historyRows: targetList } : null,
    baseStateDigest: repeating.baseStateDigest,
    baseHistoryRows: repeating.baseHistoryRows,
  };
}

// Evidence on an existing job (v1 or v2).
// Pass `repeating: priorPlan` only in the SAME run repeating its own partial save;
// without `repeating` (as in a later session), evidence may only fill a gap that
// `historyRows` already names by its exact ID, and never adds unlisted rows to `historyRows`.
export function planHistoryEvidence(store, job, entries, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION, repeating } = {}) {
  const bad = refuseIntegrityHold(entries);
  if (bad) return bad;
  if (version === 1) {
    let history = [...(job.history ?? [])];
    for (const record of entries) {
      const seen = history.some((h) => h.source === record.source && h.date === record.date && (h.outcome === record.outcome || h.was === record.outcome));
      if (!seen) history = [...history, { source: record.source, date: record.date, outcome: record.outcome, confidence: record.confidence }];
    }
    return { ok: true, version: 1, history, rows: [], jobUpdate: { history } };
  }

  const info = store.historyIntegrity?.get(job.jobId);
  if (repeating) return repeatEvidencePlan(job, info, repeating, now);

  const existingRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const parsedList = parseHistoryRows(job.historyRows);
  const listedTokenSet = new Set(parsedList.ok ? parsedList.tokens : []);
  const currentHistory = (job.history ?? []).filter((h) => !h._integrityHold);
  const missingTokenSet = new Set(info ? info.missingTokens : []);
  const maxPos = existingRows.reduce((m, r) => Math.max(m, r.position), 0);
  const listedCount = parsedList.ok ? parsedList.tokens.length : 0;
  const missingCount = info ? info.missingTokens.length : 0;

  // New evidence must take a position strictly beyond every position listed rows can hold,
  // leaving missing positions free so found-again evidence can restore their original IDs.
  let nextPos = Math.max(maxPos + missingCount, listedCount) + 1;

  const findExistingMatch = (e) => existingRows.find(
    (r) => r.source === (e.source ?? '') && r.date === (e.date ?? '') && r.outcome === (e.outcome ?? '')
      && r.confidence === (e.confidence ?? '') && r.role === (e.role ?? '') && r.replaces.length === 0 && r.answerTo === '',
  );
  const batchSeen = currentHistory.map((h) => ({ source: h.source, date: h.date, outcome: h.outcome, was: h.was }));
  const alreadyCovered = (e) => batchSeen.some(
    (h) => h.source === (e.source ?? '') && h.date === (e.date ?? '') && (h.outcome === (e.outcome ?? '') || h.was === (e.outcome ?? '')),
  );

  const rowsToAppend = [];
  const newRowsForList = [];

  for (const e of entries) {
    const existing = findExistingMatch(e);
    if (existing) {
      // Listed row: already recorded. Unlisted row in a later session: leave alone so job stays held!
      if (!listedTokenSet.has(rowToken(existing))) continue;
      continue;
    }

    // Check if found-again evidence fills an exact missing token in historyRows at ANY earlier position.
    let matchedGapRow = null;
    if (missingTokenSet.size > 0) {
      const searchMax = Math.max(maxPos, listedCount) + missingCount + 1;
      for (let p = 1; p <= searchMax; p += 1) {
        const candidate = buildEvent(job, {
          position: p,
          date: e.date ?? '',
          outcome: e.outcome ?? '',
          confidence: e.confidence ?? '',
          source: e.source ?? '',
          role: e.role ?? '',
          replaces: [],
          answerTo: '',
        }, now);
        const tok = rowToken(candidate);
        if (missingTokenSet.has(tok)) {
          matchedGapRow = candidate;
          missingTokenSet.delete(tok);
          if (p >= nextPos) nextPos = p + 1;
          break;
        }
      }
    }
    if (matchedGapRow) {
      rowsToAppend.push(matchedGapRow);
      batchSeen.push({ source: matchedGapRow.source, date: matchedGapRow.date, outcome: matchedGapRow.outcome });
      continue;
    }

    if (alreadyCovered(e)) continue;

    const pos = nextPos;
    nextPos += 1;
    const built = buildEvent(job, {
      position: pos,
      date: e.date ?? '',
      outcome: e.outcome ?? '',
      confidence: e.confidence ?? '',
      source: e.source ?? '',
      role: e.role ?? '',
      replaces: [],
      answerTo: '',
    }, now);
    rowsToAppend.push(built);
    newRowsForList.push(built);
    batchSeen.push({ source: built.source, date: built.date, outcome: built.outcome });
  }

  const listResult = appendTokensToList(job, job.historyRows, newRowsForList, existingRows.length + rowsToAppend.length);
  if (listResult.error) return listResult.error;
  const sizeErr = checkWriteCellSizes(job, rowsToAppend, listResult.historyRows);
  if (sizeErr) return sizeErr;
  return {
    ok: true,
    version: 2,
    rows: rowsToAppend,
    historyRows: listResult.historyRows,
    jobUpdate: listResult.changed ? { historyRows: listResult.historyRows } : null,
    baseStateDigest: baseDigestOf(oldText, existingRows, []),
    baseHistoryRows: job.historyRows ?? '',
  };
}

// Copy late entries from the frozen old `history` cell into ApplicationHistory rows.
// Keeps the first 12 characters (old digest) unchanged so the job stays held until answered.
export function planOldCellCopy(store, job, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION } = {}) {
  if (version === 1) return { ok: true, version: 1, rows: [], jobUpdate: null };
  const info = store.historyIntegrity?.get(job.jobId);
  if (!info) return { ok: true, version: 2, rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  const { parseable, missing } = uncopiedOldEntries(info.oldHistoryText, info.rows);
  if (!parseable) {
    return { ok: true, version: 2, rows: [], unparseableOldCell: true, historyRows: job.historyRows ?? '', jobUpdate: null };
  }
  if (!missing.length) {
    return { ok: true, version: 2, rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  }

  const parsedList = parseHistoryRows(job.historyRows);
  const missingTokenSet = new Set(info.missingTokens);
  const maxPos = info.rows.reduce((m, r) => Math.max(m, r.position), 0);
  const listedCount = parsedList.ok ? parsedList.tokens.length : 0;
  let nextPos = Math.max(maxPos + info.missingTokens.length, listedCount) + 1;
  const rowsToAppend = [];

  for (const e of missing) {
    let matchedGapRow = null;
    if (missingTokenSet.size > 0) {
      const searchMax = Math.max(maxPos, listedCount) + info.missingTokens.length + missing.length;
      for (let p = 1; p <= searchMax; p += 1) {
        const candidate = buildEvent(job, {
          position: p,
          date: e.date,
          outcome: e.outcome,
          confidence: e.confidence,
          source: e.source,
          role: '',
          replaces: [],
          answerTo: '',
        }, now);
        const tok = rowToken(candidate);
        if (missingTokenSet.has(tok)) {
          matchedGapRow = candidate;
          missingTokenSet.delete(tok);
          if (p >= nextPos) nextPos = p + 1;
          break;
        }
      }
    }
    if (matchedGapRow) {
      rowsToAppend.push(matchedGapRow);
      continue;
    }
    const pos = nextPos;
    nextPos += 1;
    rowsToAppend.push(buildEvent(job, {
      position: pos,
      date: e.date,
      outcome: e.outcome,
      confidence: e.confidence,
      source: e.source,
      role: '',
      replaces: [],
      answerTo: '',
    }, now));
  }

  const listResult = appendTokensToList(job, job.historyRows, rowsToAppend, info.rows.length + rowsToAppend.length);
  if (listResult.error) return listResult.error;
  const sizeErr = checkWriteCellSizes(job, rowsToAppend, listResult.historyRows);
  if (sizeErr) return sizeErr;
  return {
    ok: true,
    version: 2,
    rows: rowsToAppend,
    historyRows: listResult.historyRows,
    jobUpdate: listResult.changed ? { historyRows: listResult.historyRows } : null,
  };
}

// Pick the strongest certain row in a competing group when the person answers "did not apply":
// a certain application beats anything else (undated wins, else latest-dated);
// otherwise, among untainted certain endings, the earliest-dated ending wins so it releases as little as possible.
// Never launder a tainted (bad eventId / dangling replaces) ending into a confirmed ending.
function strongestCertainInGroup(group, isTainted = () => false) {
  const certainApps = group.filter((r) => isCertain(r) && r.outcome === 'applied');
  if (certainApps.length) {
    return certainApps.sort((a, b) => {
      const ta = when(a);
      const tb = when(b);
      if (Number.isNaN(ta) !== Number.isNaN(tb)) return Number.isNaN(ta) ? -1 : 1;
      if (!Number.isNaN(ta) && ta !== tb) return tb - ta;
      return a.eventId.localeCompare(b.eventId);
    })[0];
  }
  const certainEnds = group.filter((r) => isCertain(r) && r.outcome !== 'notApplied' && !isTainted(r));
  if (certainEnds.length) {
    return certainEnds.sort((a, b) => {
      const ta = when(a);
      const tb = when(b);
      if (Number.isNaN(ta) !== Number.isNaN(tb)) return Number.isNaN(ta) ? 1 : -1;
      if (!Number.isNaN(ta) && ta !== tb) return ta - tb;
      return a.eventId.localeCompare(b.eventId);
    })[0];
  }
  return null;
}

function chunkList(list, size) {
  const chunks = [];
  for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
  return chunks;
}

// Compute the intended rows of a v2 answer from the base rows (excluding any
// rows belonging to `mark`) and the parsed mark.
function computeAnswerRows(job, baseRows, { outcome, answerDate, mark, nextPosition, repair, now }) {
  const baseById = new Map(baseRows.map((r) => [r.eventId, r]));
  const replacedIds = new Set(baseRows.flatMap((r) => r.replaces));
  const currentRows = baseRows
    .filter((r) => !replacedIds.has(r.eventId))
    .sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
  const ended = ENDED.includes(outcome);
  // Every row of an answer commits to both the question mark and the chosen answerDate.
  const rowAnswerTo = `${mark}|${answerDate}`;
  let allocPos = nextPosition;

  if (!repair) {
    // Normal answer: identical semantics to v1 `settleHistory`
    const covered = (r) => (ended ? counts(r) : isUnsettled(r));
    const intended = [];
    let anyCountsAfter = false;
    for (const r of currentRows) {
      if (covered(r)) {
        const repl = buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome,
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now);
        intended.push(repl);
        if (counts(repl)) anyCountsAfter = true;
      } else if (counts(r)) {
        anyCountsAfter = true;
      }
    }
    if (ended || (outcome === 'applied' && !anyCountsAfter)) {
      intended.push(buildEvent(job, {
        position: allocPos,
        date: answerDate,
        outcome,
        confidence: 'confirmed',
        source: 'your answer',
        role: '',
        replaces: [],
        answerTo: rowAnswerTo,
      }, now));
    }
    return intended;
  }

  // Repair answer:
  // 1. Always gets a row of its own with `answerDate`.
  // 2. Competing rows are replaced by one row naming them all in `replaces` (chunked if > 1,282).
  // 3. "Still open" (`applied`) also replaces every ending not dated before its own row (chunked if > 1,282).
  // 4. "Did not apply" (`notApplied`) leaves a certain application alone (latest-dated in competing groups).
  // 5. Any current row with an un-cleared bad eventId or dangling replaces (or ancestor with one) is replaced so repair clears it.
  const competingGroups = findCompetingGroups(currentRows, baseById);
  const inCompeting = new Set(competingGroups.flat().map((r) => r.eventId));
  const cleared = clearedByRepairSet(baseRows, baseById);
  const taintedIds = new Set(
    baseRows
      .filter((r) => !cleared.has(r.eventId) && (r.eventId !== eventIdFor(r) || r.replaces.some((id) => !baseById.has(id))))
      .map((r) => r.eventId),
  );
  const ancCache = new Map();
  const isTainted = (r) => {
    if (taintedIds.has(r.eventId)) return true;
    for (const anc of ancestorsOf(r, baseById, ancCache)) {
      if (taintedIds.has(anc)) return true;
    }
    return false;
  };

  const intended = [];
  const ownReplaces = [];
  const ownTime = Date.parse(answerDate);

  for (const group of competingGroups) {
    const groupIds = group.map((r) => r.eventId).sort();
    const minPos = Math.min(...group.map((r) => r.position));
    const keep = outcome === 'notApplied' ? strongestCertainInGroup(group, isTainted) : null;
    const chosen = keep ?? { date: group[0].date, outcome, source: group[0].source, role: group[0].role };

    if (groupIds.length <= MAX_REPLACES_PER_ROW) {
      intended.push(buildEvent(job, {
        position: minPos,
        date: chosen.date,
        outcome: chosen.outcome,
        confidence: 'confirmed',
        source: chosen.source,
        role: chosen.role,
        replaces: groupIds,
        answerTo: rowAnswerTo,
      }, now));
    } else {
      // Two-level merge so no `replaces` cell exceeds 50,000 chars and only one final row is current.
      const intermediateIds = [];
      for (const chunk of chunkList(groupIds, MAX_REPLACES_PER_ROW)) {
        const mid = buildEvent(job, {
          position: allocPos,
          date: chosen.date,
          outcome: chosen.outcome,
          confidence: 'confirmed',
          source: chosen.source,
          role: chosen.role,
          replaces: chunk,
          answerTo: rowAnswerTo,
        }, now);
        allocPos += 1;
        intended.push(mid);
        intermediateIds.push(mid.eventId);
      }
      intended.push(buildEvent(job, {
        position: minPos,
        date: chosen.date,
        outcome: chosen.outcome,
        confidence: 'confirmed',
        source: chosen.source,
        role: chosen.role,
        replaces: intermediateIds.sort(),
        answerTo: rowAnswerTo,
      }, now));
    }
  }

  for (const r of currentRows) {
    if (inCompeting.has(r.eventId)) continue;
    if (ended) {
      if (counts(r) || isTainted(r)) {
        intended.push(buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome: counts(r) ? outcome : r.outcome,
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      }
    } else if (outcome === 'applied') {
      if (ENDED.includes(r.outcome) && !(when(r) < ownTime)) {
        ownReplaces.push(r.eventId);
      } else if (isUnsettled(r)) {
        intended.push(buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome: 'applied',
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      } else if (isTainted(r)) {
        intended.push(buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome: r.outcome === 'applied' ? 'applied' : 'notApplied',
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      }
    } else if (outcome === 'notApplied') {
      if (isUnsettled(r)) {
        intended.push(buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome: 'notApplied',
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      } else if (isTainted(r)) {
        intended.push(buildEvent(job, {
          position: r.position,
          date: r.date,
          outcome: r.outcome === 'applied' ? 'applied' : 'notApplied',
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      }
    }
  }

  // Own row(s): divide replaced endings across multiple rows if > MAX_REPLACES_PER_ROW so no cell > 50,000 chars.
  const sortedOwnReplaces = ownReplaces.sort();
  const ownChunks = sortedOwnReplaces.length ? chunkList(sortedOwnReplaces, MAX_REPLACES_PER_ROW) : [[]];
  for (const chunk of ownChunks) {
    intended.push(buildEvent(job, {
      position: allocPos,
      date: answerDate,
      outcome,
      confidence: 'confirmed',
      source: 'your answer',
      role: '',
      replaces: chunk,
      answerTo: rowAnswerTo,
    }, now));
    allocPos += 1;
  }

  return intended;
}

function buildWarningDenials(applications, jobId, mark, now) {
  const open = openSiteWarnings(applications, jobId);
  const byApp = Map.groupBy(open, (w) => w.applicationId);
  const denials = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    const list = byApp.get(app.applicationId) ?? [];
    const ownDeny = app.evidence.find((e) => e.kind === 'historyDenied' && e.mark === mark);
    if (list.length) {
      const entry = {
        at: now,
        kind: 'historyDenied',
        detail: 'Person said they did not apply',
        mark,
        warnings: list.map((w) => w.at),
      };
      denials.push({
        applicationId: app.applicationId,
        entry,
        evidence: [...app.evidence, entry],
        blockers: app.blockers.filter((b) => b !== 'history'),
      });
    } else if (ownDeny && app.blockers.includes('history')) {
      // Partial save retry: denial evidence already landed, only the 'history' blocker remains to be removed.
      denials.push({
        applicationId: app.applicationId,
        entry: ownDeny,
        evidence: app.evidence,
        blockers: app.blockers.filter((b) => b !== 'history'),
      });
    }
  }
  return denials;
}

const isRowForMark = (r, mark) => r.answerTo === mark || r.answerTo.startsWith(`${mark}|`);

// Person's answer (v1 or v2, normal or repair).
export function planHistoryAnswer(store, job, { outcome, date = '', mark }, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION } = {}) {
  if (!ANSWERS.includes(outcome)) {
    return { ok: false, code: 'MALFORMED', reason: `Unknown history answer "${outcome}".` };
  }
  if (version === 1) {
    const history = settleHistory(job.history ?? [], { outcome, date }, now);
    return { ok: true, version: 1, history, rows: [], jobUpdate: { history }, warningDenials: [] };
  }

  const parsedMark = parseHistoryMark(mark);
  if (!parsedMark || parsedMark.version !== 2 || parsedMark.answerDate !== undefined) {
    return { ok: false, code: 'STALE_MARK', reason: 'The history question mark is missing or malformed. Ask the person again.' };
  }

  const info = store.historyIntegrity?.get(job.jobId);
  const allRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const repair = !parsedMark.whole;

  const answerRowsNow = allRows.filter((r) => isRowForMark(r, mark));
  const baseRows = allRows.filter((r) => !isRowForMark(r, mark));

  // Any state where an entry of the old cell has no row must refuse until copied,
  // and an unparseable non-blank old cell must never end up free.
  if (repair && oldText !== '') {
    const checkOld = uncopiedOldEntries(oldText, baseRows);
    if (!checkOld.parseable) {
      return {
        ok: false,
        code: 'UNPARSEABLE_OLD_HISTORY',
        jobId: job.jobId,
        reason: `Job ${job.jobId} has an unparseable old history cell. Repair the old cell before settling so no prior application is lost.`,
      };
    }
    if (checkOld.missing.length > 0) {
      return {
        ok: false,
        code: 'UNCOPIED_OLD_HISTORY',
        jobId: job.jobId,
        reason: `Job ${job.jobId} has ${checkOld.missing.length} uncopied entry(ies) in the old history cell. Copy them first and ask the person again.`,
      };
    }
  }

  const answerDate = isDate(date) ? date : parsedMark.day;

  // Warnings before this answer: only `notApplied` may restore warnings already denied by THIS exact mark.
  const warningsBase = openSiteWarnings(store.applications ?? [], job.jobId, {
    includeDeniedByMark: outcome === 'notApplied' ? mark : undefined,
  });

  // Everything the person was shown except this answer's own parts MUST match the mark!
  if (
    baseDigestOf(oldText, baseRows, warningsBase) !== parsedMark.baseDigest
    || baseRows.reduce((m, r) => Math.max(m, r.position), 0) + 1 !== parsedMark.nextPosition
  ) {
    return { ok: false, code: 'STALE_MARK', reason: 'The job’s history or warnings changed since the question was shown. Ask the person again.' };
  }

  const intendedRows = computeAnswerRows(job, baseRows, {
    outcome,
    answerDate,
    mark,
    nextPosition: parsedMark.nextPosition,
    repair,
    now,
  });

  // Verify every already-present row for this mark matches one of `intendedRows` (exact eventId + content, including answerDate).
  const intendedById = new Map(intendedRows.map((r) => [r.eventId, r]));
  for (const existing of answerRowsNow) {
    const match = intendedById.get(existing.eventId);
    if (!match || digestOf(eventContent(existing)) !== digestOf(eventContent(match))) {
      return { ok: false, code: 'STALE_MARK', reason: 'Another answer or change was saved for this question. Ask the person about what is there now.' };
    }
  }

  const currentList = job.historyRows ?? '';
  const directStateMatches = stateDigestOf(oldText, baseRows, currentList, warningsBase) === parsedMark.stateDigest;

  let targetList;
  let stateValid = false;

  if (repair) {
    targetList = formatHistoryRows(oldText, [...baseRows, ...intendedRows]);
    const sizeErr = checkWriteCellSizes(job, intendedRows, targetList);
    if (sizeErr) return sizeErr;
    if (directStateMatches) {
      stateValid = true;
    } else if (intendedRows.length > 0 && sameHistoryRows(currentList, targetList)) {
      stateValid = true;
      targetList = currentList;
    }
  } else {
    // Normal answer (`parsedMark.whole === true`)
    if (directStateMatches) {
      const listRes = appendTokensToList(job, currentList, intendedRows, baseRows.length + intendedRows.length);
      if (listRes.error) return listRes.error;
      const sizeErr = checkWriteCellSizes(job, intendedRows, listRes.historyRows);
      if (sizeErr) return sizeErr;
      targetList = listRes.historyRows;
      stateValid = true;
    } else if (intendedRows.length > 0) {
      const parsedNow = parseHistoryRows(currentList);
      if (parsedNow.ok) {
        const remaining = [...parsedNow.tokens];
        let allPresent = true;
        for (const r of [...intendedRows].reverse()) {
          const tok = rowToken(r);
          const idx = remaining.lastIndexOf(tok);
          if (idx < 0) {
            allPresent = false;
            break;
          }
          remaining.splice(idx, 1);
        }
        if (allPresent) {
          const reconstructedBefore = [parsedNow.oldDigest, ...remaining].join(' ');
          if (stateDigestOf(oldText, baseRows, reconstructedBefore, warningsBase) === parsedMark.stateDigest) {
            const sizeErr = checkWriteCellSizes(job, intendedRows, currentList);
            if (sizeErr) return sizeErr;
            targetList = currentList;
            stateValid = true;
          }
        }
      }
    }
  }

  if (!stateValid) {
    return { ok: false, code: 'STALE_MARK', reason: 'The job’s history or warnings changed since the question was shown. Ask the person again.' };
  }

  const presentIds = new Set(answerRowsNow.map((r) => r.eventId));
  const missingRows = intendedRows.filter((r) => !presentIds.has(r.eventId));
  const warningDenials = outcome === 'notApplied' ? buildWarningDenials(store.applications ?? [], job.jobId, mark, now) : [];

  return {
    ok: true,
    version: 2,
    rows: missingRows,
    historyRows: targetList,
    jobUpdate: targetList !== currentList ? { historyRows: targetList } : null,
    warningDenials,
  };
}

// Unified entry point turning evidence, an answer, a new job or an old cell into rows or a cell.
export function planHistoryChange(store, job, request, options = {}) {
  const version = options.version ?? store?.profile?.schemaVersion ?? SCHEMA_VERSION;
  const opts = { ...options, version };
  switch (request?.kind) {
    case 'init': return planNewJobHistory(job, request.entries ?? [], opts);
    case 'evidence': return planHistoryEvidence(store, job, request.entries ?? [], opts);
    case 'oldCell': return planOldCellCopy(store, job, opts);
    case 'answer': return planHistoryAnswer(store, job, request, opts);
    default: throw new TapjobError('MALFORMED', `Unknown history change kind "${request?.kind}".`);
  }
}

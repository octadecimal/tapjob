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
const MAX_SAFE_POS = Number.MAX_SAFE_INTEGER - HISTORY_ROWS_MAX_ENTRIES - 16;
const ENDED = ['rejected', 'withdrawn', 'closed'];
const LIST_RE = /^[0-9a-f]{12}(?: [0-9a-f]{24})*$/;
const MARK_RE = /^(v1|v2):(\d{4}-\d{2}-\d{2}):(\d+):([01]):([0-9a-f]{16}):([0-9a-f]{16})$/;

const counts = (h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous' || h.confidence === NOT_KEPT;
const isUnsettled = (h) => unsettled(h) || h.confidence === NOT_KEPT;
const isCertain = (h) => HISTORY_OUTCOMES.includes(h.outcome) && h.outcome !== 'uncertain' && h.confidence !== 'ambiguous' && h.confidence !== NOT_KEPT;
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

// Safe next position ignores tampered/bad-ID rows and positions near MAX_SAFE_INTEGER.
function safeNextPosition(rows) {
  let max = 0;
  for (const r of rows) {
    if (r.eventId === eventIdFor(r) && Number.isSafeInteger(r.position) && r.position > max && r.position < MAX_SAFE_POS) {
      max = r.position;
    }
  }
  return max + 1;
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
  return [...roots.values()].sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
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
      comp.sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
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
      .sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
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
      listedRowSet,
      soundRows,
      rows: jobRows,
      currentRows,
    });
  }

  return { rows, integrity };
}

// ---- Site warnings & question marks -----------------------------------------

// Counts open site warnings per application with multiplicity (equal timestamps
// are counted separately), handles lingering `history` blockers after a denial
// landed, and recognizes blocker-only partial saves via `blockerRemovedAppIds`.
export function openSiteWarnings(applications, jobId, { includeDeniedByMark, blockerRemovedAppIds } = {}) {
  const open = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    const explicit = app.evidence.filter((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
    const ownDenials = includeDeniedByMark
      ? app.evidence.filter((e) => e.kind === 'historyDenied' && e.mark === includeDeniedByMark)
      : [];
    const otherDenials = app.evidence.filter(
      (e) => e.kind === 'historyDenied' && (!includeDeniedByMark || e.mark !== includeDeniedByMark),
    );
    const hasBlocker = app.blockers.includes('history');
    const recoverBlockerRemoved = Boolean(blockerRemovedAppIds?.has(app.applicationId));

    if (explicit.length > 0) {
      if (!hasBlocker && ownDenials.length === 0 && !recoverBlockerRemoved) continue;
      const countsMap = new Map();
      for (const e of explicit) countsMap.set(e.at, (countsMap.get(e.at) ?? 0) + 1);
      for (const d of otherDenials) {
        if (Array.isArray(d.warnings)) {
          for (const at of d.warnings) {
            const n = countsMap.get(at) ?? 0;
            if (n > 0) countsMap.set(at, n - 1);
          }
        } else if (typeof d.at === 'string') {
          for (const [at] of countsMap) {
            if (at <= d.at) countsMap.set(at, 0);
          }
        }
      }
      let emitted = 0;
      for (const [at, n] of countsMap.entries()) {
        for (let i = 0; i < n; i += 1) {
          open.push({ applicationId: app.applicationId, at, kind: 'warning' });
          emitted += 1;
        }
      }
      // Item 7A: prior denial landed without clearing the `history` blocker; a new question
      // must still see the lingering blocker so its answer clears it.
      if (emitted === 0 && hasBlocker && ownDenials.length === 0) {
        open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'blocker' });
      }
    } else {
      // Legacy warning (no explicit `historyWarning` entries in evidence)
      let emitted = 0;
      for (const d of ownDenials) {
        if (Array.isArray(d.warnings) && d.warnings.length) {
          for (const at of d.warnings) {
            if (typeof at === 'string') {
              open.push({ applicationId: app.applicationId, at, kind: 'legacy' });
              emitted += 1;
            }
          }
        } else {
          open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'blocker' });
          emitted += 1;
        }
      }
      if (hasBlocker) {
        const latestOwnDenyAt = ownDenials.reduce((max, d) => (typeof d.at === 'string' && d.at > max ? d.at : max), '');
        const latestOtherDenyAt = otherDenials.reduce((max, d) => (typeof d.at === 'string' && d.at > max ? d.at : max), '');
        if (ownDenials.length > 0) {
          if (typeof app.updatedAt === 'string' && latestOwnDenyAt && app.updatedAt > latestOwnDenyAt) {
            open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'legacy' });
          }
        } else if (otherDenials.length > 0 && latestOtherDenyAt && app.updatedAt <= latestOtherDenyAt) {
          open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'blocker' });
        } else {
          open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'legacy' });
        }
      } else if (emitted === 0 && recoverBlockerRemoved) {
        open.push({ applicationId: app.applicationId, at: app.updatedAt, kind: 'legacy' });
      }
    }
  }
  return open.sort((a, b) => a.applicationId.localeCompare(b.applicationId) || a.at.localeCompare(b.at) || a.kind.localeCompare(b.kind));
}

function priorDenialsOf(applications, jobId, { excludeMark } = {}) {
  const out = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    for (const e of app.evidence) {
      if (e.kind !== 'historyDenied') continue;
      if (excludeMark && e.mark === excludeMark) continue;
      out.push([app.applicationId, e.mark ?? '', e.at ?? '', Array.isArray(e.warnings) ? e.warnings : []]);
    }
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]));
}

function rowSummaryOf(rows) {
  return rows
    .map((r) => [r.eventId, eventContent(r)])
    .sort(([a], [b]) => a.localeCompare(b));
}

// Item 4: both mark digests commit to jobId, day, nextPosition, the whole flag,
// open warnings (with multiplicity), and prior denials (so a second same-timestamp warning
// after an earlier denial gets a distinct mark).
function baseDigestOf(jobId, day, nextPosition, whole, oldText, rows, warnings, priorDenials = []) {
  return digestOf(['markBase', jobId, day, nextPosition, whole ? 1 : 0, oldText, rowSummaryOf(rows), warnings, priorDenials]).slice(0, 16);
}

function stateDigestOf(jobId, day, nextPosition, whole, oldText, rows, historyRows, warnings, priorDenials = []) {
  return digestOf(['markState', jobId, day, nextPosition, whole ? 1 : 0, oldText, rowSummaryOf(rows), historyRows ?? '', warnings, priorDenials]).slice(0, 16);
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
  const warnings = openSiteWarnings(store?.applications ?? [], job.jobId);
  const priorDenials = priorDenialsOf(store?.applications ?? [], job.jobId);
  const sd = stateDigestOf(job.jobId, day, nextPosition, whole, oldText, rows, job.historyRows ?? '', warnings, priorDenials);
  const bd = baseDigestOf(job.jobId, day, nextPosition, whole, oldText, rows, warnings, priorDenials);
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

// Foundation II: every planner applies its planned save to an in-memory copy,
// checks every written cell <= 50,000 chars, runs the real loader on the full
// post-save state and on partial landings, and refuses (naming only jobId) unless valid.
function verifyPlannedSave(store, job, baseRows, beforeList, save, { expectedWhole }) {
  const sizeErr = checkAllWrittenCellSizes(job, save);
  if (sizeErr) return sizeErr;

  const plannedRows = save.rows ?? [];
  const nextList = save.jobUpdate?.historyRows !== undefined ? save.jobUpdate.historyRows : beforeList;
  const allSheetRows = store?.applicationHistory ?? baseRows;
  const sheetById = new Map();
  for (const r of allSheetRows) sheetById.set(r.eventId, digestOf(eventContent(r)));
  for (const r of baseRows) sheetById.set(r.eventId, digestOf(eventContent(r)));
  for (const r of plannedRows) {
    const h = digestOf(eventContent(r));
    if (sheetById.has(r.eventId) && sheetById.get(r.eventId) !== h) {
      return planInvalidRefusal(job);
    }
    sheetById.set(r.eventId, h);
  }

  const runLoader = (listValue, appendedRows) => {
    const simJob = {
      ...job,
      historyRows: listValue,
      _oldHistory: job._oldHistory ?? '',
      _hasOldHistory: Boolean(job._hasOldHistory),
    };
    const loaded = loadApplicationHistory([simJob], [...baseRows, ...appendedRows]);
    return loaded.integrity.get(job.jobId);
  };

  let beforeInfo;
  let afterInfo;
  try {
    beforeInfo = runLoader(beforeList, []);
    afterInfo = runLoader(nextList, plannedRows);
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
      const info = runLoader(listVal, rowsSubset);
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
  if (next.length > HISTORY_ROWS_MAX_CHARS) return { error: limitRefusal(job) };
  return { historyRows: next, changed };
}

// Item 14: accept everything version 1 `parseCell('objects', ...)` reads (JSON array of objects),
// converting non-string field values like numeric dates to strings, while still refusing unparseable text.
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
      else fields[key] = String(v);
    }
    entries.push(fields);
  }
  return { ok: true, entries };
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

// ---- Planning functions -----------------------------------------------------

// New job in v1 or v2
export function planNewJobHistory(job, entries = [], { now, version = SCHEMA_VERSION } = {}) {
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
  const save = { rows, historyRows, jobUpdate: { historyRows } };
  const err = verifyPlannedSave(null, { ...job, _oldHistory: '', _hasOldHistory: false }, [], '', save, { expectedWhole: true });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Same-run repeat of a previously planned evidence save (`repeating` = earlier plan or one of its saves).
function repeatEvidencePlan(store, job, info, repeating, now) {
  const existingRows = info ? info.rows : [];
  const oldText = info ? info.oldHistoryText : '';
  const plannedById = new Map((repeating.rows ?? []).map((r) => [r.eventId, r]));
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
  if (evidenceBaseDigestOf(job.jobId, oldText, baseRowsNow) !== repeating.baseStateDigest) {
    return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason: `Job ${job.jobId} changed since the save was planned.` };
  }
  const currentList = job.historyRows ?? '';
  if (currentList !== repeating.baseHistoryRows && !sameHistoryRows(currentList, repeating.historyRows)) {
    return { ok: false, code: 'STALE_REPEAT', jobId: job.jobId, reason: `Job ${job.jobId} changed since the save was planned.` };
  }
  const missingRows = (repeating.rows ?? [])
    .filter((r) => !presentPlanned.has(r.eventId))
    .map((r) => ({ ...r, recordedAt: now }));
  const targetList = currentList === repeating.baseHistoryRows ? repeating.historyRows : currentList;
  const save = {
    rows: missingRows,
    historyRows: targetList,
    jobUpdate: targetList !== currentList ? { historyRows: targetList } : null,
    baseStateDigest: repeating.baseStateDigest,
    baseHistoryRows: repeating.baseHistoryRows,
  };
  const simBaseWhole = loadApplicationHistory(
    [{ ...job, historyRows: repeating.baseHistoryRows, _oldHistory: oldText, _hasOldHistory: Boolean(job._hasOldHistory) }],
    baseRowsNow,
  ).integrity.get(job.jobId).whole;
  const expectedWhole = repeating.expectedWhole ?? simBaseWhole;
  const err = verifyPlannedSave(store, job, existingRows, currentList, save, { expectedWhole });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Evidence on an existing job (v1 or v2).
// Pass `repeating: priorPlan` (or one entry of `priorPlan.saves`) only in the SAME run repeating its own partial save.
// Without `repeating`, evidence fills exact missing tokens in `historyRows` and adds new entries;
// if both occur together, returns two ordered saves (`saves: [new+list, gap]`) so a partial save can never free the employer.
export function planHistoryEvidence(store, job, entries, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION, repeating } = {}) {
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

  const info = store.historyIntegrity?.get(job.jobId);
  if (repeating) return repeatEvidencePlan(store, job, info, repeating, now);

  const existingRows = info ? info.rows : [];
  const soundRows = info ? info.soundRows : [];
  const listedRowSet = info ? info.listedRowSet : new Set();
  const oldText = info ? info.oldHistoryText : '';
  const currentList = job.historyRows ?? '';
  const parsedList = parseHistoryRows(currentList);

  const allExistingById = new Map();
  for (const r of (store.applicationHistory ?? existingRows)) allExistingById.set(r.eventId, r);
  for (const r of existingRows) allExistingById.set(r.eventId, r);

  const missingTokenSet = new Set(info ? info.missingTokens : []);
  const missingPrefixSet = new Set([...missingTokenSet].map((t) => t.slice(0, 12)));
  const missingCount = missingTokenSet.size;
  const listedCount = parsedList.ok ? parsedList.tokens.length : 0;
  const baseMaxPos = safeNextPosition(existingRows) - 1;
  const searchMax = Math.max(baseMaxPos + missingCount + 1, listedCount + missingCount + 1, HISTORY_ROWS_MAX_ENTRIES + 1);

  // Item 2: match version 1 — (source, date, outcome) against EVERY sound row of the job (replaced ones too).
  const entryKey = (e) => `${e.source ?? ''}\0${e.date ?? ''}\0${e.outcome ?? ''}`;
  const soundKnownKeys = new Set(soundRows.map(entryKey));
  const batchKeys = new Set();

  const gapRows = [];
  const pendingNew = [];

  for (const e of entries) {
    const key = entryKey(e);
    if (batchKeys.has(key)) continue;

    // 1. Try filling an exact missing token in historyRows (searching sparse positions up to searchMax).
    let handledByGap = false;
    if (missingTokenSet.size > 0) {
      for (let p = 1; p <= searchMax; p += 1) {
        const candFields = {
          jobId: job.jobId,
          position: p,
          date: e.date ?? '',
          outcome: e.outcome ?? '',
          confidence: e.confidence ?? '',
          source: e.source ?? '',
          postingMatch: postingMatchFor(job, e),
          role: e.role ?? '',
          recordedAt: now,
          replaces: [],
          answerTo: '',
        };
        const candId = eventIdFor(candFields);
        if (!missingPrefixSet.has(eventIdPrefix(candId))) continue;
        const cand = { ...candFields, eventId: candId };
        const tok = rowToken(cand);
        if (!missingTokenSet.has(tok)) continue;

        // Item 6: never reuse an eventId already present in the Sheet with different contents!
        const collision = allExistingById.get(candId);
        if (collision) {
          if (digestOf(eventContent(collision)) === digestOf(eventContent(cand))) {
            handledByGap = true;
            batchKeys.add(key);
          }
          break;
        }

        gapRows.push(cand);
        allExistingById.set(candId, cand);
        missingTokenSet.delete(tok);
        batchKeys.add(key);
        handledByGap = true;
        break;
      }
    }
    if (handledByGap) continue;

    // 2. Known against any sound row of the job (current or replaced)?
    if (soundKnownKeys.has(key)) {
      batchKeys.add(key);
      continue;
    }

    // 3. Unlisted identical valid-ID row from a prior partial save: leave alone in a later session!
    const identicalUnlisted = existingRows.some(
      (r) => !listedRowSet.has(r) && r.eventId === eventIdFor(r) && r.replaces.length === 0 && r.answerTo === ''
        && r.source === (e.source ?? '') && r.date === (e.date ?? '') && r.outcome === (e.outcome ?? '')
        && r.confidence === (e.confidence ?? '') && r.role === (e.role ?? ''),
    );
    if (identicalUnlisted) {
      batchKeys.add(key);
      continue;
    }

    pendingNew.push(e);
    batchKeys.add(key);
  }

  // Allocate positions for new rows strictly beyond every position listed/existing/restored rows can hold.
  let nextPos = Math.max(baseMaxPos + missingCount, listedCount, ...gapRows.map((r) => r.position)) + 1;
  const newRows = [];
  for (const e of pendingNew) {
    let built;
    while (true) {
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
      const col = allExistingById.get(built.eventId);
      if (!col || digestOf(eventContent(col)) === digestOf(eventContent(built))) break;
    }
    newRows.push(built);
    allExistingById.set(built.eventId, built);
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
    const err1 = verifyPlannedSave(store, job, existingRows, currentList, save1, { expectedWhole: false });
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
    const err2 = verifyPlannedSave(store, job, after1Rows, after1List, save2, { expectedWhole: expectedAfterAll });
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
  const err = verifyPlannedSave(store, job, existingRows, currentList, save, { expectedWhole });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Copy late entries from the frozen old `history` cell into ApplicationHistory rows.
// Keeps the first 12 characters (old digest) unchanged so the job stays held until answered.
export function planOldCellCopy(store, job, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION } = {}) {
  if (version === 1) return { ok: true, version: 1, rows: [], jobUpdate: null };
  const info = store.historyIntegrity?.get(job.jobId);
  if (!info) return { ok: true, version: 2, saves: [], rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  const { parseable, missing } = uncopiedOldEntries(info.oldHistoryText, info.rows);
  if (!parseable) {
    return { ok: true, version: 2, saves: [], rows: [], unparseableOldCell: true, historyRows: job.historyRows ?? '', jobUpdate: null };
  }
  if (!missing.length) {
    return { ok: true, version: 2, saves: [], rows: [], historyRows: job.historyRows ?? '', jobUpdate: null };
  }
  const bad = refuseBadEntries(job, missing);
  if (bad) return bad;

  const currentList = job.historyRows ?? '';
  const parsedList = parseHistoryRows(currentList);
  const allExistingById = new Map();
  for (const r of (store.applicationHistory ?? info.rows)) allExistingById.set(r.eventId, r);
  for (const r of info.rows) allExistingById.set(r.eventId, r);

  const missingTokenSet = new Set(info.missingTokens);
  const missingPrefixSet = new Set([...missingTokenSet].map((t) => t.slice(0, 12)));
  const missingCount = missingTokenSet.size;
  const listedCount = parsedList.ok ? parsedList.tokens.length : 0;
  const baseMaxPos = safeNextPosition(info.rows) - 1;
  const searchMax = Math.max(baseMaxPos + missingCount + missing.length + 1, listedCount + missingCount + 1, HISTORY_ROWS_MAX_ENTRIES + 1);

  const gapRows = [];
  const pendingNew = [];

  for (const e of missing) {
    let matchedGap = false;
    if (missingTokenSet.size > 0) {
      for (let p = 1; p <= searchMax; p += 1) {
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
        // Item 6: never reuse an in-use eventId with different contents!
        const collision = allExistingById.get(candId);
        if (collision) {
          if (digestOf(eventContent(collision)) === digestOf(eventContent(cand))) matchedGap = true;
          break;
        }
        gapRows.push(cand);
        allExistingById.set(candId, cand);
        missingTokenSet.delete(tok);
        matchedGap = true;
        break;
      }
    }
    if (!matchedGap) pendingNew.push(e);
  }

  let nextPos = Math.max(baseMaxPos + missingCount, listedCount, ...gapRows.map((r) => r.position)) + 1;
  const newRows = [];
  for (const e of pendingNew) {
    let built;
    while (true) {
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
      const col = allExistingById.get(built.eventId);
      if (!col || digestOf(eventContent(col)) === digestOf(eventContent(built))) break;
    }
    newRows.push(built);
    allExistingById.set(built.eventId, built);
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
  };
  const err = verifyPlannedSave(store, job, info.rows, currentList, save, { expectedWhole });
  if (err) return err;
  return { ok: true, version: 2, saves: [save], ...save };
}

// Pick the strongest certain row in a competing group when the person answers "did not apply":
// a certain application beats anything else (undated wins, else latest-dated);
// otherwise, among sound certain endings (Item 9: ENDED only, never `uncertain`),
// the earliest-dated ending wins so it releases as little as possible.
function strongestCertainInGroup(group, isSoundBefore = () => true) {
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
  const certainEnds = group.filter((r) => isCertain(r) && ENDED.includes(r.outcome) && isSoundBefore(r));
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
function computeAnswerRows(job, baseRows, { outcome, answerDate, mark, nextPosition, repair, baseListedSet, now }) {
  const baseById = new Map(baseRows.map((r) => [r.eventId, r]));
  const hasValidId = (r) => r.eventId === eventIdFor(r);
  const hasValidReplaces = (r) => r.replaces.every((id) => baseById.has(id));
  // After repair updates historyRows to include every row in baseRows, structurally sound rows
  // have active `replaces`; rows with bad eventId or dangling replaces NEVER hide/replace anything.
  const structurallySound = (r) => hasValidId(r) && hasValidReplaces(r);
  const soundBefore = (r) => structurallySound(r) && baseListedSet.has(r);

  const replacedIds = new Set(baseRows.filter(structurallySound).flatMap((r) => r.replaces));
  const currentRows = baseRows
    .filter((r) => !replacedIds.has(r.eventId))
    .sort((a, b) => a.position - b.position || a.eventId.localeCompare(b.eventId));
  const ended = ENDED.includes(outcome);
  const rowAnswerTo = `${mark}|${answerDate}`;
  let allocPos = nextPosition;

  if (!repair) {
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
  // 4. "Did not apply" (`notApplied`) leaves certain applications alone (including any hidden under an unlisted row)
  //    and never launders an unsound (unlisted, bad-ID, or dangling-replaces) ending into a confirmed ending.
  // 5. Any current row with bad eventId or dangling replaces is replaced so every post-repair current row is sound.
  const competingGroups = findCompetingGroups(currentRows, baseById, structurallySound);
  const inCompeting = new Set(competingGroups.flat().map((r) => r.eventId));
  const ancCache = new Map();
  const safePosOf = (r) => (hasValidId(r) && r.position < MAX_SAFE_POS ? r.position : allocPos++);

  const intended = [];
  const ownReplaces = [];
  const ownTime = Date.parse(answerDate);

  for (const group of competingGroups) {
    const groupIds = group.map((r) => r.eventId).sort();
    const minPos = Math.min(...group.map((r) => (hasValidId(r) && r.position < MAX_SAFE_POS ? r.position : allocPos)));
    // On notApplied, also consider any certain application in structurallySound ancestors hidden by unlisted group members.
    const candidatesForKeep = [...group];
    if (outcome === 'notApplied') {
      for (const r of group) {
        if (!soundBefore(r)) {
          for (const ancId of ancestorsOf(r, baseById, structurallySound, ancCache)) {
            const anc = baseById.get(ancId);
            if (anc && isCertain(anc) && anc.outcome === 'applied') candidatesForKeep.push(anc);
          }
        }
      }
    }
    const keep = outcome === 'notApplied' ? strongestCertainInGroup(candidatesForKeep, soundBefore) : null;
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
    const unsound = !soundBefore(r);
    const structurallyBad = !structurallySound(r);

    if (ended) {
      if (counts(r) || structurallyBad) {
        intended.push(buildEvent(job, {
          position: safePosOf(r),
          date: r.date,
          outcome: counts(r) ? outcome : 'notApplied',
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
          position: safePosOf(r),
          date: r.date,
          outcome: 'applied',
          confidence: 'confirmed',
          source: r.source,
          role: r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      } else if (structurallyBad || (unsound && ENDED.includes(r.outcome))) {
        intended.push(buildEvent(job, {
          position: safePosOf(r),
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
        // If an unlisted unsettled row would hide a certain application after repair lists it, preserve that application!
        let hiddenApp = null;
        if (unsound && structurallySound(r)) {
          const ancApps = [...ancestorsOf(r, baseById, structurallySound, ancCache)]
            .map((id) => baseById.get(id))
            .filter((a) => a && isCertain(a) && a.outcome === 'applied');
          hiddenApp = strongestCertainInGroup(ancApps, () => true);
        }
        intended.push(buildEvent(job, {
          position: safePosOf(r),
          date: hiddenApp ? hiddenApp.date : r.date,
          outcome: hiddenApp ? 'applied' : 'notApplied',
          confidence: 'confirmed',
          source: hiddenApp ? hiddenApp.source : r.source,
          role: hiddenApp ? hiddenApp.role : r.role,
          replaces: [r.eventId],
          answerTo: rowAnswerTo,
        }, now));
      } else if (unsound) {
        // Unsound row (unlisted, bad ID, or dangling replaces):
        // - If it is a certain application, keep it (replacing only if structurallyBad).
        // - Otherwise, check if it would hide a certain application once listed; if so preserve that application;
        //   otherwise replace any unsound ending or structurallyBad row with 'notApplied' (never launder an unsound ending!).
        let hiddenApp = null;
        if (structurallySound(r)) {
          const ancApps = [...ancestorsOf(r, baseById, structurallySound, ancCache)]
            .map((id) => baseById.get(id))
            .filter((a) => a && isCertain(a) && a.outcome === 'applied');
          hiddenApp = strongestCertainInGroup(ancApps, () => true);
        }
        if (r.outcome === 'applied') {
          if (structurallyBad) {
            intended.push(buildEvent(job, {
              position: safePosOf(r),
              date: r.date,
              outcome: 'applied',
              confidence: 'confirmed',
              source: r.source,
              role: r.role,
              replaces: [r.eventId],
              answerTo: rowAnswerTo,
            }, now));
          }
        } else if (hiddenApp) {
          intended.push(buildEvent(job, {
            position: safePosOf(r),
            date: hiddenApp.date,
            outcome: 'applied',
            confidence: 'confirmed',
            source: hiddenApp.source,
            role: hiddenApp.role,
            replaces: [r.eventId],
            answerTo: rowAnswerTo,
          }, now));
        } else if (structurallyBad || ENDED.includes(r.outcome)) {
          intended.push(buildEvent(job, {
            position: safePosOf(r),
            date: r.date,
            outcome: 'notApplied',
            confidence: 'confirmed',
            source: r.source,
            role: r.role,
            replaces: [r.eventId],
            answerTo: rowAnswerTo,
          }, now));
        }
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

function buildWarningDenials(applications, jobId, mark, now, blockerRemovedAppIds) {
  const open = openSiteWarnings(applications, jobId, { blockerRemovedAppIds });
  const byApp = Map.groupBy(open, (w) => w.applicationId);
  const denials = [];
  for (const app of (applications ?? []).filter((r) => r.jobId === jobId && r.state !== 'failed')) {
    const list = byApp.get(app.applicationId) ?? [];
    const ownDeny = app.evidence.find((e) => e.kind === 'historyDenied' && e.mark === mark);
    if (list.length) {
      const warningTimes = list.filter((w) => w.kind !== 'blocker').map((w) => w.at);
      const entry = {
        at: now,
        kind: 'historyDenied',
        detail: 'Person said they did not apply',
        mark,
        warnings: warningTimes,
      };
      denials.push({
        applicationId: app.applicationId,
        entry,
        evidence: [...app.evidence, entry],
        blockers: app.blockers.filter((b) => b !== 'history'),
      });
    } else if (ownDeny && app.blockers.includes('history')) {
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
export function planHistoryAnswer(store, job, { outcome, date = '', mark, confidence }, { now, version = store?.profile?.schemaVersion ?? SCHEMA_VERSION } = {}) {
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
  const baseRows = allRows.filter((r) => !isRowForMark(r, mark));

  if (repair && oldText !== '') {
    const checkOld = uncopiedOldEntries(oldText, baseRows);
    if (!checkOld.parseable) {
      return {
        ok: false,
        code: 'UNPARSEABLE_OLD_HISTORY',
        jobId: job.jobId,
        reason: `Job ${job.jobId} has an unparseable old history cell. Repair the old cell before settling.`,
      };
    }
    if (checkOld.missing.length > 0) {
      return {
        ok: false,
        code: 'UNCOPIED_OLD_HISTORY',
        jobId: job.jobId,
        reason: `Job ${job.jobId} has uncopied entries in the old history cell. Copy them first and ask the person again.`,
      };
    }
  }

  const answerDate = isDate(date) ? date : parsedMark.day;
  const expectedNextPos = safeNextPosition(baseRows);
  const apps = store.applications ?? [];

  // Reconstruct warnings before this answer; for `notApplied`, also recognize an explicit
  // or legacy warning whose blocker removal landed before its `historyDenied` evidence (Item 7B).
  const priorDenialsBase = priorDenialsOf(apps, job.jobId, {
    excludeMark: outcome === 'notApplied' ? mark : undefined,
  });
  let blockerRemovedAppIds = null;
  let warningsBase = openSiteWarnings(apps, job.jobId, {
    includeDeniedByMark: outcome === 'notApplied' ? mark : undefined,
  });
  let baseMatches = (
    expectedNextPos === parsedMark.nextPosition
    && baseDigestOf(job.jobId, parsedMark.day, parsedMark.nextPosition, parsedMark.whole, oldText, baseRows, warningsBase, priorDenialsBase) === parsedMark.baseDigest
  );
  if (!baseMatches && outcome === 'notApplied' && expectedNextPos === parsedMark.nextPosition) {
    const blockerRemovedCandidates = apps.filter(
      (a) => a.jobId === job.jobId && a.state !== 'failed' && !a.blockers.includes('history')
        && !a.evidence.some((e) => e.kind === 'historyDenied' && e.mark === mark),
    );
    if (blockerRemovedCandidates.length > 0 && blockerRemovedCandidates.length <= 6) {
      const total = 1 << blockerRemovedCandidates.length;
      for (let m = 1; m < total; m += 1) {
        const subsetIds = new Set();
        for (let i = 0; i < blockerRemovedCandidates.length; i += 1) {
          if (m & (1 << i)) subsetIds.add(blockerRemovedCandidates[i].applicationId);
        }
        const candWarnings = openSiteWarnings(apps, job.jobId, {
          includeDeniedByMark: mark,
          blockerRemovedAppIds: subsetIds,
        });
        if (baseDigestOf(job.jobId, parsedMark.day, parsedMark.nextPosition, parsedMark.whole, oldText, baseRows, candWarnings, priorDenialsBase) === parsedMark.baseDigest) {
          warningsBase = candWarnings;
          blockerRemovedAppIds = subsetIds;
          baseMatches = true;
          break;
        }
      }
    }
  }

  if (!baseMatches) {
    return { ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `Job ${job.jobId} changed since the question was shown. Ask the person again.` };
  }

  const currentList = job.historyRows ?? '';
  const parsedCurrentList = parseHistoryRows(currentList);
  const baseListedSet = parsedCurrentList.ok ? matchListTokens(parsedCurrentList, baseRows).listedRowSet : new Set();

  const intendedRows = computeAnswerRows(job, baseRows, {
    outcome,
    answerDate,
    mark,
    nextPosition: parsedMark.nextPosition,
    repair,
    baseListedSet,
    now,
  });

  // Verify every already-present row for this mark matches one of `intendedRows`.
  const intendedById = new Map(intendedRows.map((r) => [r.eventId, r]));
  for (const existing of answerRowsNow) {
    const match = intendedById.get(existing.eventId);
    if (!match || digestOf(eventContent(existing)) !== digestOf(eventContent(match))) {
      return { ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `Another answer was saved for job ${job.jobId}. Ask the person about what is there now.` };
    }
  }

  const directStateMatches = stateDigestOf(job.jobId, parsedMark.day, parsedMark.nextPosition, parsedMark.whole, oldText, baseRows, currentList, warningsBase, priorDenialsBase) === parsedMark.stateDigest;

  let targetList;
  let stateValid = false;

  if (repair) {
    targetList = formatHistoryRows(oldText, [...baseRows, ...intendedRows]);
    if (directStateMatches) {
      stateValid = true;
    } else if (intendedRows.length > 0 && sameHistoryRows(currentList, targetList)) {
      stateValid = true;
      targetList = currentList;
    }
  } else {
    if (directStateMatches) {
      const listRes = appendTokensToList(job, currentList, intendedRows, baseRows.length + intendedRows.length);
      if (listRes.error) return listRes.error;
      targetList = listRes.historyRows;
      stateValid = true;
    } else if (intendedRows.length > 0) {
      if (parsedCurrentList.ok) {
        const remaining = [...parsedCurrentList.tokens];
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
          const reconstructedBefore = [parsedCurrentList.oldDigest, ...remaining].join(' ');
          if (stateDigestOf(job.jobId, parsedMark.day, parsedMark.nextPosition, parsedMark.whole, oldText, baseRows, reconstructedBefore, warningsBase, priorDenialsBase) === parsedMark.stateDigest) {
            targetList = currentList;
            stateValid = true;
          }
        }
      }
    }
  }

  if (!stateValid) {
    return { ok: false, code: 'STALE_MARK', jobId: job.jobId, reason: `Job ${job.jobId} changed since the question was shown. Ask the person again.` };
  }

  const presentIds = new Set(answerRowsNow.map((r) => r.eventId));
  const missingRows = intendedRows.filter((r) => !presentIds.has(r.eventId));
  const warningDenials = outcome === 'notApplied'
    ? buildWarningDenials(apps, job.jobId, mark, now, blockerRemovedAppIds)
    : [];

  const save = {
    rows: missingRows,
    historyRows: targetList,
    jobUpdate: targetList !== currentList ? { historyRows: targetList } : null,
    warningDenials,
  };
  const err = verifyPlannedSave(store, job, allRows, currentList, save, { expectedWhole: true });
  if (err) return err;

  return { ok: true, version: 2, saves: [save], ...save };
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
    default: throw new TapjobError('MALFORMED', 'Unknown history change kind.');
  }
}

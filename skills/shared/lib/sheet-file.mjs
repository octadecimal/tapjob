// What Drive really said about one file. Every check of the Sheet decides the
// owner, sharing and trash status here, from the app's own answers. Anything
// missing, partial or contradictory is undefined, which the checks refuse.
//
// file: the metadata as read, { id, shared, permissions, … }, plus
//   searches: { active, trashed }, each { query, pages: [{ pageToken, files:
//   [{ id, title }], nextPageToken }] }, when metadata has no trash status.
// An app that reports them may give owner, sharedWith and trashed instead.
import { isObject } from './values.mjs';

const text = (v) => (typeof v === 'string' && v !== '' ? v : undefined);

// A filter made only of "and" terms, one of them the trash status. The other
// terms must be the same in both searches, or absence would prove nothing.
function readFilter(query) {
  if (typeof query !== 'string') return null;
  const quoted = [];
  const bare = query.replace(/'(?:\\.|[^'\\])*'/g, (q) => `?${quoted.push(q) - 1}`).replace(/\s+/g, ' ').trim();
  if (/['()]|!=|\b(or|not)\b/i.test(bare)) return null;
  const terms = bare.split(/ and /i);
  const states = terms.map((term) => /^trashed ?= ?(true|false)$/i.exec(term)?.[1].toLowerCase());
  const at = states.findIndex(Boolean);
  const rest = terms.filter((_, i) => i !== at);
  if (at < 0 || rest.some((term) => /\btrashed\b/i.test(term))) return null;
  return { trashed: states[at] === 'true', rest: JSON.stringify([rest, quoted]) };
}

// The results of one search read from its first page to its last, or null. The
// last page must say there is no next one.
function readSearch(search, trashed) {
  const filter = readFilter(search?.query);
  if (filter?.trashed !== trashed || !Array.isArray(search.pages) || !search.pages.length) return null;
  let next = null;
  for (const [i, page] of search.pages.entries()) {
    const last = i === search.pages.length - 1;
    if (!isObject(page) || (page.pageToken || null) !== next || (page.incompleteSearch ?? false) !== false) return null;
    if (!Array.isArray(page.files) || !page.files.every((f) => text(f?.id))) return null;
    if (last ? page.nextPageToken !== null && page.nextPageToken !== '' : !text(page.nextPageToken)) return null;
    next = page.nextPageToken;
  }
  return { rest: filter.rest, files: search.pages.flatMap((page) => page.files) };
}

// Both searches together: { active, trashed, status(id) }, or null.
export function readSearches(searches) {
  const active = readSearch(searches?.active, false);
  const trashed = readSearch(searches?.trashed, true);
  if (!active || !trashed || active.rest !== trashed.rest) return null;
  const has = (list, id) => list.files.some((f) => f.id === id);
  return {
    active: active.files,
    trashed: trashed.files,
    // In exactly one of them. Both or neither proves nothing.
    status: (id) => (has(active, id) === has(trashed, id) ? undefined : has(trashed, id)),
  };
}

export function trashStatus(file) {
  const told = typeof file?.trashed === 'boolean' ? file.trashed : undefined;
  if (file?.searches === undefined) return told;
  const found = readSearches(file.searches)?.status(file.id);
  return told === undefined || told === found ? found : undefined;
}

// Everyone but the owner counts as shared: people, groups, a domain, and
// anyone with the link.
export function access(file) {
  const owner = text(file?.owner);
  const sharedWith = Array.isArray(file?.sharedWith) ? file.sharedWith : undefined;
  if (file?.permissions === undefined) return { owner, sharedWith: file?.shared === true && !sharedWith?.length ? undefined : sharedWith };
  const entries = file.permissions;
  const unknown = { owner: undefined, sharedWith: undefined };
  if (!Array.isArray(entries) || !entries.every((p) => text(p?.type) && text(p.role))) return unknown;
  const owners = entries.filter((p) => p.role === 'owner');
  const address = owners.length === 1 && owners[0].type === 'user' ? text(owners[0].emailAddress) : undefined;
  if (!address || (file.owner !== undefined && owner !== address)) return unknown;
  const others = [...entries.filter((p) => p !== owners[0]).map((p) => p.emailAddress ?? p.domain ?? p.type), ...(sharedWith ?? [])];
  // Sharing the list does not explain, or that was not read, is unknown.
  return { owner: address, sharedWith: others.length || file.shared === false ? others : undefined };
}

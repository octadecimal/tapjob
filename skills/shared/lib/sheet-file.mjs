// What Drive really said about one file. Every check of the Sheet decides the
// owner, sharing and trash status here, from the app's own answers. Anything
// missing, partial or contradictory is undefined, which the checks refuse.
//
// file: the metadata as read, { id, title, shared, permissions, … }, plus
//   searches: { active, trashed }, each { query, pages: [{ pageToken, files:
//   [{ id, title }], nextPageToken }] }, when metadata has no trash status.
// An app that reports them may give owner, sharedWith and trashed instead. One that
// says `visibility` instead of `shared` says PRIVATE when nobody else has it.
import { isObject } from './values.mjs';

const text = (v) => (typeof v === 'string' && v !== '' ? v : undefined);

// A filter made only of "and" terms, one of them the trash status. The other
// terms must be the same in both searches, or absence would prove nothing.
function readFilter(query) {
  if (typeof query !== 'string') return null;
  const quoted = [];
  const bare = query.replace(/'(?:\\.|[^'\\])*'/g, (q) => `?${quoted.push(q) - 1}`).replace(/\s+/g, ' ').trim();
  if (/['()]|!=|\b(or|not)\b/i.test(bare)) return null;
  const terms = bare.replace(/ ?= ?/g, ' = ').split(/ and /i);
  const states = terms.map((term) => /^trashed = (true|false)$/i.exec(term)?.[1].toLowerCase());
  const at = states.findIndex(Boolean);
  const rest = terms.filter((_, i) => i !== at);
  if (at < 0 || rest.some((term) => /\btrashed\b/i.test(term))) return null;
  return { trashed: states[at] === 'true', rest: rest.map((term) => term.replace(/\?(\d+)/g, (_, i) => quoted[i])) };
}

// Why the pages of a search are not all of it, from its first to its last, or null.
// The last page must say there is no next one.
function pagesFault(pages) {
  if (!Array.isArray(pages) || !pages.length) return 'needs `pages`, a list with one entry for each page of results';
  let next = null;
  const seen = new Set();
  for (const [i, page] of pages.entries()) {
    const last = i === pages.length - 1;
    if (!isObject(page)) return `has a page ${i + 1} that is no object`;
    if ((page.pageToken || null) !== next) return `has a \`pageToken\` on page ${i + 1} that is not the \`nextPageToken\` of the page before it, which for the first page is null`;
    if ((page.incompleteSearch ?? false) !== false) return 'was not completed by Drive';
    if (!Array.isArray(page.files) || !page.files.every((f) => text(f?.id))) return `needs \`files\` on page ${i + 1}, a list in which every file has its \`id\`, and \`[]\` for none`;
    if (last ? page.nextPageToken !== null && page.nextPageToken !== '' : !text(page.nextPageToken)) return last ? 'needs `"nextPageToken": null` on its last page. If Drive gave a token there, read that page too' : `needs the \`nextPageToken\` of page ${i + 1}`;
    // A token that comes back leads round in a circle, not to the end.
    if (seen.has(page.nextPageToken)) return 'has the same `nextPageToken` twice';
    next = page.nextPageToken;
    seen.add(next);
  }
  return null;
}
// What to put right in the two searches, whose queries are known, or null.
export function searchesFault(searches, queries) {
  if (!isObject(searches)) return '`searches` is an object with `active` and `trashed`';
  for (const [name, query] of Object.entries(queries)) {
    if (!isObject(searches[name])) return `\`searches.${name}\` is missing`;
    if (searches[name].query !== query) return `\`searches.${name}\` needs its \`query\`, word for word as it was asked for`;
    const fault = pagesFault(searches[name].pages);
    if (fault) return `\`searches.${name}\` ${fault}`;
  }
  return null;
}

// The results of one search read from its first page to its last, or null.
function readSearch(search, trashed) {
  const filter = readFilter(search?.query);
  if (filter?.trashed !== trashed || pagesFault(search.pages)) return null;
  return { rest: filter.rest, files: search.pages.flatMap((page) => page.files) };
}

// Both searches together: { terms, active, trashed, status(id) }, or null.
// `terms` is what both looked for, for the caller to judge.
export function readSearches(searches) {
  const active = readSearch(searches?.active, false);
  const trashed = readSearch(searches?.trashed, true);
  if (!active || !trashed || JSON.stringify(active.rest) !== JSON.stringify(trashed.rest)) return null;
  const has = (list, id) => list.files.some((f) => f.id === id);
  return {
    terms: active.rest,
    active: active.files,
    trashed: trashed.files,
    // In exactly one of them. Both or neither proves nothing.
    status: (id) => (has(active, id) === has(trashed, id) ? undefined : has(trashed, id)),
  };
}

// Searched for by its own title, and called that in the results too. A search for
// anything else says nothing about this file.
function searchedFor({ title }, { terms }) {
  const own = `name = '${text(title)?.replace(/[\\']/g, '\\$&')}'`;
  return Boolean(text(title)) && terms.includes(own) && terms.every((term) => term === own || /^mimeType = '[^']*'$/.test(term));
}
const sameTitle = ({ id, title }, { active, trashed }) => [...active, ...trashed].every((f) => f.id !== id || f.title === undefined || f.title === title);

export function trashStatus(file) {
  const told = typeof file?.trashed === 'boolean' ? file.trashed : undefined;
  if (file?.searches === undefined) return told;
  const results = readSearches(file.searches);
  const found = results && searchedFor(file, results) && sameTitle(file, results) ? results.status(file.id) : undefined;
  return told === undefined || told === found ? found : undefined;
}

export const UNKNOWN_TRASH = 'Whether the Sheet is in the trash is unknown.';

// What is wrong with the file by what was read of it, or undefined. It needs no
// complete reading: one result in the trash or one other person is enough.
// sheetId stands in for an ID that was not given, and without a mailbox nobody
// is known to be the wrong owner.
export function fileFault(file, { sheetId, mailbox } = {}) {
  if (!isObject(file)) return undefined;
  const id = text(file.id) ?? sheetId;
  const title = text(file.title);
  const searches = [file.searches?.active, file.searches?.trashed].map((search) => ({
    trashed: readFilter(search?.query)?.trashed,
    hits: (Array.isArray(search?.pages) ? search.pages : []).flatMap((page) => (Array.isArray(page?.files) ? page.files : [])).filter((f) => id && f?.id === id),
  }));
  const found = (trashed) => file.trashed === trashed || searches.some((search) => search.trashed === trashed && search.hits.length);
  if (found(true)) return found(false) ? UNKNOWN_TRASH : 'The Sheet is in the trash.';
  if (title && searches.some(({ hits }) => hits.some((f) => f.title !== undefined && f.title !== title))) return UNKNOWN_TRASH;
  const results = title && id ? readSearches(file.searches) : null;
  if (results && searchedFor(file, results) && results.status(id) === undefined) return UNKNOWN_TRASH;

  const entries = (Array.isArray(file.permissions) ? file.permissions : []).filter((p) => text(p?.type) && text(p.role));
  const owners = entries.filter((p) => p.role === 'owner');
  if (file.shared === true || (file.visibility !== undefined && file.visibility !== 'PRIVATE') || owners.length < entries.length || (Array.isArray(file.sharedWith) && file.sharedWith.length)) return 'The Sheet is shared, or its sharing could not be checked.';
  const told = text(file.owner);
  const wrong = (address) => !text(address) || (told && address !== told) || (mailbox && address !== mailbox);
  if (owners.length > 1 || owners.some((p) => p.type !== 'user' || (p.deleted ?? false) !== false || wrong(p.emailAddress)) || (told && wrong(told))) {
    return 'The Sheet is owned by another account, or its owner could not be checked.';
  }
  return undefined;
}

// What the caller left out of `file` or did not read whole, by name. An answer that
// was read whole and is not good, such as a Sheet in both searches, is not among them.
export function fileLacks(file) {
  if (!isObject(file)) return ['file'];
  const lacking = text(file.id) ? [] : ['file.id'];
  const { searches } = file;
  if (!isObject(searches)) {
    if (searches !== undefined || typeof file.trashed !== 'boolean') lacking.push('file.searches');
  } else {
    const unread = ['active', 'trashed'].filter((name) => !readSearch(searches[name], name === 'trashed'));
    if (!text(file.title)) lacking.push('file.title');
    lacking.push(...unread.map((name) => `file.searches.${name}`));
    if (!unread.length && text(file.title) && !(readSearches(searches) && searchedFor(file, readSearches(searches)))) lacking.push('file.searches');
  }
  const { permissions, sharedWith } = file;
  if (permissions === undefined && file.owner === undefined && sharedWith === undefined) lacking.push('file.permissions');
  else if (permissions === undefined) {
    if (!text(file.owner)) lacking.push('file.owner');
    if (!Array.isArray(sharedWith)) lacking.push('file.sharedWith');
  } else {
    const whole = Array.isArray(permissions) && permissions.length > 0 && permissions.every((p) => text(p?.type) && text(p.role));
    if (!whole) lacking.push('file.permissions');
    if (sharedWith !== undefined && !Array.isArray(sharedWith)) lacking.push('file.sharedWith');
    else if (whole && permissions.length === 1 && !sharedWith?.length && typeof file.shared !== 'boolean' && !text(file.visibility)) lacking.push('file.shared');
  }
  return lacking;
}

// Everyone but the owner counts as shared: people, groups, a domain, and
// anyone with the link.
export function access(file) {
  const owner = text(file?.owner);
  const sharedWith = Array.isArray(file?.sharedWith) ? file.sharedWith : undefined;
  const unknown = { owner: undefined, sharedWith: undefined };
  if (file?.sharedWith !== undefined && !sharedWith) return unknown;
  if (file?.permissions === undefined) return { owner, sharedWith: file?.shared === true && !sharedWith?.length ? undefined : sharedWith };
  const entries = file.permissions;
  if (!Array.isArray(entries) || !entries.every((p) => text(p?.type) && text(p.role))) return unknown;
  const owners = entries.filter((p) => p.role === 'owner');
  const address = owners.length === 1 && owners[0].type === 'user' && (owners[0].deleted ?? false) === false ? text(owners[0].emailAddress) : undefined;
  if (!address || (file.owner !== undefined && owner !== address)) return unknown;
  const others = [...entries.filter((p) => p !== owners[0]).map((p) => p.emailAddress ?? p.domain ?? p.type), ...(sharedWith ?? [])];
  // Sharing the list does not explain, or that was not read, is unknown.
  return { owner: address, sharedWith: others.length || file.shared === false || (file.shared === undefined && file.visibility === 'PRIVATE') ? others : undefined };
}

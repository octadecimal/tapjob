// Files that preparing gave to a form, in proof/<applicationId>/uploads.json:
// { applicationId, given: [{ kind, key, label, digest, at, before }] }.
//
//   kind     'resume' or 'letter'
//   before   what the page said beside that upload before
//
// It is written before anything is attached, and never changed: a site may take a file at
// once, so none is given to the same upload again, whatever became of the page since. What
// became of it needs two that agree. Whoever looks at the page says so in the field's
// `upload`, { state, says }, and the signs the reading found may only speak against it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proofDir, readMarker } from './proof.mjs';
import { isObject } from './values.mjs';

const NAME = 'uploads.json';
const STATES = ['taken', 'refused', 'working', 'unclear'];
// How long a file may be on its way, and how long nothing at all may show of it.
const LIMIT = 3 * 60 * 1000;
const SILENT = 30 * 1000;
const text = (said) => String(said ?? '').replace(/\s+/g, ' ').trim();
const lower = (said) => text(said).toLowerCase();
const strings = (all) => Array.isArray(all) && all.every((one) => typeof one === 'string');
const valid = (one) => isObject(one) && [one.kind, one.key, one.label, one.digest, one.at].every((said) => typeof said === 'string') && strings(one.before);

// What was given, or null when that cannot be known: then nothing is given any more.
export function givenFiles(root, applicationId) {
  const saved = readMarker(join(proofDir(root, applicationId), NAME));
  if (saved === null) return [];
  return saved.applicationId === applicationId && Array.isArray(saved.given) && saved.given.every(valid) ? saved.given : null;
}

const KINDS = { resume: 'resume', coverLetter: 'letter' };
export const kindOf = (f) => (f.type === 'file' && f.autofill !== true ? KINDS[f.meaning] : undefined);
// The same with what `actions` give now.
export function withGiven(given, actions, fields, now) {
  return [...given, ...actions.filter(({ op }) => op === 'upload').map(({ key, digest }) => {
    const f = fields.find((one) => one.key === key);
    return { kind: kindOf(f), key, label: text(f.label), digest, at: now, before: [...f.beside ?? [], ...f.nearby ?? []] };
  })];
}
export function saveGiven(root, applicationId, given) {
  mkdirSync(proofDir(root, applicationId), { recursive: true });
  writeFileSync(join(proofDir(root, applicationId), NAME), JSON.stringify({ applicationId, given }), { flush: true });
}

// What was given to this upload: by its key or label, or, when the one it was given to is
// not on the form any more, whatever upload now takes that kind of file.
export function givenTo(given, f, fields) {
  const mine = (one, field) => one.kind === kindOf(field) && (one.key === field.key || one.label === text(field.label));
  const lost = (one) => one.kind === kindOf(f) && !fields.some((field) => mine(one, field));
  return given.findLast((one) => mine(one, f)) ?? given.findLast(lost);
}

// The lines beside an upload that were not there before it got its file.
const fresh = (lines, record) => {
  const before = [...record?.before ?? []].map(lower);
  return (lines ?? []).filter((line) => { const at = before.indexOf(lower(line)); if (at >= 0) before.splice(at, 1); return at < 0; });
};
const quoted = (lines, says) => (lower(lines.join(' ')).includes(lower(says)) ? lines.filter((line) => lower(says).includes(lower(line)) || lower(line).includes(lower(says))) : []);

// What is missing or wrong in what was said of the files on a form, as a reason, or ''.
export function lacksFate(fields, given, ours) {
  const asked = fields.filter((f) => kindOf(f) && f.visible !== false && (givenTo(given, f, fields) || f.files?.some((file) => ours.includes(file.digest))));
  const name = (f) => `"${text(f.label).slice(0, 80) || f.key}"`;
  const silent = asked.filter((f) => !STATES.includes(f.upload?.state));
  if (silent.length) return `Look at the page and say in \`upload\` what became of the file for ${silent.map(name).join(', ')}: { "state": "taken", "refused", "working" or "unclear", "says": the words or name the page shows for it }`;
  const shared = new Map();
  for (const f of asked.filter((one) => one.upload.state === 'taken')) {
    const record = givenTo(given, f, fields);
    const { says } = f.upload;
    if (text(says).length < 2) return `Give in \`says\` the words or name that show that the file for ${name(f)} was taken, or say "unclear"`;
    if (quoted(fresh(f.beside, record), says).length) continue;
    const near = fresh(f.nearby, record);
    const lines = quoted(near, says);
    if (!lines.length) return `The page does not show "${text(says).slice(0, 80)}" beside ${name(f)}, or did so before it got the file. Give the words that are there, or say "unclear"`;
    const [line] = lines.map(lower);
    shared.set(line, (shared.get(line) ?? 0) + 1);
    if (shared.get(line) > near.filter((one) => lower(one) === line).length) return `One line, "${text(says).slice(0, 80)}", cannot stand for two files. Give the words for each, or say "unclear"`;
  }
  return '';
}

// What became of the file on this upload: { state: 'taken' | 'working' | 'refused' | 'unclear', why }.
export function fateOf(f, record, now) {
  const { state, says } = f.upload ?? {};
  const wrong = f.invalid || f.complaint;
  if (wrong) return { state: 'refused', why: text(wrong) };
  if (state === 'refused') return { state, why: text(says) };
  const age = record ? Date.parse(now) - Date.parse(record.at) : Infinity;
  if (state === 'unclear' && !f.working && age <= SILENT) return { state: 'working', why: '' };
  if (f.working || state === 'working') return age <= LIMIT ? { state: 'working', why: '' } : { state: 'unclear', why: 'The upload does not finish' };
  return state === 'taken' ? { state, why: text(says) } : { state: 'unclear', why: '' };
}

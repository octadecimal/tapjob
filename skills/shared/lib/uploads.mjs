// Files that preparing gave to a form, in proof/<applicationId>/uploads.json:
// { applicationId, given: [{ kind, key, label, name, digest, at, before }] }.
//
//   kind     'resume' or 'letter'
//   name     what the file is called here
//   before   the lines the page showed before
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
const valid = (one) => isObject(one) && [one.kind, one.key, one.label, one.name, one.digest, one.at].every((said) => typeof said === 'string') && strings(one.before);

// What was given, or null when that cannot be known: then nothing is given any more.
export function givenFiles(root, applicationId) {
  const saved = readMarker(join(proofDir(root, applicationId), NAME));
  if (saved === null) return [];
  return saved.applicationId === applicationId && Array.isArray(saved.given) && saved.given.every(valid) ? saved.given : null;
}

const KINDS = { resume: 'resume', coverLetter: 'letter' };
export const kindOf = (f) => (f.type === 'file' && f.autofill !== true ? KINDS[f.meaning] : undefined);
// The same with what `actions` give now.
export function withGiven(given, actions, form, now) {
  const before = linesOf(form);
  return [...given, ...actions.filter(({ op }) => op === 'upload').map(({ key, path, digest }) => {
    const f = form.fields.find((one) => one.key === key);
    return { kind: kindOf(f), key, label: text(f.label), name: path.split(/[\\/]/).at(-1), digest, at: now, before };
  })];
}
export function saveGiven(root, applicationId, given) {
  mkdirSync(proofDir(root, applicationId), { recursive: true });
  writeFileSync(join(proofDir(root, applicationId), NAME), JSON.stringify({ applicationId, given }), { flush: true });
}

// What was given to this upload: by its key, else by its label or, when the one it was
// given to is not on the form any more, as the upload that now takes that kind of file.
export function givenTo(given, f, fields) {
  const ours = given.filter((one) => one.kind === kindOf(f));
  const mine = (one, field) => one.kind === kindOf(field) && (one.key === field.key || one.label === text(field.label));
  return ours.findLast((one) => one.key === f.key) ?? ours.findLast((one) => one.label === text(f.label)) ?? ours.findLast((one) => !fields.some((field) => mine(one, field)));
}

// All lines of the page: of one reading, or a list of them for each section. A line that
// stands in several sections is one line.
export function linesOf(form) {
  const shows = Array.isArray(form?.shows) ? form.shows : [];
  const parts = shows.some(Array.isArray) ? shows.filter(Array.isArray) : [shows];
  const all = [];
  for (const part of [...parts, (form?.fields ?? []).flatMap((f) => (Array.isArray(f.beside) ? f.beside : []))]) {
    const left = all.map(lower);
    for (const line of part.filter((one) => typeof one === 'string')) {
      const at = left.indexOf(lower(line));
      if (at < 0) all.push(line);
      else left[at] = null;
    }
  }
  return all;
}

// Letters alone: what stands beside each other may or may not have a space between.
const bare = (said) => lower(said).replace(/\s/g, '');
// Where the lines are that were not there before, and where among them the words stand:
// each time as the set of lines they touch.
function fresh(lines, before) {
  const left = before.map(lower);
  return lines.map((_, i) => i).filter((i) => { const at = left.indexOf(lower(lines[i])); if (at >= 0) left.splice(at, 1); return at < 0; });
}
function places(lines, says) {
  const [spans, said] = [[], bare(says)];
  let all = '';
  for (const i of lines.keys()) { spans.push([all.length, all.length + bare(lines[i]).length]); all += bare(lines[i]); }
  const found = [];
  for (let at = all.indexOf(said); said && at >= 0; at = all.indexOf(said, at + 1)) found.push(spans.flatMap(([from, to], i) => (from < at + said.length && to > at ? [i] : [])));
  return found;
}

// A name or a word for having arrived. A size, a button or a heading is neither.
const FILE = /[^\s.\u2026][.\u2026]+\s*(pdf|docx?|rtf|txt|odt|pages)(?![\p{L}\p{N}])/iu;
const ARRIVED = /[\u2713\u2714\u2705]|(?<!\p{L})(uploaded|attached|added|received|complete[d]?|success(ful(ly)?)?|done|saved|submitted|finished|hochgeladen|angeh\u00e4ngt|hinzugef\u00fcgt|erfolgreich|t\u00e9l\u00e9vers\u00e9e?|t\u00e9l\u00e9charg\u00e9e?|ajout\u00e9e?|subido|cargado|adjuntado|ge\u00fcpload)(?!\p{L})/iu;
const NOT = /(?<![\p{L}\p{N}])(not?|nothing|none|never|cannot|failed|0|nicht|kein\p{L}*|non|pas|aucune?|ning\u00fan|niet|geen)(?![\p{L}\p{N}])|n['\u2019]t\b/iu;
const nameIn = (says) => new RegExp(`\\S*${FILE.source}`, 'iu').exec(says)?.[0].toLowerCase() ?? '';
const PLAIN = /^(resume|r\u00e9sum\u00e9|cv|cover ?letter|letter|application)$/i;
// Also the start of the name it was given with, when the page cuts it short.
function named(says, { name } = {}) {
  if (nameIn(says)) return true;
  const own = lower(name).replace(/\.\w+$/, '');
  if (own.length > 3 && !PLAIN.test(own.replace(/[_-]/g, ' ')) && lower(says).includes(own)) return true;
  return [...lower(says).matchAll(/(\S{4,}?)(\u2026|\.{3})/g)].some(([, start]) => lower(name).startsWith(start));
}
const WORDS = { resume: /\b(resume|cv|curriculum|lebenslauf)\b/, letter: /\b(letter|anschreiben|motivation)\b/ };
const of = (kind, says) => WORDS[kind].test(lower(says).normalize('NFD').replace(/\p{M}/gu, ''));

// What is missing or wrong in what was said of the files on a form, as a reason, or ''.
// Where the words stand is for whoever looks at the page. That they are there, new, and
// each file's own is checked here.
export function lacksFate(form, given, ours) {
  const { fields } = form;
  const asked = fields.filter((f) => kindOf(f) && f.visible !== false && (givenTo(given, f, fields) || f.files?.some((file) => ours.includes(file.digest))));
  const name = (f) => `"${text(f.label).slice(0, 80) || f.key}"`;
  // The page may show only a card of the file, with no upload any more.
  const gone = given.findLast((one) => !fields.some((f) => kindOf(f) === one.kind && f.visible !== false));
  if (gone && fields.length && !form.signIn && !form.registration) {
    const meaning = Object.keys(KINDS).find((one) => KINDS[one] === gone.kind);
    const hidden = fields.find((f) => kindOf(f) === gone.kind || (f.type === 'file' && f.key === gone.key));
    return `The upload for ${name(gone)}, which got its file, does not show any more. Look what the page says of that file and ${hidden ? `give the field "${hidden.key}" "meaning": "${meaning}", "visible": true` : `add this field: ${JSON.stringify({ key: gone.key, label: gone.label, type: 'file', meaning, visible: true, files: [] })}`} with its \`upload\``;
  }
  const silent = asked.filter((f) => !STATES.includes(f.upload?.state));
  if (silent.length) return `Look at the page and say in \`upload\` what became of the file for ${silent.map(name).join(', ')}: { "state": "taken", "refused", "working" or "unclear", "says": the words or name the page shows for it }`;
  const lines = linesOf(form);
  const claims = [];
  for (const f of asked.filter((one) => one.upload.state === 'taken')) {
    const record = givenTo(given, f, fields);
    const says = text(f.upload.says);
    const said = `"${says.slice(0, 80)}"`;
    if (says.length < 2) return `Give in \`says\` the words or name that show that the file for ${name(f)} was taken, or say "unclear"`;
    const before = record?.before ?? [];
    const now = fresh(lines, before);
    const spots = places(now.map((i) => lines[i]), says).map((all) => all.map((i) => now[i]));
    if (!spots.length) return `The page does not show ${said} for ${name(f)}, or did so before it got the file. Give the name or words that are new, or say "unclear"${Array.isArray(form.shows) ? '' : '. `shows` of the form is missing: send it as it was read'}`;
    const isNamed = named(says, record);
    if (!isNamed && (!ARRIVED.test(says) || NOT.test(says))) return `${said} is no file name and does not say that the file for ${name(f)} arrived. Give the words that do, or say "unclear"`;
    const beside = f.beside ?? [];
    const own = places(fresh(beside, before).map((i) => beside[i]), says).length > 0;
    // A word alone does not say which of two files arrived when the page names one.
    if (!isNamed && !own && !of(kindOf(f), says) && asked.length > 1 && now.some((i) => nameIn(lines[i]))) return `${said} does not say which file arrived. Give the name of the one for ${name(f)}, or say "unclear"`;
    claims.push({ f, says, spots, own, file: nameIn(says), theirs: given.find((one) => one.kind !== kindOf(f) && lower(one.name) !== lower(record?.name) && lower(says).includes(lower(one.name))) });
  }
  // No line and no name stands for two files.
  const share = (rest, used) => !rest.length || rest[0].spots.some((all) => !all.some((i) => used.has(i)) && share(rest.slice(1), new Set([...used, ...all])));
  const twice = claims.find((one) => one.theirs || claims.some((other) => other !== one && one.file && one.file === other.file && !(one.own && other.own))) ?? (share(claims, new Set()) ? undefined : claims.at(-1));
  return twice ? `"${twice.says.slice(0, 80)}" cannot stand for two files. Give the name or words for each, or say "unclear" for ${name(twice.f)}` : '';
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

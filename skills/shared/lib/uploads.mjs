// Files that preparing gave to a form, in proof/<applicationId>/uploads.json:
// { applicationId, given: [{ kind, key, label, name, digest, at, before, left }] }.
//
//   kind     'resume' or 'letter'
//   name     what the file is called here
//   before   the lines the page showed before
//   left     the keys of what was empty then and nobody has to answer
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
const valid = (one) => isObject(one) && [one.kind, one.key, one.label, one.name, one.digest, one.at].every((said) => typeof said === 'string') && strings(one.before) && (one.left === undefined || strings(one.left));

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
  const left = form.fields.filter((f) => !f.required && !f.value && !f.checked && f.type !== 'file' && typeof f.key === 'string').map(({ key }) => key);
  return [...given, ...actions.filter(({ op }) => op === 'upload').map(({ key, path, digest }) => {
    const f = form.fields.find((one) => one.key === key);
    return { kind: kindOf(f), key, label: text(f.label), name: path.split(/[\\/]/).at(-1), digest, at: now, before, left };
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

// A name, or words for having arrived. A size, a button or a heading is neither.
const FILE = /[^\s.\u2026][.\u2026]+\s*(pdf|docx?|rtf|txt|odt|pages)(?![\p{L}\p{N}])/iu;
const word = (all) => new RegExp(`(?<![\\p{L}\\p{N}])(${all})(?![\\p{L}\\p{N}])`, 'iu');
const [THING, CAME] = ['files?|documents?|attachments?|uploads?|resume|r\u00e9sum\u00e9|cv|(cover )?letter|datei|dokument|anhang|lebenslauf|anschreiben|fichier|document|pi\u00e8ce jointe|lettre|archivo|documento|curr\u00edculum|carta|bestand|brief',
  'received|added|complete[d]?|success(ful(ly)?)?|done|finished|submitted|saved|hinzugef\u00fcgt|erhalten|empfangen|gespeichert|erfolgreich|abgeschlossen|ajout\u00e9e?|re\u00e7ue?|enregistr\u00e9e?|termin\u00e9e?|a\u00f1adid[oa]|recibid[oa]|guardad[oa]|completad[oa]|toegevoegd|ontvangen|opgeslagen|voltooid'];
// These speak of a file wherever they stand, and the others only beside their upload.
const UPLOADED = word(`uploaded|attached|hochgeladen|angeh\u00e4ngt|t\u00e9l\u00e9vers\u00e9e?|t\u00e9l\u00e9charg\u00e9e?|jointe?|subid[oa]|cargad[oa]|adjuntad[oa]|ge\u00fcpload|bijgevoegd|(${THING})( \\S+){0,2} (${CAME})|(received|added|re\u00e7u|recibido|ontvangen)( \\S+){0,2} (${THING})`);
const ARRIVED = new RegExp(`[\\u2713\\u2714\\u2705]|${word(CAME).source}`, 'iu');
// What a site read in a file, or filled in from it, is no word for having the file.
const READ = /pars(ed?|ing)(?!\p{L})|auto[ -]?(fill|complet)|pre[ -]?fill|(?<!\p{L})(extract|import|analy[sz])(ed|ing)(?!\p{L})|ausgelesen|ausgef\u00fcllt|pr\u00e9rempli|rellenad/iu;
const NOT = new RegExp(`${word('not?|nothing|none|never|cannot|failed|failure|rejected|error|invalid|unable|must|should|please|0|nicht|kein\\p{L}*|fehlgeschlagen|abgelehnt|non|pas|aucune?|\u00e9chec|erreur|refus\u00e9e?|ning\u00fan|rechazad[oa]|niet|geen|mislukt').source}|n['\\u2019]t(?!\\p{L})`, 'iu');
const nameIn = (says) => new RegExp(`\\S*${FILE.source}`, 'iu').exec(says)?.[0].toLowerCase() ?? '';
const PLAIN = /^(resume|r\u00e9sum\u00e9|cv|cover ?letter|letter|application)$/i;
// Whether words have the name a file was given with, whole, without its ending or cut short.
function calls(says, name) {
  const [said, own] = [lower(says), lower(name)];
  const stem = own.replace(/\.\w+$/, '');
  return (own !== '' && said.includes(own)) || (stem.length > 3 && !PLAIN.test(stem.replace(/[_-]/g, ' ')) && said.includes(stem)) || [...said.matchAll(/(\S{4,}?)(\u2026|\.{3})/g)].some(([, start]) => own.startsWith(start));
}
const named = (says, record) => Boolean(nameIn(says)) || calls(says, record?.name);
const WORDS = { resume: /resume|\bcvs?\b|\bcv[_-]|curriculum|lebenslauf/, letter: /(?<!news)letter|anschreiben|motivation|\blettre|\bcarta\b/ };
const of = (kind, says) => WORDS[kind].test(lower(says).normalize('NFD').replace(/\p{M}/gu, ''));
// Whether a line is about the other kind of file alone.
const others = (kind, line) => Object.keys(WORDS).some((one) => one !== kind && of(one, line)) && !of(kind, line);
// What a line says up to the end of these words, from where its sentence begins.
const upTo = (line, says) => { const at = lower(line).indexOf(lower(says)); return at < 0 ? '' : lower(line).slice(0, at).split(/[.!?;|\u2022\u00b7]\s/).at(-1); };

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
    const found = places(now.map((i) => lines[i]), says).map((all) => all.map((i) => now[i]));
    if (!found.length) return `The page does not show ${said} for ${name(f)}, or did so before it got the file. Give the name or words that are new, or say "unclear"${Array.isArray(form.shows) ? '' : '. `shows` of the form is missing: send it as it was read'}`;
    const isNamed = named(says, record);
    const about = (all) => all.map((i) => lines[i]).join(' ');
    const read = found.filter((all) => !all.some((i) => READ.test(lines[i])));
    if (!read.length) return `${said} is about what the page read in a file, not about having it. Give the words that say the file for ${name(f)} arrived, or say "unclear"`;
    // The file may itself be called so.
    const spots = read.filter((all) => lower(about(all)).includes(lower(record?.name ?? '\n')) || !others(kindOf(f), about(all)));
    if (!spots.length) return `${said} is about the other file. Give the words for ${name(f)}, or say "unclear"`;
    const denied = (all) => NOT.test(says) || all.some((i) => NOT.test(upTo(lines[i], says)));
    const beside = f.beside ?? [];
    const own = places(fresh(beside, before).map((i) => beside[i]), says).length > 0;
    if (!isNamed) {
      if (spots.every(denied) || !(UPLOADED.test(says) || ARRIVED.test(says))) return `${said} is no file name and does not say that the file for ${name(f)} arrived. Give the words that do, or say "unclear"`;
      if (!own && !UPLOADED.test(says)) return `${said} does not stand beside the upload for ${name(f)} and may be about something else. Give the file's name or words that speak of a file, or say "unclear"`;
      // A word alone does not say which of two files arrived when the page names one.
      if (!own && !of(kindOf(f), says) && asked.length > 1 && now.some((i) => nameIn(lines[i]))) return `${said} does not say which file arrived. Give the name of the one for ${name(f)}, or say "unclear"`;
    }
    claims.push({ f, says, spots, own, file: nameIn(says), theirs: given.find((one) => one.kind !== kindOf(f) && lower(one.name) !== lower(record?.name) && lower(says).includes(lower(one.name))) });
  }
  // No line and no name stands for two files.
  const share = (rest, used) => !rest.length || rest[0].spots.some((all) => !all.some((i) => used.has(i)) && share(rest.slice(1), new Set([...used, ...all])));
  const twice = claims.find((one) => one.theirs || claims.some((other) => other !== one && one.file && one.file === other.file && !(one.own && other.own))) ?? (share(claims, new Set()) ? undefined : claims.at(-1));
  return twice ? `"${twice.says.slice(0, 80)}" cannot stand for two files. Give the name or words for each, or say "unclear" for ${name(twice.f)}` : '';
}

// Words for an upload that failed, in the infinitive too, and for what went wrong.
const UP = 'upload\\p{L}*|attach\\p{L}*|hochlad\\p{L}*|hochgeladen|t\u00e9l\u00e9(vers|charg)\\p{L}*|joi(ndre|nte?)|sub(ir|id[oa])|cargad?[aor]*|adjunta\\p{L}*|ge\u00fcpload|bijgevoegd';
const FAILED = word('fail(s|ed|ure)?|reject(s|ed)|refused|unsuccessful|unable|errors?|invalid|infected|cancell?ed|aborted|interrupted|timed out|went wrong|too (large|big|long)|exceed(s|ed)|fehler|fehlgeschlagen|abgelehnt|abgebrochen|ung\u00fcltig\\p{L}*|zu gro\u00df|\u00e9chec|\u00e9chou\u00e9e?|erreur|refus\u00e9e?|trop (gros|grand|lourd|volumineux)|fall(\u00f3|id[oa])|rechazad[oa]|demasiado grande|mislukt|geweigerd|fout|te groot');
const DENIED = new RegExp(`((?<!\\p{L})(not|cannot|nicht|pas|niet|no (se|fue|ha|pudo|pudimos))|n['\\u2019]t)( \\S+){0,3} (${UP}|accept|support|allow|receiv|sav|process|akzept|angenommen|unterst\u00fctzt|gespeichert|empfangen|pris|enregistr|re\u00e7u|acept|admit|guarda|recib|geaccept|ondersteund|ontvangen|opgeslagen)`, 'iu');
const UPFAILED = new RegExp(`(?<!\\p{L})(upload(s|ing)? (has |was |is )?(failed|unsuccessful|rejected|cancell?ed)|fail(ed|ure)? to upload)`, 'iu');
// A condition, a warning, a question, or that nothing failed.
const UNREAL = new RegExp(`\\?$|${word('yet|noch nicht|pas encore|(a\u00fan|todav\u00eda) no|nog niet|(will|would|may|might|can|could) fail').source}|(?<!\\p{L})((no(?! (se|fue|ha|pudo|pudimos) )|(?<!\\d)0(?= (files?|uploads?|errors?|failed))|zero|without|keine?|ohne|aucune?|sans|ninguna?|sin|geen|zonder)( \\S+){0,1} |(if|should|falls|wenn|si|als) (.* )?)(${UP}|${FAILED.source})`, 'iu');
const ABOUT = word(`${THING}|${UP}`);
// What a site does not take is a rule when it speaks of files in general.
const THIS = word(`${THING.replaceAll('s?', '')}|${UP}`);
const fails = (said, name) => !UNREAL.test(said) && (UPFAILED.test(said) || (!READ.test(said) && !/(?<!\p{L})read(?!\p{L})/iu.test(said) && ((FAILED.test(said) && ABOUT.test(said)) || (DENIED.test(said) && THIS.test(said)) || ((FAILED.test(said) || DENIED.test(said)) && calls(said, name)))));
// The new line, wherever it stands, that says that this file failed: by its name or kind,
// or by none and then for every file of the last round before it. `passed` has what showed
// only for a moment.
function failure(f, record, form, given) {
  const lines = [...linesOf(form), ...(Array.isArray(f.passed) ? f.passed.filter((one) => typeof one === 'string') : [])];
  const isNew = (line, one) => fresh(lines, one.before).some((i) => lines[i] === line);
  return fresh(lines, record.before).map((i) => lines[i]).find((line) => {
    const said = line.split(/(?<=[.!?;|\u2022\u00b7])\s+/u).find((one) => fails(one, record.name) || given.some(({ name }) => fails(one, name)));
    if (!said || /(?<!\p{L})(retrying|trying again)(?!\p{L})/iu.test(line)) return false;
    for (const words of [said, line]) if (given.some(({ name }) => calls(words, name))) return calls(words, record.name);
    if (others(record.kind, line)) return false;
    if (of(record.kind, line)) return true;
    const beside = form.fields.filter((one) => kindOf(one) && one.beside?.includes(line));
    return beside.length ? beside.some(({ key }) => key === f.key) : !given.some((one) => Date.parse(one.at) > Date.parse(record.at) && isNew(line, one));
  }) ?? '';
}

// What became of the file on this upload: { state: 'taken' | 'working' | 'refused' | 'unclear', why }.
export function fateOf(f, record, now, form = {}, given = []) {
  const { state, says } = f.upload ?? {};
  const wrong = f.invalid || f.complaint || (record && failure(f, record, form, given));
  if (wrong) return { state: 'refused', why: text(wrong) };
  if (state === 'refused') return { state, why: text(says) };
  const age = record ? Date.parse(now) - Date.parse(record.at) : Infinity;
  if (state === 'unclear' && !f.working && age <= SILENT) return { state: 'working', why: '' };
  if (f.working || state === 'working') return age <= LIMIT ? { state: 'working', why: '' } : { state: 'unclear', why: 'The upload does not finish' };
  return state === 'taken' ? { state, why: text(says) } : { state: 'unclear', why: '' };
}

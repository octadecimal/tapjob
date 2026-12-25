// The form as it is now, compared with what was prepared. `page` is a new
// reading in the shape preparation uses (../../prepare/inspect.js): { url,
// fields, shows, allSectionsChecked, unreadable, completeForm, mentionsResume }, with the
// `meaning`, `secret` and `about` marks kept.
import { isObject } from '../../../shared/lib/values.mjs';
import { sha256 } from '../../../shared/lib/digest.mjs';
import { canonicalUrl } from '../../../shared/lib/history.mjs';
import { aboutOf, isApplicants, lacksAbout, oneAbout } from '../../../shared/lib/about.mjs';
import { askShown, lacksShown, withShown } from '../../../shared/lib/shown.mjs';
import { fateOf, givenTo, kindOf, lacksFate } from '../../../shared/lib/uploads.mjs';
import { mayTakeResume, unusedHidden, withoutResume } from '../../../shared/lib/manifest.mjs';

const no = (reason) => ({ ok: false, reason });
// Whoever reads the page has to look and say something first. Then it is checked again.
const look = (reason) => ({ ...no(reason), missing: ['page.fields'] });
const CHANGED = 'The form no longer shows what was prepared.';

export const hostOf = (address) => {
  try {
    return new URL(address).host.toLowerCase();
  } catch {
    return null;
  }
};

// One address for one page: the scheme, site, path and every query part but
// campaign tags, which never pick a role, and the route some sites put after "#".
const pageAt = (address) => `${new URL(address).protocol}//${canonicalUrl(address)}${/#[!/].*$/.exec(address)?.[0] ?? ''}`;

const labelOf = (f) => String(f.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || f.key;
const holds = (f) => Boolean(f.value) || f.checked === true || Boolean(f.files?.length) || f.hasValue === true;

// What a control holds, as preparation writes it, or null when it was not read.
function textOf(f) {
  if (f.type === 'checkbox') return typeof f.checked === 'boolean' ? String(f.checked) : null;
  return typeof f.value === 'string' ? f.value : null;
}

// The fields as preparation lists them: files, and controls only the person may
// fill, are left out. A repeated label gets a number, except on a letter.
function listed(fields) {
  const seen = new Map();
  const names = [];
  for (const f of fields) {
    if (f.type === 'file' || f.secret === true || f.type === 'password') continue;
    const label = labelOf(f);
    if (f.meaning === 'coverLetter') {
      names.push([label, textOf(f), aboutOf(f)]);
      continue;
    }
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    names.push([count > 1 ? `${label} (${count})` : label, textOf(f), aboutOf(f)]);
  }
  return names;
}

// `given` is what preparing gave this form (../../../shared/lib/uploads.mjs).
export function checkPage(page, manifest, { given = [], now } = {}) {
  if (!isObject(page) || !Array.isArray(page.fields) || !page.fields.every(isObject)) return no('The form was not read back.');
  if (!hostOf(page.url) || !hostOf(manifest.destination) || pageAt(page.url) !== pageAt(manifest.destination)) return no('The form is not at the approved destination.');
  // Prepared without the résumé, because the form had no upload for it.
  const without = manifest.resumeUpload === false;
  if (without && page.fields.some(mayTakeResume)) return { ...no('The form now takes a résumé. Prepare this application again.'), prepareAgain: true };
  if (without && !withoutResume(page)) return { ...no('The page mentions a résumé, or does not show the whole form. Prepare this application again.'), prepareAgain: true };
  if (page.allSectionsChecked !== true) return no('Not every section of the form was read back.');
  if (!Array.isArray(page.unreadable) || page.unreadable.length) return no('Part of the form could not be read, so it was not checked.');
  if (page.fields.some((f) => f.visible === false && (f.required || holds(f)) && !unusedHidden(f))) return no('A hidden part of the form was not checked.');
  const fields = page.fields.filter((f) => f.visible !== false);

  const wrong = fields.find((f) => f.invalid);
  if (wrong) return no(`The page does not accept what "${labelOf(wrong)}" holds.`);
  const unsaid = lacksAbout(fields);
  if (unsaid.length) return look(`Say in \`about\` whom these fields are about: ${unsaid.map(labelOf).join(', ').slice(0, 300)}.`);

  const silent = lacksShown(fields);
  if (silent.length) return look(`${askShown(silent)}.`);

  const left = [...manifest.fields];
  for (const [name, text, about] of listed(oneAbout(withShown(fields)))) {
    const at = text === null ? -1 : left.findIndex((f) => f.name === name && f.digest === sha256(text));
    if (at < 0) return no(CHANGED);
    if (left[at].about !== about) return { ...no(`This field was read as about somebody else before, or is now: ${name}. Prepare this application again.`), prepareAgain: true };
    left.splice(at, 1);
  }
  if (left.length) return no('A prepared field is missing from the form.');

  // What the browser would upload, by content. A file may be on the form twice.
  const uploads = page.fields.filter((f) => f.type === 'file');
  if (!uploads.every((f) => Array.isArray(f.files) && f.files.every((file) => typeof file?.digest === 'string'))) return no('The files on the form were not read back.');
  if (uploads.some((f) => f.visible !== false && f.files.length && !isApplicants(f))) return { ...no('A file is on an upload that is not clearly about the applicant. Prepare this application again.'), prepareAgain: true };
  const prepared = new Set(manifest.attachments.filter((a) => !(without && a.kind === 'resume')).map((a) => a.digest));
  // Many sites take a file out of its control. Then whoever reads the page says whether it
  // is there, as in preparing.
  if (given === null) return no('It is not known which files this form got.');
  const unknown = lacksFate(page, given, [...prepared]);
  if (unknown) return look(unknown);
  const held = new Set(uploads.flatMap((f) => f.files.map((file) => file.digest)));
  for (const f of uploads.filter((one) => kindOf(one) && one.visible !== false)) {
    const record = givenTo(given, f, page.fields);
    if (!record && !f.files.some((file) => prepared.has(file.digest))) continue;
    if (fateOf(f, record, now, page, given).state !== 'taken') return no(`The page does not show that it took the file for "${labelOf(f)}".`);
    if (record && !f.files.length) held.add(record.digest);
  }
  return held.symmetricDifference(prepared).size ? no('The files on the form are not the prepared ones.') : { ok: true };
}

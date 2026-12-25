// What readings of one application form showed about uploads for the résumé, in
// proof/<applicationId>/resume-upload.json:
// { applicationId, at, certain, unclear, settled }.
//
//   certain   a control for the résumé was there. This never becomes false.
//   unclear   uploads of unknown use, by key and label.
//   settled   those a reading of this attempt still showed, with a meaning.
//             Never one whose name says résumé.
//
// A site may drop its upload once it has the file, so what was seen once stays
// known, also for a retry. A file that cannot be trusted, or does not say that
// it is of this application, counts as `certain`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mayTakeResume, takesResume } from './manifest.mjs';
import { contained, proofDir, readMarker } from './proof.mjs';
import { retryOf } from './store.mjs';
import { isObject } from './values.mjs';

const NAME = 'resume-upload.json';
const same = (a, b) => a.key === b.key && a.label === b.label;
const named = ({ key, label }) => ({ key: String(key ?? ''), label: String(label ?? '') });
const without = (list, gone) => list.filter((f) => !gone.some((g) => same(f, g)));
const add = (list, more) => [...list, ...more].filter((f, i, all) => all.findIndex((g) => same(f, g)) === i);
const uploads = (v) => Array.isArray(v) && v.every((f) => isObject(f) && typeof f.key === 'string' && typeof f.label === 'string');
const valid = (m, applicationId) => isObject(m) && m.applicationId === applicationId && typeof m.certain === 'boolean' && uploads(m.unclear) && uploads(m.settled);

export const uploadSeen = ({ certain, unclear }) => certain || unclear.length > 0;

// What is known for an application and every attempt it follows, the first one
// first: an upload stays unclear until a later reading settled it. An earlier
// attempt is also asked for its manifest: unless that says its form took no
// résumé, it did.
export function knownUploads(root, applications, applicationId) {
  const chain = [];
  for (let id = applicationId; id && !chain.includes(id); id = retryOf(applications.find((row) => row.applicationId === id))) chain.unshift(id);
  const known = { certain: false, unclear: [], settled: [] };
  for (const id of chain) {
    if (!contained(root, id)) return { certain: true, unclear: [], settled: [] };
    const marker = readMarker(join(proofDir(root, id), NAME));
    if (marker && !valid(marker, id)) known.certain = true;
    else if (marker) {
      known.certain ||= marker.certain;
      known.unclear = add(without(known.unclear, marker.settled), marker.unclear.map(named));
      if (id === applicationId) known.settled = marker.settled.map(named);
    }
    if (id === applicationId) continue;
    const manifest = readMarker(join(proofDir(root, id), 'manifest.json'));
    if (manifest?.applicationId !== id || manifest.resumeUpload !== false) known.certain = true;
  }
  return known;
}

// The same after one more reading of the form.
export function withReading(known, fields) {
  const now = fields.filter((f) => mayTakeResume(f) && !takesResume(f)).map(named);
  const settled = known.unclear.filter((old) => fields.some((f) => f.type === 'file' && same(named(f), old) && !mayTakeResume(f)));
  return {
    certain: known.certain || fields.some(takesResume),
    unclear: add(without(known.unclear, settled), now),
    settled: without(add(known.settled, settled), now),
  };
}

// Written in place: one cut short cannot be trusted, and so counts as seen.
export function saveUploads(root, applicationId, { certain, unclear, settled }, now) {
  mkdirSync(proofDir(root, applicationId), { recursive: true });
  writeFileSync(join(proofDir(root, applicationId), NAME), JSON.stringify({ applicationId, at: now, certain, unclear, settled }), { flush: true });
}

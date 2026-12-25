// What readings of one application form showed about uploads for the résumé, in
// proof/<applicationId>/resume-upload.json: { at, certain, unclear }.
//
//   certain   a control for the résumé was there. This never becomes false.
//   unclear   uploads of unknown use, by key and label. One is dropped only by a
//             reading that still shows it with a meaning, and never when its name
//             says résumé.
//
// A site may drop its upload once it has the file, so what was seen once stays
// known, also for a retry. A file that cannot be trusted counts as `certain`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mayTakeResume, takesResume } from './manifest.mjs';
import { contained, proofDir, readMarker } from './proof.mjs';
import { retryOf } from './store.mjs';
import { isObject } from './values.mjs';

const NAME = 'resume-upload.json';
const same = (a, b) => a.key === b.key && a.label === b.label;
const named = ({ key, label }) => ({ key: String(key ?? ''), label: String(label ?? '') });
const valid = (m) => isObject(m) && typeof m.certain === 'boolean' && Array.isArray(m.unclear)
  && m.unclear.every((f) => isObject(f) && typeof f.key === 'string' && typeof f.label === 'string');

export const uploadSeen = ({ certain, unclear }) => certain || unclear.length > 0;

// What is known for an application and every attempt it follows. An earlier
// attempt is also asked for its manifest: unless that says its form took no
// résumé, it did.
export function knownUploads(root, applications, applicationId) {
  const known = { certain: false, unclear: [] };
  let nearest = null;
  for (let id = applicationId; id; id = retryOf(applications.find((row) => row.applicationId === id))) {
    if (!contained(root, id)) return { certain: true, unclear: [] };
    const marker = readMarker(join(proofDir(root, id), NAME));
    if (marker && !valid(marker)) known.certain = true;
    else if (marker) {
      known.certain ||= marker.certain;
      // Every marker takes over what was unclear before it.
      nearest ??= marker;
    }
    if (id !== applicationId && readMarker(join(proofDir(root, id), 'manifest.json'))?.resumeUpload !== false) known.certain = true;
  }
  return { ...known, unclear: nearest?.unclear.map(named) ?? [] };
}

// The same after one more reading of the form.
export function withReading(known, fields) {
  const settled = (old) => fields.some((f) => f.type === 'file' && same(named(f), old) && !mayTakeResume(f));
  const now = fields.filter((f) => mayTakeResume(f) && !takesResume(f)).map(named);
  const unclear = [...known.unclear.filter((old) => !settled(old)), ...now];
  return { certain: known.certain || fields.some(takesResume), unclear: unclear.filter((f, i) => unclear.findIndex((g) => same(f, g)) === i) };
}

// Written in place: one cut short cannot be trusted, and so counts as seen.
export function saveUploads(root, applicationId, { certain, unclear }, now) {
  mkdirSync(proofDir(root, applicationId), { recursive: true });
  writeFileSync(join(proofDir(root, applicationId), NAME), JSON.stringify({ at: now, certain, unclear }), { flush: true });
}

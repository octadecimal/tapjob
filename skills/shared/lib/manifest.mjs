// The preparation manifest passed from preparing an application to submitting
// it. It holds digests and IDs, never values, credentials or codes.
import { isUuid, isTime, isObject } from './values.mjs';
import { ABOUT } from './about.mjs';
import { retryOf } from './store.mjs';
import { priorAttempt, employerReservation, historyCovered, RULED_OUT, toldApplied } from './history.mjs';
import { checkPermission, scopeApplies } from './answers.mjs';
import { resolveDemographic } from './demographics.mjs';
import { sha256 } from './digest.mjs';

export const MANIFEST_VERSION = 1;
export const SENSITIVE = /pass(word|code|phrase)|verification (code|link|url)|one[- ]time|\botp\b|\bssn\b|social security|government id|security (question|answer)|cookie|session|token|secret/i;

// Controls of a form that take the résumé, or may: one of unknown use counts.
// Preparing and submitting both ask this, of every control that was read.
const NAMES_RESUME = /resume|curriculum|vitae|lebenslauf| cv/;
const plain = (s) => ` ${String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')}`;
// One that only fills in the form, beside a real one, takes none: inspect.js marks it
// `autofill`.
export const takesResume = (f) => f.autofill !== true && (f.meaning === 'resume' || (f.type === 'file' && NAMES_RESUME.test(plain(f.label) + plain(f.key))));
// A hidden control that nobody has to look at: one that waits for an answer before
// it appears, a row that is only the pattern for a new one, or a trap or helper that only
// a robot or the page itself fills. inspect.js says so in
// `waits`, and in `untouched` whether it holds just what the site put there.
export const unusedHidden = (f) => f.visible === false && f.type !== 'file' && (f.waits === 'trap' || ((f.waits === 'row' || f.waits === 'answer')
  && (f.untouched === true || !(Boolean(f.value) || f.checked === true || f.hasValue === true))));
export const mayTakeResume = (f) => takesResume(f) || (f.type === 'file' && !f.meaning && f.autofill !== true);
// Whether a reading without such a control shows that the form takes no résumé:
// the whole form was there and nothing on the page speaks of one.
export const withoutResume = (page) => page.completeForm === true && page.mentionsResume === false;

const text = (v) => typeof v === 'string' && v !== '';
const hash = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const shape = (value, required, optional = {}) => isObject(value)
  && Object.keys(value).every((k) => Object.hasOwn(required, k) || Object.hasOwn(optional, k))
  && Object.entries(required).every(([k, ok]) => ok(value[k]))
  && Object.entries(optional).every(([k, ok]) => value[k] === undefined || ok(value[k]));
const listOf = (required, optional) => (v) => Array.isArray(v) && v.every((item) => shape(item, required, optional));

const SHAPE = {
  manifestVersion: (v) => v === MANIFEST_VERSION, profileId: isUuid, batchId: isUuid, jobId: isUuid, applicationId: isUuid,
  preparedAt: isTime, account: text, jurisdiction: (v) => typeof v === 'string', channel: (v) => v === 'web' || v === 'email',
  destination: text, postingUrl: text, postingTitle: (v) => typeof v === 'string',
  fields: listOf({ name: text, digest: hash }, { answerId: isUuid, about: (v) => ABOUT.includes(v) }),
  answers: listOf({ answerId: isUuid, digest: hash }),
  attachments: listOf({ kind: (v) => v === 'resume' || v === 'letter', path: text, digest: hash }),
  permissions: listOf({ kind: text, version: hash }),
};
// false: preparing read the whole form and found no résumé upload. A manifest
// that does not say, such as an older one, needs the upload.
// Every demographic question of the form and a digest of what it got, '' included.
// A manifest that does not say was made without that check.
const OPTIONAL = {
  resumeUpload: (v) => typeof v === 'boolean',
  demographics: listOf({ field: text, question: text, choices: (v) => Array.isArray(v) && v.every((one) => typeof one === 'string'), required: (v) => typeof v === 'boolean', digest: hash }, { boxes: (v) => v === true }),
};

// context: { store, now, fileDigests: { <path>: <sha256 of the file now> } }.
// Any error means prepare again. This does not check the writer or the lock.
export function validateManifest(manifest, { store, now, fileDigests }) {
  const errors = [];
  const fail = (code, message) => errors.push({ code, message });
  const result = () => ({ ok: errors.length === 0, errors });

  if (!shape(manifest, SHAPE, OPTIONAL)) fail('SHAPE', 'A field is missing, unknown or malformed.');
  if (Array.isArray(manifest?.fields) && manifest.fields.some((f) => SENSITIVE.test(f?.name))) fail('SENSITIVE', 'A field that holds a secret does not belong in a manifest.');
  if (errors.length) return result();

  const { profile } = store;
  if (manifest.profileId !== profile.profileId) fail('PROFILE', 'Prepared for another profile.');
  if (manifest.account !== profile.mailbox) fail('ACCOUNT', 'Prepared for another account.');

  const row = store.applications.find((a) => a.applicationId === manifest.applicationId);
  const job = row && store.jobs.find((j) => j.jobId === row.jobId);
  if (!row || row.jobId !== manifest.jobId) {
    fail('APPLICATION', 'No such application for this job.');
    return result();
  }
  if (row.state !== 'prepared') fail('STATE', 'The application is not in the prepared state.');
  if (row.blockers.length) fail('BLOCKED', 'The application has blockers.');

  const batch = profile[`batch/${row.batchId}`];
  const members = store.applications.filter((a) => a.batchId === row.batchId && retryOf(a) === null);
  if (manifest.batchId !== row.batchId || !batch?.ready || batch.cancelledAt || members.length !== batch.count) {
    fail('BATCH', 'The approved batch does not cover this application.');
  }
  if (!job.selected || job.dismissed) fail('SELECTION', 'The job is no longer selected.');
  // The approval is recorded on the first attempt of a retry chain.
  let first = row;
  while (retryOf(first)) first = store.applications.find((a) => a.applicationId === retryOf(first));
  const approved = first.evidence.find((e) => e.kind === 'approved');
  const sameRole = approved?.url === job.url && approved?.title === job.title && manifest.postingTitle === job.title;
  if (job.verification !== 'verified' || manifest.postingUrl !== job.url || !sameRole) fail('POSTING', 'The approved posting has changed or is not verified.');
  if (manifest.channel !== row.channel || manifest.destination !== row.destination) fail('DESTINATION', 'The destination has changed.');

  const answers = new Map(manifest.answers.map((a) => [a.answerId, a.digest]));
  const current = (id) => store.answers.find((a) => a.answerId === id)?.value;
  const use = { jurisdiction: manifest.jurisdiction, employerKey: job.employerKey, applicationId: row.applicationId };
  // Worked out again: an answer that was not used, or came later, counts too.
  const outcome = (one) => resolveDemographic(store.answers, { ...one, ...use });
  const otherwise = manifest.demographics
    ? manifest.demographics.some((one) => { const { status, value } = outcome(one); return status !== 'answered' || sha256(value) !== one.digest; })
    : manifest.channel === 'web' && store.answers.some((a) => a.scope.field.startsWith('demographics'));
  const outOfScope = row.answerIds.some((id) => !scopeApplies(store.answers.find((a) => a.answerId === id).scope, use));
  const sameSet = answers.size === new Set(row.answerIds).size && row.answerIds.every((id) => answers.has(id));
  if (!sameSet || outOfScope || otherwise || [...answers].some(([id, digest]) => !current(id) || sha256(current(id)) !== digest)
    || manifest.fields.some((f) => f.answerId && !answers.has(f.answerId))) {
    fail('ANSWERS', 'The answers have changed.');
  }

  const resumes = manifest.attachments.filter((a) => a.kind === 'resume');
  if (resumes.length !== 1 || resumes[0].digest !== profile.resumeDigest) fail('RESUME', 'The résumé is not the selected one.');
  else if (manifest.resumeUpload === false && manifest.channel !== 'web') fail('RESUME', 'An email always attaches the résumé.');
  else if (manifest.attachments.some((a) => fileDigests[a.path] !== a.digest)) fail('ATTACHMENT', 'A file is missing or has changed.');

  const needed = [];
  if (manifest.channel === 'email') needed.push('emailApplication');
  if (manifest.attachments.some((a) => a.kind === 'letter')) needed.push('coverLetter');
  const listed = new Set(manifest.permissions.map((p) => p.kind));
  const stale = manifest.permissions.some(({ kind, version }) => checkPermission(profile, kind, { now, jurisdiction: manifest.jurisdiction, recipient: job.employerKey }).version !== version);
  if (stale || needed.some((kind) => !listed.has(kind))) fail('PERMISSION', 'A permission is missing or has changed.');

  const ignore = [row.applicationId];
  if (!historyCovered(profile) || priorAttempt(store, job, { ignore }) || employerReservation(store, job, { now, ignore }).reserved || toldApplied(store, job).length) {
    fail('HISTORY', RULED_OUT);
  }
  return result();
}

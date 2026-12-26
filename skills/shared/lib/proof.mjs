// Local evidence for one application, in proof/<applicationId>/ of the data
// project. Everything in claim/ but shown.json is written once, and none is cleared.
//
//   claim/                the claim: creating this folder is exclusive
//     begun.json          who claimed it, for which manifest
//     decision.json       written once, before acting: "dispatch" or "abort"
//     outcome.json        the first result recorded
//     closed.json         the Sheet was read back with that result
//     shown.json          the last dispute printed for the person, by its time
//   pending-attempt.json  the identity the Sheet's submitting row must match
//   both-shown.json       the two attempts last printed for the person, by digest
//   resume-upload.json    what readings of the form showed, see resume-upload.mjs
//   uploads.json          the files given to the form, see uploads.mjs
//   manifest.json         the last complete preparation, with email.json and letter.*
//   report.txt            how that preparation filled each field
//   used.json             the saved answers in it: [{ question, answer, same }]
//   confirmation.txt      what the site or mailbox showed
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestOf } from './digest.mjs';
import { isUuid, isObject } from './values.mjs';

export const proofDir = (root, applicationId) => {
  if (!isUuid(applicationId)) throw new Error('Not an application ID.');
  return join(root, 'proof', applicationId);
};
// Whether writes under proof/<applicationId>/ stay there: no folder or file on
// the way may be a link or junction.
export const USED = 'used.json';
const REPLACED = ['letter.txt', 'letter.pdf', 'manifest.json', 'email.json', 'report.txt', USED, 'resume-upload.json', 'uploads.json', 'both-shown.json'];
export const LINKED = 'The proof folder is a link to somewhere else.';
export function contained(root, applicationId) {
  const real = realpathSync(root);
  const folders = ['proof', join('proof', applicationId)];
  const files = REPLACED.flatMap((name) => [name, `${name}.tmp`]);
  return [...folders, ...files.map((name) => join(folders[1], name))].every((part) => {
    const stat = lstatSync(join(root, part), { throwIfNoEntry: false });
    if (!stat) return true;
    return !stat.isSymbolicLink() && (!folders.includes(part) || (stat.isDirectory() && realpathSync(join(root, part)) === join(real, part)));
  });
}

const places = (root, applicationId) => {
  const dir = proofDir(root, applicationId);
  const claim = join(dir, 'claim');
  return {
    dir, claim, pending: join(dir, 'pending-attempt.json'), confirmation: join(dir, 'confirmation.txt'), bothShown: join(dir, 'both-shown.json'),
    begun: join(claim, 'begun.json'), decision: join(claim, 'decision.json'), outcome: join(claim, 'outcome.json'), closed: join(claim, 'closed.json'), shown: join(claim, 'shown.json'),
  };
};

export const DAMAGED = Object.freeze({ damaged: true });

// null: no such file. DAMAGED: it exists and cannot be trusted.
export function readMarker(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return DAMAGED;
  }
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : DAMAGED;
  } catch {
    return DAMAGED;
  }
}

export function readProof(root, applicationId) {
  const at = places(root, applicationId);
  const proof = { applicationId, claimed: existsSync(at.claim) };
  for (const name of ['begun', 'pending', 'decision', 'outcome', 'closed', 'shown', 'bothShown']) proof[name] = readMarker(at[name]);
  proof.exists = proof.claimed || proof.pending !== null;
  proof.open = proof.exists && (proof.closed === null || proof.closed === DAMAGED);
  // Any decision that is not clearly an abort may have been a dispatch.
  proof.mayHaveActed = proof.decision !== null && proof.decision.kind !== 'abort';
  return proof;
}

// The saved answers that went into an application, and the file that says how each field
// was filled, if there is one. null: this machine has no record of it.
export function readUsed(root, applicationId) {
  try {
    if (!contained(root, applicationId)) return null;
    const { dir } = places(root, applicationId);
    const used = JSON.parse(readFileSync(join(dir, USED), 'utf8'));
    if (!Array.isArray(used) || !used.every((one) => isObject(one) && typeof one.question === 'string' && typeof one.answer === 'string')) return null;
    const file = join(dir, 'report.txt');
    return { used, file: existsSync(file) ? file : null };
  } catch {
    return null;
  }
}

// Whether this is the manifest preparing left here last. A new preparation
// removes it first, so an older copy is not submitted.
export function savedManifest(root, id) {
  if (typeof root !== 'string' || !isUuid(id) || !existsSync(root) || !contained(root, id)) return undefined;
  const saved = readMarker(join(proofDir(root, id), 'manifest.json'));
  return saved === null || saved === DAMAGED || saved.applicationId !== id ? undefined : saved;
}
export function currentManifest(root, manifest) {
  const id = manifest?.applicationId;
  if (!isUuid(id) || !contained(root, id)) return false;
  const saved = readMarker(join(proofDir(root, id), 'manifest.json'));
  return saved !== null && saved !== DAMAGED && digestOf(saved) === digestOf(manifest);
}

// Every application on this machine with a claim or a pending attempt.
export function scanProof(root) {
  let names;
  try {
    names = readdirSync(join(root, 'proof'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return names.filter(isUuid).map((id) => readProof(root, id)).filter((proof) => proof.exists);
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

// False when the marker already exists. Any other failure throws, and a throw
// always means: do not act.
function writeOnce(path, value) {
  try {
    writeFileSync(path, json(value), { flag: 'wx', flush: true });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

export function claim(root, applicationId, begun) {
  const at = places(root, applicationId);
  mkdirSync(at.dir, { recursive: true });
  try {
    mkdirSync(at.claim);
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  return writeOnce(at.begun, begun);
}

// Complete or absent, never half written. The claim makes this caller the only one.
export function writePending(root, applicationId, pending) {
  const at = places(root, applicationId);
  if (existsSync(at.pending)) return false;
  const draft = join(at.claim, 'pending.tmp');
  writeFileSync(draft, json(pending), { flag: 'wx', flush: true });
  renameSync(draft, at.pending);
  return true;
}

export const decide = (root, id, decision) => writeOnce(places(root, id).decision, decision);
export const writeOutcome = (root, id, outcome) => writeOnce(places(root, id).outcome, outcome);

// Only after the Sheet was read back. A half-written close is written again.
export function closeClaim(root, applicationId, closed) {
  const at = places(root, applicationId);
  mkdirSync(at.claim, { recursive: true });
  if (!writeOnce(at.closed, closed) && readMarker(at.closed) === DAMAGED) writeFileSync(at.closed, json(closed), { flush: true });
}

// Half written counts as not shown, so the dispute is printed again.
export function writeShown(root, applicationId, shown) {
  const at = places(root, applicationId);
  mkdirSync(at.claim, { recursive: true });
  writeFileSync(at.shown, json(shown), { flush: true });
}

// Beside the claim, not in it: an attempt made elsewhere has no claim here.
export function writeBothShown(root, applicationId, shown) {
  const at = places(root, applicationId);
  mkdirSync(at.dir, { recursive: true });
  writeFileSync(at.bothShown, json(shown), { flush: true });
}

export function writeConfirmation(root, applicationId, text) {
  // Links can carry verification or session codes.
  const plain = String(text).replace(/\bhttps?:\/\/\S+/gi, '[link removed]').slice(0, 4000);
  writeFileSync(places(root, applicationId).confirmation, `${plain}\n`, { flush: true });
}

// Local evidence for one application, in proof/<applicationId>/ of the data
// project. Every marker but the two shown ones is written once, and none is cleared.
//
//   claim/                the claim: creating this folder is exclusive
//     begun.json          who claimed it, for which manifest
//     decision.json       written once, before acting: "dispatch" or "abort"
//     outcome.json        the first result recorded
//     closed.json         the Sheet was read back with that result
//     shown.json          the last dispute printed for the person, by its time
//   pending-attempt.json  the identity the Sheet's submitting row must match
//   both-shown.json       the two attempts last printed for the person, by digest
//   confirmation.txt      what the site or mailbox showed
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUuid, isObject } from './values.mjs';

export const proofDir = (root, applicationId) => {
  if (!isUuid(applicationId)) throw new Error('Not an application ID.');
  return join(root, 'proof', applicationId);
};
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
function readMarker(path) {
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

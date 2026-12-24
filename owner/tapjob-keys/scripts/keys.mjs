#!/usr/bin/env node
// Owner-only administration of Tapjob's read-only deploy keys, through the owner's own gh session.
// Every command first proves who is signed in. It only ever handles public keys.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const OWNER = 'octadecimal';
const REPO = `${OWNER}/tapjob`;
const KEYS = `repos/${REPO}/keys`;
const LABEL = /^tapjob:[a-z0-9][a-z0-9-]{0,30}:[a-z0-9][a-z0-9-]{0,30}$/;

class KeyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => {
  throw new KeyError(code, message);
};

const fingerprintOf = (base64) =>
  `SHA256:${createHash('sha256').update(Buffer.from(base64, 'base64')).digest('base64').replace(/=+$/, '')}`;

// Messages here never repeat the input, which could be private material.
export function parsePublicKey(text) {
  const line = String(text).trim();
  if (line.includes('PRIVATE KEY')) fail('public-key', 'That is private material. Give only the .pub file.');
  const [type, base64] = line.split(/[ \t]+/);
  const blob = Buffer.from(base64 ?? '', 'base64');
  const head = Buffer.from('\0\0\0\x0bssh-ed25519\0\0\0\x20', 'latin1');
  const valid =
    !/[\r\n]/.test(line) &&
    type === 'ssh-ed25519' &&
    blob.toString('base64') === base64 &&
    blob.length === head.length + 32 &&
    blob.subarray(0, head.length).equals(head);
  if (!valid) fail('public-key', 'Expected exactly one ssh-ed25519 public key line.');
  return { key: `${type} ${base64}`, fingerprint: fingerprintOf(base64) };
}

export function readPublicKey(file) {
  if (!file?.endsWith('.pub')) fail('public-key', 'Give the path of a .pub file.');
  if (fs.statSync(file).size > 1024) fail('public-key', 'That file is too large to be an ed25519 public key.');
  return fs.readFileSync(file, 'utf8').trim();
}

function runGh(args, input) {
  const result = spawnSync('gh', args, { input, encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw new Error(`gh gave no response: ${result.error.code}`);
  return result.stdout;
}

// gh --include prints the status line and headers before the body, for failures too.
export function ghApi(run = runGh) {
  return async (method, route, body) => {
    const args = ['api', '--hostname', 'github.com', '--include', '--method', method, route];
    if (body) args.push('--input', '-');
    const output = run(args, body && JSON.stringify(body));
    const status = Number(output.match(/^HTTP\/[\d.]+ (\d{3})/)?.[1]);
    if (!status) throw new Error(`gh gave no response to ${method} ${route}.`);
    const payload = output.split(/\r?\n\r?\n/).slice(1).join('\n\n').trim();
    return { status, body: payload ? JSON.parse(payload) : null };
  };
}

// An answer, or null when the request may or may not have been carried out.
async function attempt(api, method, route, body) {
  try {
    const response = await api(method, route, body);
    return response.status >= 500 ? null : response;
  } catch {
    return null;
  }
}

async function get(api, route) {
  const response = await attempt(api, 'GET', route);
  if (response?.status !== 200) fail('unavailable', `Could not read ${route}. Nothing further was done.`);
  return response.body;
}

export async function assertOwner(api) {
  const user = await get(api, 'user');
  const repo = await get(api, `repos/${REPO}`);
  if (
    user.login !== OWNER ||
    repo.full_name !== REPO ||
    repo.owner?.login !== OWNER ||
    repo.private !== true ||
    repo.permissions?.admin !== true
  ) {
    fail('not-owner', `This needs ${OWNER}'s own session with admin rights on the private repository ${REPO}.`);
  }
}

const row = ({ id, title, key, read_only: readOnly }) => ({
  id,
  label: title,
  fingerprint: fingerprintOf(key.split(' ')[1]),
  access: readOnly === true ? 'read-only' : 'write',
});

async function allKeys(api) {
  const rows = [];
  for (let page = 1; ; page++) {
    const batch = await get(api, `${KEYS}?per_page=100&page=${page}`);
    rows.push(...batch.map(row));
    if (batch.length < 100) return rows;
  }
}

export async function listKeys(api) {
  await assertOwner(api);
  return allKeys(api);
}

function request({ publicKey, label, fingerprint }) {
  const parsed = parsePublicKey(publicKey);
  if (!LABEL.test(label ?? '')) fail('label', 'Use the label tapjob:<person>:<device>, lower case.');
  if (fingerprint !== parsed.fingerprint) {
    fail('fingerprint', 'The fingerprint you verified on the device does not match this public key.');
  }
  return { ...parsed, label };
}

const writeAccess = (found) =>
  fail('write-access', `Key ${found.id} (${found.label}) has write access. Remove it in the repository settings.`);

// The one key that already is this device's, or null. Anything that half matches stops the run.
function existing(rows, wanted) {
  const matches = rows.filter((key) => key.label === wanted.label || key.fingerprint === wanted.fingerprint);
  if (!matches.length) return null;
  const [found] = matches;
  if (matches.length > 1 || found.label !== wanted.label || found.fingerprint !== wanted.fingerprint) {
    fail('collision', `That label or key is already used by ID ${matches.map((key) => key.id).join(', ')}.`);
  }
  if (found.access !== 'read-only') writeAccess(found);
  return found;
}

async function readBack(api, id, wanted, status) {
  const found = row(await get(api, `${KEYS}/${id}`));
  if (found.label !== wanted.label || found.fingerprint !== wanted.fingerprint) {
    fail('mismatch', `Key ${id} does not read back as the key that was verified.`);
  }
  if (found.access !== 'read-only') writeAccess(found);
  return { status, ...found };
}

export async function addKey(api, input) {
  await assertOwner(api);
  const wanted = request(input);
  const before = existing(await allKeys(api), wanted);
  if (before) return readBack(api, before.id, wanted, 'already-registered');

  const response = await attempt(api, 'POST', KEYS, { title: wanted.label, key: wanted.key, read_only: true });
  if (response?.status === 201) return readBack(api, response.body.id, wanted, 'registered');
  if (response && response.status >= 400) {
    fail('refused', `GitHub refused the key (${response.status}). Do not retry or use the browser.`);
  }
  let after;
  try {
    after = await allKeys(api);
  } catch {
    fail('uncertain', 'The result of the write is unknown and the keys cannot be listed. Do not retry yet.');
  }
  const made = existing(after, wanted);
  if (made) return readBack(api, made.id, wanted, 'registered');
  return { status: 'not-registered', browserFallback: true };
}

export async function confirmKey(api, input) {
  await assertOwner(api);
  const wanted = request(input);
  const found = existing(await allKeys(api), wanted);
  if (!found) fail('not-found', 'That key is not registered.');
  return readBack(api, found.id, wanted, 'registered');
}

export async function revokeKey(api, { label, id, fingerprint }) {
  await assertOwner(api);
  if (!LABEL.test(label ?? '')) fail('label', 'Use the label tapjob:<person>:<device>, lower case.');
  const matches = (await allKeys(api)).filter((key) => key.label === label);
  if (!matches.length) fail('not-found', 'No key has that label.');
  if (matches.length > 1) fail('collision', `More than one key has that label: ${matches.map((key) => key.id).join(', ')}.`);
  const [found] = matches;
  if (found.id !== Number(id) || found.fingerprint !== fingerprint) {
    fail('mismatch', 'The ID and fingerprint given do not match that device. Nothing was removed.');
  }
  if (found.access !== 'read-only') writeAccess(found);

  await attempt(api, 'DELETE', `${KEYS}/${found.id}`);
  let after;
  try {
    after = await allKeys(api);
  } catch {
    fail('uncertain', 'The removal was sent but the keys cannot be listed. List them before doing anything else.');
  }
  if (after.some((key) => key.id === found.id || key.fingerprint === fingerprint)) {
    fail('not-revoked', `Key ${found.id} is still registered.`);
  }
  return { status: 'revoked', id: found.id, label, fingerprint };
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      pubkey: { type: 'string' },
      label: { type: 'string' },
      fingerprint: { type: 'string' },
      id: { type: 'string' },
    },
  });
  const [command] = positionals;
  const api = ghApi();
  const register = () => ({ ...values, publicKey: readPublicKey(values.pubkey) });
  const run = {
    list: () => listKeys(api),
    add: () => addKey(api, register()),
    confirm: () => confirmKey(api, register()),
    revoke: () => revokeKey(api, values),
  }[command];
  if (!run || positionals.length !== 1) fail('usage', 'Use list, add, confirm or revoke.');
  console.log(JSON.stringify(await run(), null, 2));
}

// The skill folder is usually reached through a junction, so compare real paths.
const isScript = (file) => fs.realpathSync.native(file) === fs.realpathSync.native(fileURLToPath(import.meta.url));

if (process.argv[1] && fs.existsSync(process.argv[1]) && isScript(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`tapjob-keys: ${error.message}`);
    process.exitCode = 1;
  });
}

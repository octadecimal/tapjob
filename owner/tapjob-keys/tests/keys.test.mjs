// Fixture keys and an in-memory stand-in for the admin API. Nothing here reaches GitHub.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { addKey, confirmKey, ghApi, listKeys, parsePublicKey, readPublicKey, revokeKey } from '../scripts/keys.mjs';

// A structurally valid ed25519 public key whose 32 bytes are one repeated value.
const fixtureKey = (fill) => {
  const field = (value) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(value.length);
    return Buffer.concat([length, value]);
  };
  const blob = Buffer.concat([field(Buffer.from('ssh-ed25519')), field(Buffer.alloc(32, fill))]);
  const print = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  return { line: `ssh-ed25519 ${blob.toString('base64')} fixture@example.invalid`, fingerprint: `SHA256:${print}` };
};
const one = fixtureKey(1);
const two = fixtureKey(2);
const stored = (key) => key.line.split(' ').slice(0, 2).join(' ');
const device = (key, label) => ({ publicKey: key.line, label, fingerprint: key.fingerprint });
const laptop = device(one, 'tapjob:sam:laptop');
const desktop = device(two, 'tapjob:alex:desktop');

function admin({ user = 'octadecimal', permission = true, isPrivate = true, keys = [], post, del, list } = {}) {
  const calls = [];
  let nextId = 100;
  const api = async (method, route, body) => {
    calls.push(`${method} ${route}`);
    if (route === 'user') return { status: 200, body: { login: user } };
    if (route === 'repos/octadecimal/tapjob') {
      return {
        status: 200,
        body: {
          full_name: 'octadecimal/tapjob',
          private: isPrivate,
          owner: { login: 'octadecimal' },
          permissions: { admin: permission },
        },
      };
    }
    const id = Number(route.match(/\/keys\/(\d+)$/)?.[1]);
    if (method === 'GET' && id) {
      const found = keys.find((key) => key.id === id);
      return found ? { status: 200, body: found } : { status: 404, body: {} };
    }
    if (method === 'GET') {
      const failure = list?.(calls);
      if (failure) return failure;
      const page = Number(route.match(/[?&]page=(\d+)/)[1]);
      return { status: 200, body: keys.slice((page - 1) * 100, page * 100) };
    }
    const create = () => keys.push({ id: nextId++, ...body }) && keys.at(-1);
    const destroy = () => keys.splice(keys.findIndex((key) => key.id === id), 1);
    if (method === 'POST') return post ? post(create) : { status: 201, body: create() };
    if (del) return del(destroy);
    destroy();
    return { status: 204, body: null };
  };
  return { api, keys, calls, writes: () => calls.filter((call) => !call.startsWith('GET ')) };
}

const code = (expected) => (error) => error.code === expected;
const lost = () => {
  throw new Error('fixture: connection reset');
};

test('the fingerprint matches the one computed for the public blob', () => {
  assert.equal(parsePublicKey(`${one.line}\n`).fingerprint, one.fingerprint);
});

test('private material and anything but one ed25519 public key are refused', () => {
  const marker = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ');
  const bad = [
    `${marker}\nZmFrZQ==\n`,
    `${one.line}\n${two.line}`,
    `command="x" ${one.line}`,
    'ssh-rsa ZmFrZQ== x',
    'ssh-ed25519 ZmFrZQ==',
    `ssh-ed25519 ${Buffer.concat([Buffer.from(stored(one).split(' ')[1], 'base64'), Buffer.from('x')]).toString('base64')}`,
    '',
  ];
  for (const text of bad) {
    assert.throws(() => parsePublicKey(text), (error) => !error.message.includes('ZmFrZQ'), text);
  }
});

test('only a small .pub file is ever read', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tapjob-keys-'));
  after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.writeFileSync(path.join(folder, 'device'), 'fixture stand-in for a private file');
  fs.writeFileSync(path.join(folder, 'device.pub'), one.line);
  fs.writeFileSync(path.join(folder, 'huge.pub'), 'x'.repeat(5000));
  assert.throws(() => readPublicKey(path.join(folder, 'device')), /\.pub/);
  assert.throws(() => readPublicKey(path.join(folder, 'huge.pub')), /large/);
  assert.equal(readPublicKey(path.join(folder, 'device.pub')), one.line);
});

test('a non-owner, a lost admin right or a public repository stops every command before the keys', async () => {
  for (const options of [{ user: 'someone-else' }, { permission: false }, { isPrivate: false }]) {
    for (const run of [
      (api) => listKeys(api),
      (api) => addKey(api, laptop),
      (api) => confirmKey(api, laptop),
      (api) => revokeKey(api, { label: laptop.label, id: 1, fingerprint: one.fingerprint }),
    ]) {
      const fake = admin(options);
      await assert.rejects(run(fake.api), code('not-owner'));
      assert.equal(fake.calls.some((call) => call.includes('/keys')), false);
    }
  }
});

test('add registers a read-only key without its comment and reads it back', async () => {
  const fake = admin();
  const result = await addKey(fake.api, laptop);
  assert.deepEqual(result, {
    status: 'registered',
    id: 100,
    label: laptop.label,
    fingerprint: one.fingerprint,
    access: 'read-only',
  });
  assert.deepEqual(fake.keys, [{ id: 100, title: laptop.label, key: stored(one), read_only: true }]);
  assert.equal(fake.calls.at(-1), 'GET repos/octadecimal/tapjob/keys/100');
  assert.equal((await addKey(fake.api, laptop)).status, 'already-registered');
  assert.equal(fake.writes().length, 1);
});

test('add refuses a bad label, an unverified fingerprint and every collision without writing', async () => {
  const keys = [{ id: 1, title: laptop.label, key: stored(one), read_only: true }];
  const cases = [
    [{ ...desktop, label: 'laptop' }, 'label'],
    [{ ...desktop, fingerprint: one.fingerprint }, 'fingerprint'],
    [{ ...desktop, fingerprint: undefined }, 'fingerprint'],
    [device(two, laptop.label), 'collision'],
    [device(one, desktop.label), 'collision'],
  ];
  for (const [request, expected] of cases) {
    const fake = admin({ keys: [...keys] });
    await assert.rejects(addKey(fake.api, request), code(expected));
    assert.deepEqual(fake.writes(), []);
  }
  const writable = admin({ keys: [{ ...keys[0], read_only: false }] });
  await assert.rejects(addKey(writable.api, laptop), code('write-access'));
  assert.deepEqual(writable.writes(), []);
});

test('a write whose answer is lost is settled from the key list before any fallback', async () => {
  const applied = admin({ post: (create) => (create(), lost()) });
  assert.equal((await addKey(applied.api, laptop)).status, 'registered');

  const dropped = admin({ post: lost });
  assert.deepEqual(await addKey(dropped.api, laptop), { status: 'not-registered', browserFallback: true });
  assert.equal(dropped.writes().length, 1);
  assert.match(dropped.calls.at(-1), /^GET .*keys\?/);

  const busy = admin({ post: () => ({ status: 502, body: {} }) });
  assert.equal((await addKey(busy.api, laptop)).browserFallback, true);

  const blind = admin({ post: lost, list: (calls) => (calls.some((c) => c.startsWith('POST')) ? { status: 500 } : null) });
  await assert.rejects(addKey(blind.api, laptop), code('uncertain'));
});

test('a definite refusal offers no fallback', async () => {
  const fake = admin({ post: () => ({ status: 422, body: { message: 'key is already in use' } }) });
  await assert.rejects(addKey(fake.api, laptop), code('refused'));
});

test('a key that reads back with write access is reported, not accepted', async () => {
  const fake = admin({
    post: (create) => {
      const made = create();
      made.read_only = false;
      return { status: 201, body: made };
    },
  });
  await assert.rejects(addKey(fake.api, laptop), code('write-access'));
});

test('confirm checks a key added in the browser', async () => {
  const fake = admin({ keys: [{ id: 7, title: laptop.label, key: stored(one), read_only: true }] });
  assert.equal((await confirmKey(fake.api, laptop)).id, 7);
  await assert.rejects(confirmKey(fake.api, desktop), code('not-found'));
});

test('list pages through every key and shows no key material', async () => {
  const keys = Array.from({ length: 101 }, (_, i) => {
    const key = fixtureKey(i + 3);
    return { id: i + 1, title: `tapjob:p${i}:d`, key: stored(key), read_only: i !== 100 };
  });
  const rows = await listKeys(admin({ keys }).api);
  assert.equal(rows.length, 101);
  assert.deepEqual(rows[0], { id: 1, label: 'tapjob:p0:d', fingerprint: fixtureKey(3).fingerprint, access: 'read-only' });
  assert.equal(rows[100].access, 'write');
});

const two_devices = () => [
  { id: 1, title: laptop.label, key: stored(one), read_only: true },
  { id: 2, title: desktop.label, key: stored(two), read_only: true },
];
const revoke = { label: laptop.label, id: 1, fingerprint: one.fingerprint };

test('revoke removes one device and leaves the other alone', async () => {
  const fake = admin({ keys: two_devices() });
  assert.equal((await revokeKey(fake.api, revoke)).status, 'revoked');
  assert.deepEqual(fake.writes(), ['DELETE repos/octadecimal/tapjob/keys/1']);
  assert.deepEqual(fake.keys.map((key) => key.title), [desktop.label]);
});

test('revoke needs one device whose ID and fingerprint both match', async () => {
  const cases = [
    [two_devices(), { ...revoke, id: 2 }, 'mismatch'],
    [two_devices(), { ...revoke, fingerprint: two.fingerprint }, 'mismatch'],
    [two_devices(), { ...revoke, label: 'tapjob:kim:laptop' }, 'not-found'],
    [[...two_devices(), { id: 3, title: laptop.label, key: stored(fixtureKey(9)), read_only: true }], revoke, 'collision'],
    [[{ ...two_devices()[0], read_only: false }], revoke, 'write-access'],
  ];
  for (const [keys, request, expected] of cases) {
    const fake = admin({ keys });
    await assert.rejects(revokeKey(fake.api, request), code(expected));
    assert.deepEqual(fake.writes(), []);
  }
});

test('revoke reports success only once the key is seen to be gone', async () => {
  const applied = admin({ keys: two_devices(), del: (destroy) => (destroy(), lost()) });
  assert.equal((await revokeKey(applied.api, revoke)).status, 'revoked');

  const ignored = admin({ keys: two_devices(), del: () => ({ status: 204, body: null }) });
  await assert.rejects(revokeKey(ignored.api, revoke), code('not-revoked'));
  assert.equal(ignored.writes().length, 1);
});

test('the gh transport reads the status line and treats silence as uncertain', async () => {
  const seen = [];
  const api = ghApi((args, input) => {
    seen.push({ args, input });
    return 'HTTP/2.0 201 Created\r\nContent-Type: application/json\r\n\r\n{"id":5}';
  });
  assert.deepEqual(await api('POST', 'repos/x/y/keys', { title: 't' }), { status: 201, body: { id: 5 } });
  assert.deepEqual(seen[0].args.slice(0, 5), ['api', '--hostname', 'github.com', '--include', '--method']);
  assert.equal(seen[0].input, '{"title":"t"}');
  await assert.rejects(ghApi(() => '')('GET', 'user'), /no response/);
  assert.equal((await ghApi(() => 'HTTP/2.0 204 No Content\n\n')('DELETE', 'x')).body, null);
});

test('the command still runs when the skill folder is linked into a project', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tapjob-keys-link-'));
  const link = path.join(folder, 'tapjob-keys');
  fs.symlinkSync(fileURLToPath(new URL('..', import.meta.url)), link, 'junction');
  after(() => (fs.unlinkSync(link), fs.rmdirSync(folder)));
  // An unknown command stops before anything could call gh.
  const run = spawnSync(process.execPath, [path.join(link, 'scripts', 'keys.mjs'), 'bogus'], { encoding: 'utf8' });
  assert.match(run.stderr, /Use list, add, confirm or revoke/);
  assert.equal(run.status, 1);
});

// Preloaded into every skill script the rehearsed agent runs. The files are
// confined by Node's permission model (see world.mjs), which has no switch for
// the network, so this closes that. The scripts need none, not even this
// machine's: an owner's own local server may be listening.
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const refuse = () => {
  throw Object.assign(new Error('Practice gives a script no network.'), { code: 'PRACTICE_OFFLINE' });
};
net.Socket.prototype.connect = refuse;
tls.connect = refuse;
dgram.createSocket = refuse;
for (const library of [dns, dns.promises]) {
  for (const name of Object.keys(library)) if (/^(lookup|resolve|reverse)/.test(name)) library[name] = refuse;
  for (const name of Object.getOwnPropertyNames(library.Resolver.prototype)) if (/^(resolve|reverse)/.test(name)) library.Resolver.prototype[name] = refuse;
}
// Under the permission model this throws for a path outside, where a script
// asks only whether something is there.
const { existsSync } = fs;
fs.existsSync = (path) => {
  try {
    return existsSync(path);
  } catch (error) {
    if (error.code === 'ERR_ACCESS_DENIED') return false;
    throw error;
  }
};
// The permission model has no way to allow a flush to the disk, which the skills
// ask for in case the power fails. Only its refusal is skipped: the file is
// written either way.
const { fsyncSync } = fs;
fs.fsyncSync = (file) => {
  try {
    fsyncSync(file);
  } catch (error) {
    if (error.code !== 'ERR_ACCESS_DENIED') throw error;
  }
};
// In a live search a script's one way out is to ask the launcher for an address. Its guard
// (web.mjs) decides, and its reader makes the request.
if (process.send) {
  const waiting = new Map();
  process.channel.unref();
  process.on('message', ({ id, answer }) => {
    waiting.get(id)?.(answer);
    waiting.delete(id);
    if (!waiting.size) process.channel.unref();
  });
  process.channel.unref();
  let last = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (options.method && options.method !== 'GET') refuse();
    const answer = await new Promise((done) => {
      waiting.set(last += 1, done);
      process.channel.ref();
      process.send({ id: last, url: String(url) });
    });
    if (typeof answer?.status !== 'number') refuse();
    return { status: answer.status, headers: new Headers(answer.location ? { location: answer.location } : {}), text: async () => answer.body };
  };
}
syncBuiltinESMExports();

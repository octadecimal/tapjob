// Preloaded into the rehearsal and every script it starts: this process may
// open connections to this machine only.
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
const refuse = () => {
  throw Object.assign(new Error('Practice refuses every destination but this machine.'), { code: 'PRACTICE_OFFLINE' });
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === 'object' ? first.path ? 'pipe' : first.host ?? 'localhost' : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (host !== 'pipe' && !LOCAL.has(host)) refuse();
  return connect.apply(this, args);
};
tls.connect = refuse;
dgram.createSocket = refuse;

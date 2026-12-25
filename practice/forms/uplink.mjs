// The only process of a trial that connects to other machines: a proxy for the
// browser, reached through browser.mjs. It is killed at the cut, and it ends by
// itself when the program that started it does.
//
//   node practice/forms/uplink.mjs '{"open": true, "local": []}'
//
// open: public addresses may be reached, on ports 80 and 443. local: the
// 'host:port' names of this machine that may be. Nothing else ever is.
import { lookup } from 'node:dns/promises';
import { createServer, request as forward } from 'node:http';
import net, { BlockList } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PRIVATE = new BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) PRIVATE.addSubnet(address, bits, 'ipv4');
// Not ::/8, which would hold every IPv4 address too.
for (const [address, bits] of [['::', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(address, bits, 'ipv6');
export const isPrivate = (address) => PRIVATE.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4');

// The address to connect to, or null for one that is not public.
async function publicAddress(host) {
  const found = await lookup(host.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
  if (!found.length || found.some(({ address }) => isPrivate(address))) return null;
  return (found.find((a) => a.family === 4) ?? found[0]).address;
}

function serve({ local, open }) {
  const route = async (host, port) => {
    if (local.includes(`${host}:${port}`)) return '127.0.0.1';
    return open && [80, 443].includes(Number(port)) ? publicAddress(host) : null;
  };
  const server = createServer(async (request, response) => {
    const url = URL.canParse(request.url) ? new URL(request.url) : null;
    const host = url?.protocol === 'http:' ? await route(url.hostname, url.port || 80) : null;
    if (!host) return void request.socket.destroy();
    const { 'proxy-connection': _, ...headers } = request.headers;
    const onward = forward({ host, port: url.port || 80, method: request.method, path: `${url.pathname}${url.search}`, headers, agent: false }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      answer.pipe(response);
    });
    onward.on('error', () => response.destroy());
    request.pipe(onward);
  });
  // https and web sockets.
  server.on('connect', async (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    const [, name, port] = /^(.*):(\d+)$/.exec(request.url) ?? [];
    const host = name && await route(name, port);
    if (!host || socket.destroyed) return void socket.destroy();
    const onward = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      onward.write(head);
      onward.pipe(socket);
      socket.pipe(onward);
    });
    onward.on('error', () => onward.destroy());
    onward.on('close', () => socket.destroy());
    socket.on('close', () => onward.destroy());
  });
  server.on('clientError', (_, socket) => socket.destroy());
  server.listen(0, '127.0.0.1', () => console.log(server.address().port));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdin.resume().on('end', () => process.exit()).on('error', () => process.exit());
  serve(JSON.parse(process.argv[2]));
}

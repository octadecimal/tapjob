// The one MCP server the rehearsed agent is given: newline-delimited JSON-RPC
// on standard input and output. It holds nothing itself and passes every call
// to the launcher's world (world.mjs) over loopback. TAPJOB_WORLD_SERVER makes it stand
// for one of Claude's own Google connectors instead (--google practice).
import { createInterface } from 'node:readline';

const { TAPJOB_WORLD_URL: url, TAPJOB_WORLD_TOKEN: token, TAPJOB_WORLD_SERVER: server } = process.env;
const ask = async (path, given = {}) => {
  const body = { ...given, ...(server && { server }) };
  const response = await fetch(`${url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error('The practice world did not answer.');
  return response.json();
};
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

const methods = {
  initialize: async ({ protocolVersion } = {}) => {
    const { instructions } = await ask('/tools');
    return { protocolVersion: protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'practice', version: '1.0.0' }, ...(instructions ? { instructions } : {}) };
  },
  ping: () => ({}),
  // The scripts' answers may be long, and this session has no shell to page through them.
  'tools/list': async () => ({ tools: (await ask('/tools')).tools.map((tool) => (server ? tool : { ...tool, _meta: { 'anthropic/maxResultSizeChars': 400000 } })) }),
  'tools/call': async ({ name, arguments: input }) => {
    const { result, text, error } = await ask('/call', { name, input });
    return { content: [{ type: 'text', text: error ?? text ?? JSON.stringify(result) }], isError: error !== undefined };
  },
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (id === undefined) return;
  if (!Object.hasOwn(methods, method)) return void send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
  try {
    send({ id, result: await methods[method](params) });
  } catch (error) {
    send({ id, error: { code: -32603, message: error.message } });
  }
});

/**
 * Test-only preload for the rehearsal API process (`node --import`). It records,
 * from inside the server, which authenticated reads returned which record at
 * which revision. The application is unchanged. Credentials are written only as
 * SHA-256 digests (the form the database already stores), never raw.
 *
 * Node runs this file directly, so it uses erasable TypeScript only.
 */
import { createHash } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';

const tracePath = process.env.TAPJOB_REHEARSAL_TRACE_FILE;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Collects every `{ id | recordId | applicationReference, revision }` in a response. */
function collectReads(value: unknown, reads: Map<string, number>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectReads(item, reads);
    }
    return;
  }
  if (!isObject(value)) {
    return;
  }
  const id = value.applicationReference ?? value.recordId ?? value.id;
  if (typeof id === 'string' && id.startsWith('rec_') && typeof value.revision === 'number') {
    reads.set(id, value.revision);
  }
  for (const child of Object.values(value)) {
    collectReads(child, reads);
  }
}

/** MCP tool results carry their data as JSON text inside the JSON-RPC envelope. */
function unwrapMcp(body: unknown): unknown {
  if (!isObject(body) || !isObject(body.result) || !Array.isArray(body.result.content)) {
    return null;
  }
  const first: unknown = body.result.content[0];
  return isObject(first) && typeof first.text === 'string' ? parseJson(first.text) : null;
}

function isServerResponse(value: unknown): value is ServerResponse {
  return value instanceof ServerResponse;
}

function credentialDigest(request: IncomingMessage, surface: 'web' | 'mcp'): string | null {
  const raw =
    surface === 'mcp'
      ? /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1]
      : /(?:^|;\s*)tapjob_session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
  return raw === undefined
    ? null
    : createHash('sha256').update(decodeURIComponent(raw), 'utf8').digest('hex');
}

function observe(path: string, request: IncomingMessage, response: ServerResponse): void {
  const surface = path === '/mcp' ? 'mcp' : 'web';
  const chunks: Buffer[] = [];
  const keep = (chunk: unknown): void => {
    if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
      chunks.push(Buffer.from(chunk));
    }
  };
  for (const method of ['write', 'end'] as const) {
    const original: unknown = Reflect.get(response, method);
    if (typeof original !== 'function') {
      continue;
    }
    Reflect.set(response, method, (...args: unknown[]): unknown => {
      keep(args[0]);
      const result: unknown = Reflect.apply(original, response, args);
      return result;
    });
  }

  response.once('finish', () => {
    const parsed = parseJson(Buffer.concat(chunks).toString('utf8'));
    const reads = new Map<string, number>();
    collectReads(surface === 'mcp' ? unwrapMcp(parsed) : parsed, reads);
    const body: unknown = Reflect.get(request, 'body');
    const tool = isObject(body) && isObject(body.params) ? body.params.name : undefined;
    appendFileSync(
      tracePath ?? '',
      `${JSON.stringify({
        at: new Date().toISOString(),
        serverPid: process.pid,
        surface,
        method: request.method ?? '',
        path,
        status: response.statusCode,
        tool: typeof tool === 'string' ? tool : null,
        credentialDigest: credentialDigest(request, surface),
        reads: [...reads].map(([recordId, revision]) => ({ recordId, revision })),
      })}\n`,
    );
  });
}

if (tracePath !== undefined && tracePath.length > 0) {
  subscribe('http.server.request.start', (message) => {
    if (!isObject(message)) {
      return;
    }
    const { request, response } = message;
    if (!(request instanceof IncomingMessage) || !isServerResponse(response)) {
      return;
    }
    const path = (request.url ?? '').split('?')[0] ?? '';
    if (path === '/mcp' || path === '/api/dashboard' || path.startsWith('/api/dashboard/')) {
      observe(path, request, response);
    }
  });
}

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

export interface TracedRead {
  readonly recordId: string;
  readonly revision: number;
}

function toRead(value: unknown, idKey: string): TracedRead[] {
  if (!isObject(value)) {
    return [];
  }
  const recordId = value[idKey];
  return typeof recordId === 'string' && typeof value.revision === 'number'
    ? [{ recordId, revision: value.revision }]
    : [];
}

function toReads(values: unknown, idKey: string): TracedRead[] {
  return Array.isArray(values) ? values.flatMap((value) => toRead(value, idKey)) : [];
}

/** MCP tool results carry their data as JSON text; a tool error carries no read. */
function unwrapMcp(body: unknown): unknown {
  if (!isObject(body) || !isObject(body.result) || body.result.isError === true) {
    return null;
  }
  const content: unknown = body.result.content;
  const first: unknown = Array.isArray(content) ? content[0] : null;
  return isObject(first) && typeof first.text === 'string' ? parseJson(first.text) : null;
}

/**
 * The current revision of each record a response reports. Only the fields that
 * state it are read, so timeline events with older revisions never replace it.
 */
export function currentReads(surface: 'web' | 'mcp', body: unknown): TracedRead[] {
  const data = surface === 'mcp' ? unwrapMcp(body) : body;
  if (!isObject(data)) {
    return [];
  }
  return [
    ...toRead(data.record, 'id'), // web detail
    ...toReads(data.needsYou, 'recordId'), // web Home
    ...toReads(data.applications, 'recordId'), // web list
    ...toReads(data.records, 'id'), // tapjob_get_account_state
    ...toRead(data, 'applicationReference'), // tapjob_get_receipts
  ];
}

function decodeCookie(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isServerResponse(value: unknown): value is ServerResponse {
  return value instanceof ServerResponse;
}

/** The digest the database stores: bearer tokens as sent, cookies decoded. */
export function credentialDigest(
  headers: { readonly authorization?: string | undefined; readonly cookie?: string | undefined },
  surface: 'web' | 'mcp',
): string | null {
  let raw: string | undefined;
  if (surface === 'mcp') {
    raw = /^Bearer\s+(\S+)$/i.exec(headers.authorization?.trim() ?? '')?.[1];
  } else {
    const cookie = /(?:^|;)\s*tapjob_session=([^;]*)/.exec(headers.cookie ?? '')?.[1]?.trim();
    raw = cookie === undefined ? undefined : decodeCookie(cookie);
  }
  return raw === undefined ? null : createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** A tracing fault must not take the API down; the journey fails on a missing line. */
function guarded(work: () => void): void {
  try {
    work();
  } catch (error) {
    process.stderr.write(
      `Rehearsal trace failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
    );
  }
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
      guarded(() => {
        keep(args[0]);
      });
      const result: unknown = Reflect.apply(original, response, args);
      return result;
    });
  }

  response.once('finish', () => {
    guarded(() => {
      const body: unknown = Reflect.get(request, 'body');
      const tool = isObject(body) && isObject(body.params) ? body.params.name : undefined;
      const sent = parseJson(Buffer.concat(chunks).toString('utf8'));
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
          credentialDigest: credentialDigest(request.headers, surface),
          reads: currentReads(surface, sent),
        })}\n`,
        { mode: 0o600 },
      );
    });
  });
}

if (tracePath !== undefined && tracePath.length > 0) {
  subscribe('http.server.request.start', (message) => {
    guarded(() => {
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
  });
}

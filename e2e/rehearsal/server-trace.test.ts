import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { credentialDigest, currentReads } from './server-trace';

const sha = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

const toolResult = (data: unknown, isError?: boolean) => ({
  result: { isError, content: [{ type: 'text', text: JSON.stringify(data) }] },
});

describe('rehearsal server trace', () => {
  it('reports the current revision, not one from a nested historical event', () => {
    const detail = {
      record: { id: 'rec_1', revision: 7 },
      timeline: [{ event: { id: 'evt_1', recordId: 'rec_1', revision: 2 } }],
    };
    expect(currentReads('web', detail)).toEqual([{ recordId: 'rec_1', revision: 7 }]);
    const receipts = {
      applicationReference: 'rec_1',
      revision: 7,
      receipts: [{ recordId: 'rec_1', revision: 6 }],
    };
    expect(currentReads('mcp', toolResult(receipts))).toEqual([{ recordId: 'rec_1', revision: 7 }]);
  });

  it('records no read for a tool error', () => {
    const data = { applicationReference: 'rec_1', revision: 7 };
    expect(currentReads('mcp', toolResult(data, true))).toEqual([]);
  });

  it('digests a bearer token as sent and tolerates a malformed cookie', () => {
    expect(credentialDigest({ authorization: 'Bearer a%41b' }, 'mcp')).toBe(sha('a%41b'));
    expect(credentialDigest({ cookie: 'x=1; tapjob_session=a%41b' }, 'web')).toBe(sha('aAb'));
    expect(credentialDigest({ cookie: 'tapjob_session=%E0%A4%A' }, 'web')).toBe(sha('%E0%A4%A'));
    expect(credentialDigest({}, 'web')).toBeNull();
  });

  it('keeps the server running when the trace cannot be written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-trace-test-'));
    const server = [
      "const http = require('node:http');",
      "const app = http.createServer((q, r) => r.end('{}'));",
      "app.listen(0, '127.0.0.1', async () => {",
      "  const url = 'http://127.0.0.1:' + app.address().port + '/mcp';",
      '  await (await fetch(url)).text();',
      "  console.log((await fetch(url)).status === 200 ? 'still serving' : 'broken');",
      '  app.close();',
      '});',
    ].join('\n');
    try {
      const preload = pathToFileURL(resolve(__dirname, 'server-trace.ts')).href;
      // A directory as the trace file makes every append fail.
      const run = await promisify(execFile)(process.execPath, ['--import', preload, '-e', server], {
        env: { ...process.env, TAPJOB_REHEARSAL_TRACE_FILE: dir },
      });
      expect(run.stdout).toContain('still serving');
      expect(run.stderr).toContain('Rehearsal trace failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

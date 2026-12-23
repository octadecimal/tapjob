import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  parseRecordId,
  type RecordId,
} from '@tapjob/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqliteDatabase, type DatabaseConnection } from '../src/database/index.js';
import { McpToolRegistry, type McpToolExecutionContext } from '../src/mcp/index.js';
import { RecordsService, RecordStoreError } from '../src/records/index.js';
import { ReceiptTools } from '../src/tracking/receipt-tools.js';

const participantId = parseParticipantId('part_synthetic_owner');
const context = {
  participant: { participantId, role: 'participant', authSource: 'mcp_grant' },
  scopes: ['tapjob:account:read', 'tapjob:records:write'],
  currentGuidance: { version: 1, outageGuidance: 'Say it is not yet saved.' },
  guidanceReadVersion: 1,
  assertFreshActiveGrant: () => undefined,
  recordAuthenticatedReadback: () => undefined,
} as unknown as McpToolExecutionContext;

describe('receipt tool concurrency and failure handling', () => {
  let dir: string;
  const connections: DatabaseConnection[] = [];

  function open() {
    const connection = openSqliteDatabase(join(dir, 'receipts.sqlite'));
    connections.push(connection);
    const records = new RecordsService(connection);
    const registry = new McpToolRegistry();
    new ReceiptTools(registry, records, connection).onModuleInit();
    const record = async (applicationReference: string, receiptKind = 'confirmation_email') => {
      const result = await registry.executeTool(
        'tapjob_record_receipt',
        { applicationReference, receiptKind, eventTime: '2026-12-20T10:00:00Z' },
        context,
      );
      return { isError: result.isError === true, ...result.data };
    };
    return { connection, records, record };
  }

  function seed(records: RecordsService): RecordId {
    const saved = records.saveLead({
      participantId,
      postingId: parsePostingId('post-synthetic'),
      postingVersion: 'v1',
      title: 'Receiving Clerk',
      employer: 'Northgate Hardware',
      status: 'ready',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op-save'),
    });
    const steps = [
      ['attempt_started', 'filling'],
      ['review_ready', 'ready_for_review'],
      ['simulation_completed', 'simulated'],
    ] as const;
    steps.forEach(([eventType, toStatus], index) => {
      records.transitionRecord({
        participantId,
        recordId: saved.record.id,
        expectedRevision: index + 1,
        eventType,
        toStatus,
        operationKey: parseOperationKey(`op-${eventType}`),
      });
    });
    return saved.record.id;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tapjob-receipts-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const connection of connections.splice(0)) {
      connection.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('serializes a competing same-kind call and answers both cleanly', async () => {
    const first = open();
    const second = open();
    second.connection.db.pragma('busy_timeout = 0');
    const reference = seed(first.records);

    let competing: ReturnType<typeof second.record> | undefined;
    const listEvents = first.records.listEvents.bind(first.records);
    vi.spyOn(first.records, 'listEvents').mockImplementationOnce((owner, id) => {
      const events = listEvents(owner, id);
      competing = second.record(reference);
      return events;
    });

    const winner = await first.record(reference);
    expect(winner).toMatchObject({ isError: false, outcome: 'recorded', revision: 5 });
    expect(await competing).toMatchObject({ isError: true, code: 'WRITE_NOT_CONFIRMED' });

    expect(await second.record(reference)).toMatchObject({
      outcome: 'already_tracked',
      revision: 5,
      receipt: { revision: 5 },
    });
    expect(await second.record(reference, 'interview_invitation')).toMatchObject({
      outcome: 'recorded',
      revision: 6,
    });
  });

  it('maps store failures to a structured result without internal detail', async () => {
    const { records, record } = open();
    const reference = seed(records);
    const spy = vi.spyOn(records, 'transitionRecord').mockImplementation(() => {
      throw new RecordStoreError('STALE_REVISION', 'Expected revision 4, found 9');
    });

    const failed = await record(reference);
    expect(failed).toMatchObject({ isError: true, code: 'WRITE_NOT_CONFIRMED' });
    expect(JSON.stringify(failed)).not.toContain('found 9');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reports a replayed store write as already tracked', async () => {
    const { records, record } = open();
    const reference = seed(records);
    const write = records.transitionRecord.bind(records);
    vi.spyOn(records, 'transitionRecord').mockImplementation((input) => ({
      ...write(input),
      replayed: true,
    }));

    expect(await record(reference)).toMatchObject({ outcome: 'already_tracked' });
  });

  it('records against the longest valid application reference', async () => {
    const { connection, record } = open();
    const reference = parseRecordId(`rec_${'a'.repeat(124)}`);
    connection.db
      .prepare(
        `INSERT INTO application_records (
          id, participant_id, posting_id, posting_version, title, employer, status,
          revision, is_simulated, source, last_checked_at, created_at, updated_at
        ) VALUES (?, ?, 'post-long', 'v1', 'Clerk', 'Northgate', 'simulated',
          1, 1, 'controlled_catalog', ?, ?, ?)`,
      )
      .run(reference, participantId, ...Array<string>(3).fill('2026-12-20T00:00:00.000Z'));

    expect(await record(reference)).toMatchObject({ isError: false, outcome: 'recorded' });
    expect(await record(reference)).toMatchObject({ outcome: 'already_tracked' });
  });
});

import { Inject, Injectable } from '@nestjs/common';
import type {
  ApplicationRecord,
  ApplicationRecordEvent,
  DashboardCounts,
  ParticipantId,
  PostingId,
  RecordId,
  RecordListFilter,
  RecordMutationResult,
  SaveLeadInput,
  TransitionRecordInput,
} from '@tapjob/shared';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { type RecordsPublicInterface, SqliteRecordStore } from './record-store.js';

@Injectable()
export class RecordsService implements RecordsPublicInterface {
  private readonly store: SqliteRecordStore;

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
  ) {
    this.store = new SqliteRecordStore(connection.db);
  }

  public saveLead(input: SaveLeadInput): RecordMutationResult {
    return this.store.saveLead(input);
  }

  public transitionRecord(input: TransitionRecordInput): RecordMutationResult {
    return this.store.transitionRecord(input);
  }

  public getRecordById(participantId: ParticipantId, recordId: RecordId): ApplicationRecord | null {
    return this.store.getRecordById(participantId, recordId);
  }

  public getRecordByPosting(
    participantId: ParticipantId,
    postingId: PostingId,
  ): ApplicationRecord | null {
    return this.store.getRecordByPosting(participantId, postingId);
  }

  public listRecords(participantId: ParticipantId, filter?: RecordListFilter): ApplicationRecord[] {
    return this.store.listRecords(participantId, filter);
  }

  public listEvents(participantId: ParticipantId, recordId: RecordId): ApplicationRecordEvent[] {
    return this.store.listEvents(participantId, recordId);
  }

  public listRecentEvents(participantId: ParticipantId, limit?: number): ApplicationRecordEvent[] {
    return this.store.listRecentEvents(participantId, limit);
  }

  public getDashboardCounts(participantId: ParticipantId): DashboardCounts {
    return this.store.getDashboardCounts(participantId);
  }
}

import { Module, type OnModuleInit } from '@nestjs/common';
import { RecordsModule, RecordsService } from '../records/index.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import {
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  PARTICIPANT_CONTEXT_RESOLVER,
  SyntheticFixtureParticipantResolver,
} from './participant-context.js';
import { seedSyntheticFixtureRecords } from './synthetic-fixtures.js';

@Module({
  imports: [RecordsModule],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    {
      provide: PARTICIPANT_CONTEXT_RESOLVER,
      useClass: SyntheticFixtureParticipantResolver,
    },
  ],
  exports: [DashboardService, PARTICIPANT_CONTEXT_RESOLVER],
})
export class DashboardModule implements OnModuleInit {
  public constructor(private readonly records: RecordsService) {}

  public onModuleInit(): void {
    if (process.env.TAPJOB_SEED_SYNTHETIC_FIXTURE === 'populated') {
      const existing = this.records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID, {
        includeDismissed: true,
      });
      if (existing.length === 0) {
        seedSyntheticFixtureRecords(this.records, DEFAULT_FIXTURE_PARTICIPANT_ID);
      }
    }
  }
}

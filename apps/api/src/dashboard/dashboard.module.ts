import { type DynamicModule, Inject, Module, type OnModuleInit } from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { RecordsModule, RecordsService } from '../records/index.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import {
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  FailClosedParticipantResolver,
  NEEDS_YOU_ANSWER_HANDLER,
  PARTICIPANT_CONTEXT_RESOLVER,
  SyntheticFixtureParticipantResolver,
  isDisposableFixtureDbPath,
  isSyntheticFixtureModeEnabled,
  isSyntheticFixtureSeedRequested,
  type NeedsYouAnswerHandler,
  type SyntheticFixtureOptions,
} from './participant-context.js';
import { seedSyntheticFixtureRecords } from './synthetic-fixtures.js';

const DASHBOARD_MODULE_OPTIONS = Symbol('DASHBOARD_MODULE_OPTIONS');

export interface DashboardModuleOptions {
  readonly syntheticFixture?: SyntheticFixtureOptions;
  readonly answerHandler?: NeedsYouAnswerHandler;
}

@Module({})
export class DashboardModule implements OnModuleInit {
  public constructor(
    private readonly records: RecordsService,
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
    @Inject(DASHBOARD_MODULE_OPTIONS)
    private readonly options: DashboardModuleOptions,
  ) {}

  public static forRoot(options: DashboardModuleOptions = {}): DynamicModule {
    const fixtureEnabled = isSyntheticFixtureModeEnabled(options.syntheticFixture);

    return {
      module: DashboardModule,
      imports: [RecordsModule],
      controllers: [DashboardController],
      providers: [
        DashboardService,
        {
          provide: DASHBOARD_MODULE_OPTIONS,
          useValue: options,
        },
        {
          provide: PARTICIPANT_CONTEXT_RESOLVER,
          useFactory: (connection: DatabaseConnection) => {
            if (fixtureEnabled && isDisposableFixtureDbPath(connection.path)) {
              return new SyntheticFixtureParticipantResolver();
            }
            return new FailClosedParticipantResolver();
          },
          inject: [DATABASE_CONNECTION],
        },
        {
          provide: NEEDS_YOU_ANSWER_HANDLER,
          useValue: options.answerHandler ?? null,
        },
      ],
      exports: [DashboardService, PARTICIPANT_CONTEXT_RESOLVER, NEEDS_YOU_ANSWER_HANDLER],
    };
  }

  public onModuleInit(): void {
    const fixtureEnabled = isSyntheticFixtureModeEnabled(this.options.syntheticFixture);
    const seedRequested = isSyntheticFixtureSeedRequested(this.options.syntheticFixture);

    if (fixtureEnabled && !isDisposableFixtureDbPath(this.connection.path)) {
      throw new Error(
        'Refusing to enable synthetic fixture mode against a non-disposable database path.',
      );
    }

    if (seedRequested && isDisposableFixtureDbPath(this.connection.path)) {
      const existing = this.records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID, {
        includeDismissed: true,
      });
      if (existing.length === 0) {
        seedSyntheticFixtureRecords(this.records, DEFAULT_FIXTURE_PARTICIPANT_ID);
      }
    }
  }
}

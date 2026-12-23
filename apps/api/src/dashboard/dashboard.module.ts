import {
  type DynamicModule,
  Inject,
  Module,
  type OnModuleInit,
  type Provider,
  type Type,
} from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { IdentityService, resolveIdentityOptionsFromEnv } from '../identity/index.js';
import { RecordsModule, RecordsService } from '../records/index.js';
import { DASHBOARD_MODULE_OPTIONS, DashboardAuthGuard } from './dashboard-auth.guard.js';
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

export interface DashboardModuleOptions {
  readonly syntheticFixture?: SyntheticFixtureOptions;
  readonly answerHandler?: NeedsYouAnswerHandler | null;
  readonly answerHandlerClass?: Type<NeedsYouAnswerHandler>;
  readonly extraImports?: NonNullable<DynamicModule['imports']>;
}

@Module({})
export class DashboardModule implements OnModuleInit {
  public constructor(
    private readonly records: RecordsService,
    private readonly identityService: IdentityService,
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
    @Inject(DASHBOARD_MODULE_OPTIONS)
    private readonly options: DashboardModuleOptions,
  ) {}

  public static forRoot(options: DashboardModuleOptions = {}): DynamicModule {
    const fixtureEnabled = isSyntheticFixtureModeEnabled(options.syntheticFixture);

    const answerHandlerProvider: Provider =
      options.answerHandler !== undefined
        ? {
            provide: NEEDS_YOU_ANSWER_HANDLER,
            useValue: options.answerHandler,
          }
        : options.answerHandlerClass !== undefined
          ? {
              provide: NEEDS_YOU_ANSWER_HANDLER,
              useExisting: options.answerHandlerClass,
            }
          : {
              provide: NEEDS_YOU_ANSWER_HANDLER,
              useValue: null,
            };

    return {
      module: DashboardModule,
      global: true,
      imports: [RecordsModule, ...(options.extraImports ?? [])],
      controllers: [DashboardController],
      providers: [
        DashboardService,
        DashboardAuthGuard,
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
        answerHandlerProvider,
      ],
      exports: [
        DashboardService,
        DashboardAuthGuard,
        PARTICIPANT_CONTEXT_RESOLVER,
        NEEDS_YOU_ANSWER_HANDLER,
      ],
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

    // Optional non-production demo seeding for the bootstrapped fake-auth operator
    // on a disposable SQLite DB. Keeps WebSessionGuard 100% enforced with zero fallback.
    if (
      process.env.NODE_ENV !== 'production' &&
      process.env.TAPJOB_SEED_OPERATOR_DEMO === 'populated' &&
      this.identityService.providerMode === 'fake' &&
      isDisposableFixtureDbPath(this.connection.path)
    ) {
      const envOptions = resolveIdentityOptionsFromEnv();
      if (envOptions.operatorBootstrap !== undefined) {
        const operator = this.identityService.bootstrapOperator(envOptions.operatorBootstrap);
        const existing = this.records.listRecords(operator.participantId, {
          includeDismissed: true,
        });
        if (existing.length === 0) {
          seedSyntheticFixtureRecords(this.records, operator.participantId);
        }
      }
    }
  }
}

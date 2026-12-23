import { Module } from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { RecordsModule } from '../records/index.js';
import {
  createDefaultControlledCatalogPostings,
  createDefaultFixtureProfile,
  FixedFixtureIdentityResolver,
  InMemoryControlledCatalog,
  InMemoryProfileReader,
  SystemOpeningsClock,
} from './fixtures.js';
import { OpeningsController } from './openings.controller.js';
import { OpeningsService } from './openings.service.js';
import {
  DEFAULT_FRESHNESS_WINDOW_MS,
  FailClosedOpeningsIdentityResolver,
  isSyntheticFixtureModeAllowed,
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_IDENTITY_RESOLVER,
  OPENINGS_PROFILE_READER,
  type OpeningsClockPort,
  type OpeningsIdentityPort,
} from './ports.js';

function resolveDefaultCatalogVerifiedAt(clock: OpeningsClockPort): string {
  const configured = process.env.TAPJOB_CATALOG_VERIFIED_AT?.trim();
  if (configured !== undefined && configured.length > 0) {
    const parsed = new Date(configured);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  // Anchor to the UTC start-of-day rather than process start time so server restarts
  // do not manufacture newer verification timestamps on every reboot.
  const now = clock.now();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  ).toISOString();
}

@Module({
  imports: [RecordsModule],
  controllers: [OpeningsController],
  providers: [
    {
      provide: OPENINGS_CLOCK,
      useClass: SystemOpeningsClock,
    },
    {
      provide: OPENINGS_FRESHNESS_WINDOW_MS,
      useValue: DEFAULT_FRESHNESS_WINDOW_MS,
    },
    {
      provide: OPENINGS_PROFILE_READER,
      useFactory: () => new InMemoryProfileReader([createDefaultFixtureProfile()]),
    },
    {
      provide: OPENINGS_CATALOG_PROVIDER,
      inject: [OPENINGS_CLOCK],
      useFactory: (clock: OpeningsClockPort) =>
        new InMemoryControlledCatalog(
          createDefaultControlledCatalogPostings(resolveDefaultCatalogVerifiedAt(clock)),
        ),
    },
    {
      provide: OPENINGS_IDENTITY_RESOLVER,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection): OpeningsIdentityPort =>
        isSyntheticFixtureModeAllowed(connection.path)
          ? new FixedFixtureIdentityResolver()
          : new FailClosedOpeningsIdentityResolver(),
    },
    OpeningsService,
  ],
  exports: [
    OpeningsService,
    OPENINGS_PROFILE_READER,
    OPENINGS_CATALOG_PROVIDER,
    OPENINGS_CLOCK,
    OPENINGS_IDENTITY_RESOLVER,
  ],
})
export class OpeningsModule {}

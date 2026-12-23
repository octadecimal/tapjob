import { Module } from '@nestjs/common';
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
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_IDENTITY_RESOLVER,
  OPENINGS_PROFILE_READER,
  type OpeningsClockPort,
} from './ports.js';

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
          createDefaultControlledCatalogPostings(clock.now().toISOString()),
        ),
    },
    {
      provide: OPENINGS_IDENTITY_RESOLVER,
      useFactory: () => new FixedFixtureIdentityResolver(),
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

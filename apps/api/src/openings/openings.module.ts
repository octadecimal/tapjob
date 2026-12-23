import {
  Injectable,
  Module,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ProfileModule } from '../profile/index.js';
import { RecordsModule } from '../records/index.js';
import {
  createDefaultControlledCatalogPostings,
  DEFAULT_STATIC_FIXTURE_UPDATED_AT,
  InMemoryControlledCatalog,
  SystemOpeningsClock,
} from './fixtures.js';
import { OpeningsController } from './openings.controller.js';
import { OpeningsService } from './openings.service.js';
import {
  DEFAULT_FRESHNESS_WINDOW_MS,
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_PROFILE_READER,
  type OpeningsClockPort,
} from './ports.js';
import { ProfileServiceProfileReader } from './profile-adapter.js';

@Injectable()
class OpeningsNoStoreMiddleware implements NestMiddleware {
  public use(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}

function createDefaultCatalogProvider(clock: OpeningsClockPort): InMemoryControlledCatalog {
  const configured = process.env.TAPJOB_CATALOG_VERIFIED_AT?.trim();
  if (configured !== undefined && configured.length > 0) {
    const parsed = new Date(configured);
    if (!Number.isNaN(parsed.getTime())) {
      return new InMemoryControlledCatalog(
        createDefaultControlledCatalogPostings(parsed.toISOString()),
      );
    }
  }
  // Keep static fixture content timestamps anchored while stamping authentic live
  // verification time from the injected clock whenever the provider actually checks
  // a trusted static fixture (never mutating saved evaluations on read/restart).
  return new InMemoryControlledCatalog(
    createDefaultControlledCatalogPostings(DEFAULT_STATIC_FIXTURE_UPDATED_AT),
    { clock, liveVerification: true },
  );
}

@Module({
  imports: [RecordsModule, ProfileModule],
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
    ProfileServiceProfileReader,
    {
      provide: OPENINGS_PROFILE_READER,
      useExisting: ProfileServiceProfileReader,
    },
    {
      provide: OPENINGS_CATALOG_PROVIDER,
      inject: [OPENINGS_CLOCK],
      useFactory: (clock: OpeningsClockPort) => createDefaultCatalogProvider(clock),
    },
    OpeningsService,
  ],
  exports: [
    OpeningsService,
    ProfileServiceProfileReader,
    OPENINGS_PROFILE_READER,
    OPENINGS_CATALOG_PROVIDER,
    OPENINGS_CLOCK,
  ],
})
export class OpeningsModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(OpeningsNoStoreMiddleware).forRoutes(OpeningsController);
  }
}

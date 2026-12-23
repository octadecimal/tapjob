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
      useFactory: (clock: OpeningsClockPort) =>
        new InMemoryControlledCatalog(
          createDefaultControlledCatalogPostings(resolveDefaultCatalogVerifiedAt(clock)),
        ),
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

import {
  Injectable,
  Module,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { RecordsModule, RecordsService } from '../records/index.js';
import { ScopedAnswersConsumer } from './answer-consumer.js';
import {
  ANSWER_PERSISTENT_REVIEW_INVALIDATOR,
  ANSWER_REVIEW_INVALIDATOR,
  RecordsReviewInvalidator,
  type AnswerReviewInvalidator,
  type InMemoryAnswerInvalidationListener,
} from './answer-invalidation.js';
import { AnswerMcpHandlers } from './answer-mcp-handlers.js';
import { SqliteAnswerStore } from './answer-store.js';
import { AnswersController } from './answers.controller.js';
import { AnswersService } from './answers.service.js';
import { DashboardAnswerAdapter } from './dashboard-answer-adapter.js';

@Injectable()
class AnswersNoStoreMiddleware implements NestMiddleware {
  public use(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}

@Module({
  imports: [RecordsModule],
  controllers: [AnswersController],
  providers: [
    {
      provide: SqliteAnswerStore,
      inject: [DATABASE_CONNECTION],
      useFactory: (connection: DatabaseConnection) =>
        new SqliteAnswerStore(connection.db, connection.path),
    },
    {
      provide: ANSWER_PERSISTENT_REVIEW_INVALIDATOR,
      inject: [RecordsService],
      useFactory: (records: RecordsService): readonly AnswerReviewInvalidator[] => [
        new RecordsReviewInvalidator(records),
      ],
    },
    {
      provide: ANSWER_REVIEW_INVALIDATOR,
      useValue: [] as readonly InMemoryAnswerInvalidationListener[],
    },
    AnswersService,
    AnswerMcpHandlers,
    ScopedAnswersConsumer,
    DashboardAnswerAdapter,
  ],
  exports: [
    AnswersService,
    AnswerMcpHandlers,
    ScopedAnswersConsumer,
    DashboardAnswerAdapter,
    ANSWER_PERSISTENT_REVIEW_INVALIDATOR,
    ANSWER_REVIEW_INVALIDATOR,
  ],
})
export class AnswersModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AnswersNoStoreMiddleware).forRoutes(AnswersController);
  }
}

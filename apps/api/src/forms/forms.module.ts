import {
  type DynamicModule,
  Injectable,
  Module,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AnswersModule } from '../answers/index.js';
import { OpeningsModule } from '../openings/index.js';
import { ProfileModule } from '../profile/index.js';
import { RecordsModule } from '../records/index.js';
import { FormAttemptService } from './form-attempt.service.js';
import { FormsMcpRegistrar } from './forms-mcp.registrar.js';
import { FormsController } from './forms.controller.js';
import {
  FORMS_CLOCK,
  FORMS_MODULE_OPTIONS,
  FORMS_RECEIVER_CLIENT,
  SystemFormsClock,
  type ControlledReceiverPort,
  type FormsModuleOptions,
} from './forms.types.js';
import {
  HttpControlledReceiverClient,
  resolveReceiverClientFromEnv,
} from './receiver-client.js';

@Injectable()
class FormsNoStoreMiddleware implements NestMiddleware {
  public use(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}

function createReceiverClient(options?: FormsModuleOptions): ControlledReceiverPort {
  if (options?.receiverClient !== undefined) {
    return options.receiverClient;
  }
  if (options?.receiver !== undefined) {
    return new HttpControlledReceiverClient(options.receiver);
  }
  return resolveReceiverClientFromEnv();
}

@Module({})
export class FormsModule implements NestModule {
  public static forRoot(options?: FormsModuleOptions): DynamicModule {
    return {
      module: FormsModule,
      imports: [RecordsModule, ProfileModule, OpeningsModule, AnswersModule],
      controllers: [FormsController],
      providers: [
        {
          provide: FORMS_MODULE_OPTIONS,
          useValue: options ?? {},
        },
        {
          provide: FORMS_CLOCK,
          useValue: options?.clock ?? new SystemFormsClock(),
        },
        {
          provide: FORMS_RECEIVER_CLIENT,
          useFactory: () => createReceiverClient(options),
        },
        FormAttemptService,
        FormsMcpRegistrar,
      ],
      exports: [FormAttemptService, FORMS_RECEIVER_CLIENT],
    };
  }

  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(FormsNoStoreMiddleware).forRoutes(FormsController);
  }
}

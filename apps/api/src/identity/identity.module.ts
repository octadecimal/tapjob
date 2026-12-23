import { type DynamicModule, Global, Module } from '@nestjs/common';
import { RecordsModule } from '../records/index.js';
import { AdminController } from './admin.controller.js';
import { AuthController } from './auth.controller.js';
import { IDENTITY_MODULE_OPTIONS, IdentityService } from './identity.service.js';
import type { IdentityModuleOptions } from './identity.types.js';
import { MeRecordsController } from './me-records.controller.js';
import { OperatorGuard, WebSessionGuard } from './web-session.guard.js';

@Global()
@Module({})
export class IdentityModule {
  public static forRoot(options?: IdentityModuleOptions): DynamicModule {
    return {
      module: IdentityModule,
      global: true,
      imports: [RecordsModule],
      controllers: [AuthController, AdminController, MeRecordsController],
      providers: [
        {
          provide: IDENTITY_MODULE_OPTIONS,
          useValue: options,
        },
        IdentityService,
        WebSessionGuard,
        OperatorGuard,
      ],
      exports: [IdentityService, WebSessionGuard, OperatorGuard],
    };
  }
}

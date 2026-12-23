import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule } from './database/index.js';
import { HealthModule } from './health/index.js';
import { IdentityModule, type IdentityModuleOptions } from './identity/index.js';
import { RecordsModule } from './records/index.js';

export interface AppModuleOptions {
  readonly dbPath?: string;
  readonly identity?: IdentityModuleOptions;
}

@Module({})
export class AppModule {
  public static forRoot(options?: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        DatabaseModule.forRoot(options?.dbPath),
        HealthModule,
        RecordsModule,
        IdentityModule.forRoot(options?.identity),
      ],
    };
  }
}

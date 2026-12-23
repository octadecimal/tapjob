import { type DynamicModule, Module } from '@nestjs/common';
import { DashboardModule } from './dashboard/index.js';
import { DatabaseModule } from './database/index.js';
import { HealthModule } from './health/index.js';
import { RecordsModule } from './records/index.js';

export interface AppModuleOptions {
  readonly dbPath?: string;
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
        DashboardModule,
      ],
    };
  }
}

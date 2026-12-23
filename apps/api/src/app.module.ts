import { type DynamicModule, Module } from '@nestjs/common';
import { AnswersModule, DashboardAnswerAdapter } from './answers/index.js';
import {
  DashboardModule,
  type NeedsYouAnswerHandler,
  type SyntheticFixtureOptions,
} from './dashboard/index.js';
import { DatabaseModule } from './database/index.js';
import { FormsModule, type FormsModuleOptions } from './forms/index.js';
import { HealthModule } from './health/index.js';
import { IdentityModule, type IdentityModuleOptions } from './identity/index.js';
import { McpModule, type McpModuleOptions } from './mcp/index.js';
import { OpeningsModule } from './openings/index.js';
import { ProfileModule } from './profile/index.js';
import { RecordsModule } from './records/index.js';
import { TrackingModule } from './tracking/index.js';

export interface AppModuleOptions {
  readonly dbPath?: string;
  readonly identity?: IdentityModuleOptions;
  readonly syntheticFixture?: SyntheticFixtureOptions;
  readonly answerHandler?: NeedsYouAnswerHandler | null;
  readonly mcp?: McpModuleOptions;
  readonly forms?: FormsModuleOptions;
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
        AnswersModule,
        DashboardModule.forRoot({
          ...(options?.syntheticFixture !== undefined
            ? { syntheticFixture: options.syntheticFixture }
            : {}),
          ...(options?.answerHandler !== undefined
            ? { answerHandler: options.answerHandler }
            : {
                answerHandlerClass: DashboardAnswerAdapter,
                extraImports: [AnswersModule],
              }),
        }),
        ProfileModule,
        OpeningsModule,
        McpModule.forRoot(options?.mcp),
        TrackingModule,
        FormsModule.forRoot(options?.forms),
      ],
    };
  }
}

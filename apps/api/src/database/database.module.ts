import { type DynamicModule, Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { type DatabaseConnection, openSqliteDatabase } from './sqlite.js';

export const DATABASE_PATH = Symbol('DATABASE_PATH');
export const DATABASE_CONNECTION = Symbol('DATABASE_CONNECTION');

@Global()
@Module({})
export class DatabaseModule implements OnModuleDestroy {
  public constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  public static forRoot(dbPath?: string): DynamicModule {
    const resolvedPath = dbPath ?? process.env.TAPJOB_DB_PATH ?? ':memory:';
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: DATABASE_PATH,
          useValue: resolvedPath,
        },
        {
          provide: DATABASE_CONNECTION,
          inject: [DATABASE_PATH],
          useFactory: (pathValue: string): DatabaseConnection => openSqliteDatabase(pathValue),
        },
      ],
      exports: [DATABASE_CONNECTION],
    };
  }

  public onModuleDestroy(): void {
    this.connection.close();
  }
}

import { type DynamicModule, Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { type DatabaseConnection, openSqliteDatabase } from './sqlite.js';

export const DATABASE_PATH = Symbol('DATABASE_PATH');
export const DATABASE_CONNECTION = Symbol('DATABASE_CONNECTION');

export function resolveDatabasePath(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (explicitPath !== undefined) {
    const trimmed = explicitPath.trim();
    if (trimmed.length === 0) {
      throw new Error('Database path must not be empty');
    }
    return trimmed;
  }

  const configured = env.TAPJOB_DB_PATH?.trim();
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }

  if (env.NODE_ENV === 'test' || env.VITEST === 'true') {
    return ':memory:';
  }

  throw new Error(
    'TAPJOB_DB_PATH must be set (use a persistent SQLite file path for local/production runs, or an explicit disposable path or ":memory:" for ephemeral previews/tests).',
  );
}

@Global()
@Module({})
export class DatabaseModule implements OnModuleDestroy {
  public constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  public static forRoot(dbPath?: string): DynamicModule {
    const resolvedPath = resolveDatabasePath(dbPath);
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

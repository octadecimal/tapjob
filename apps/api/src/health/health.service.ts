import { Inject, Injectable } from '@nestjs/common';
import { type HealthResponse, parseHealthResponse } from '@tapjob/shared';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';

@Injectable()
export class HealthService {
  public constructor(
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
  ) {}

  public getHealth(): HealthResponse {
    const dbCheck = this.connection.checkHealth();
    return parseHealthResponse({
      status: dbCheck.ok ? 'ok' : 'degraded',
      service: 'tapjob-api',
      database: dbCheck.ok ? 'ok' : 'error',
      schemaVersion: dbCheck.schemaVersion,
      timestamp: new Date().toISOString(),
    });
  }
}

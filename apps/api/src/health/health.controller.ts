import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
  public constructor(
    @Inject(HealthService)
    private readonly healthService: HealthService,
  ) {}

  @Get()
  public getHealth(@Res({ passthrough: true }) response: Response) {
    const health = this.healthService.getHealth();
    response.status(health.status === 'ok' ? 200 : 503);
    response.setHeader('Cache-Control', 'no-store');
    return health;
  }
}

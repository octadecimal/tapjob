import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AppModule, type AppModuleOptions } from './app.module.js';
import type { NeedsYouAnswerHandler, SyntheticFixtureOptions } from './dashboard/index.js';
import type { IdentityModuleOptions } from './identity/index.js';

export interface CreateAppOptions {
  readonly dbPath?: string;
  readonly webDistDir?: string;
  readonly quiet?: boolean;
  readonly identity?: IdentityModuleOptions;
  readonly syntheticFixture?: SyntheticFixtureOptions;
  readonly answerHandler?: NeedsYouAnswerHandler | null;
}

function resolveDefaultWebDistDir(): string | undefined {
  const configured = process.env.TAPJOB_WEB_DIST_DIR;
  if (configured !== undefined && configured.trim().length > 0) {
    const resolved = resolve(configured);
    return existsSync(join(resolved, 'index.html')) ? resolved : undefined;
  }

  const candidate = resolve(import.meta.dirname, '../../web/dist');
  return existsSync(join(candidate, 'index.html')) ? candidate : undefined;
}

export async function createApp(options?: CreateAppOptions): Promise<NestExpressApplication> {
  const appModuleOptions: AppModuleOptions = {
    ...(options?.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
    ...(options?.identity !== undefined ? { identity: options.identity } : {}),
    ...(options?.syntheticFixture !== undefined
      ? { syntheticFixture: options.syntheticFixture }
      : {}),
    ...(options?.answerHandler !== undefined ? { answerHandler: options.answerHandler } : {}),
  };
  const moduleDef = AppModule.forRoot(appModuleOptions);
  const app = await NestFactory.create<NestExpressApplication>(moduleDef);
  if (options?.quiet) {
    app.useLogger(false);
  }

  app.setGlobalPrefix('api');
  app.enableShutdownHooks();

  const webDistDir = options?.webDistDir ?? resolveDefaultWebDistDir();
  if (webDistDir !== undefined && existsSync(join(webDistDir, 'index.html'))) {
    const indexHtmlPath = join(webDistDir, 'index.html');
    const expressApp = app.getHttpAdapter().getInstance();
    expressApp.use(express.static(webDistDir, { index: false }));
    expressApp.use((req: Request, res: Response, next: NextFunction) => {
      if (
        (req.method !== 'GET' && req.method !== 'HEAD') ||
        req.path === '/api' ||
        req.path.startsWith('/api/')
      ) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  return app;
}

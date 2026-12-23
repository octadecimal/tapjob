import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { createApp } from './app.js';
import { isLoopbackHostname } from './identity/index.js';

async function bootstrap(): Promise<void> {
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? process.env.API_PORT ?? '3001');
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port value: ${String(port)}`);
  }

  if (
    process.env.TAPJOB_AUTH_PROVIDER?.trim().toLowerCase() === 'fake' &&
    !isLoopbackHostname(host)
  ) {
    throw new Error(
      `Fake authentication provider may only bind to loopback hosts (127.0.0.1, localhost, ::1); got HOST="${host}".`,
    );
  }

  const app = await createApp();
  await app.listen(port, host);

  const serverUrl = await app.getUrl();
  console.log(`Tapjob API listening on ${serverUrl}`);

  const stopFile = process.env.TAPJOB_STOP_FILE;
  let stopInterval: ReturnType<typeof setInterval> | undefined;
  let shuttingDown = false;

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (stopInterval !== undefined) {
      clearInterval(stopInterval);
    }
    await app.close();
    process.exit(0);
  };

  if (stopFile !== undefined && stopFile.trim().length > 0) {
    stopInterval = setInterval(() => {
      if (existsSync(stopFile)) {
        void shutdown();
      }
    }, 300);
    stopInterval.unref();
  }

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

void bootstrap();

import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import {
  DEFAULT_CLOSE_TIMEOUT_MS,
  MIN_CHANNEL_TOKEN_LENGTH,
  startReceiverServers,
} from './server.js';

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  const value = raw === undefined || raw.trim().length === 0 ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new Error(`Invalid ${name} value: ${String(value)}`);
  }
  return value;
}

function resolveChannelToken(): string {
  const envToken = process.env.TAPJOB_RECEIVER_CHANNEL_TOKEN?.trim();
  if (envToken !== undefined && envToken.length > 0) {
    if (envToken.length < MIN_CHANNEL_TOKEN_LENGTH) {
      throw new Error(
        `TAPJOB_RECEIVER_CHANNEL_TOKEN must be at least ${String(MIN_CHANNEL_TOKEN_LENGTH)} characters.`,
      );
    }
    return envToken;
  }

  const ephemeralToken = randomBytes(32).toString('base64url');
  const tokenFile = process.env.TAPJOB_RECEIVER_TOKEN_FILE?.trim();
  if (tokenFile !== undefined && tokenFile.length > 0) {
    writeFileSync(tokenFile, ephemeralToken, { encoding: 'utf8', mode: 0o600 });
  }
  return ephemeralToken;
}

async function bootstrap(): Promise<void> {
  const publicHost = process.env.RECEIVER_HOST ?? '127.0.0.1';
  const publicPort = parsePort(process.env.RECEIVER_PORT, 4182, 'RECEIVER_PORT');
  const channelHost = process.env.RECEIVER_CHANNEL_HOST ?? '127.0.0.1';
  const channelPort = parsePort(process.env.RECEIVER_CHANNEL_PORT, 4183, 'RECEIVER_CHANNEL_PORT');
  const revision = process.env.TAPJOB_RECEIVER_REVISION?.trim() ?? 'local';
  const channelToken = resolveChannelToken();

  const running = await startReceiverServers({
    publicHost,
    publicPort,
    channelHost,
    channelPort,
    channelToken,
    revision,
    closeTimeoutMs: DEFAULT_CLOSE_TIMEOUT_MS,
  });

  const readyFile = process.env.TAPJOB_RECEIVER_READY_FILE?.trim();
  if (readyFile !== undefined && readyFile.length > 0) {
    writeFileSync(
      readyFile,
      JSON.stringify({
        publicUrl: running.publicUrl,
        channelUrl: running.channelUrl,
        publicPort: running.publicPort,
        channelPort: running.channelPort,
        pid: process.pid,
        revision,
      }),
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  console.log(
    `Tapjob synthetic receiver listening: public=${running.publicUrl} channel=${running.channelUrl} (loopback private)`,
  );

  const stopFile = process.env.TAPJOB_RECEIVER_STOP_FILE?.trim();
  let stopInterval: ReturnType<typeof setInterval> | undefined;
  let shutdownPromise: Promise<void> | undefined;

  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async (): Promise<void> => {
      if (stopInterval !== undefined) {
        clearInterval(stopInterval);
        stopInterval = undefined;
      }

      const hardExitTimer = setTimeout(() => {
        process.exit(1);
      }, DEFAULT_CLOSE_TIMEOUT_MS + 1_000);
      hardExitTimer.unref();

      let exitCode = 0;
      try {
        await running.close();
      } catch {
        exitCode = 1;
      } finally {
        clearTimeout(hardExitTimer);
        process.exit(exitCode);
      }
    })();
    return shutdownPromise;
  };

  if (stopFile !== undefined && stopFile.length > 0) {
    stopInterval = setInterval(() => {
      if (existsSync(stopFile)) {
        void shutdown();
      }
    }, 250);
    stopInterval.unref();
  }

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

void bootstrap().catch(() => {
  console.error('Tapjob synthetic receiver failed to start.');
  process.exit(1);
});

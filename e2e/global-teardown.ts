import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export default async function globalTeardown(): Promise<void> {
  const ownedDir = process.env.TAPJOB_E2E_OWNED_DB_DIR?.trim();
  if (ownedDir === undefined || ownedDir.length === 0 || !existsSync(ownedDir)) {
    return;
  }

  // Signal the E2E server to close SQLite cleanly so Windows releases file locks
  const stopFile = join(ownedDir, 'stop.signal');
  try {
    writeFileSync(stopFile, 'stop');
  } catch {
    // Ignore if already cleaned up
  }

  const deadline = Date.now() + 5000;
  while (existsSync(ownedDir) && Date.now() < deadline) {
    try {
      rmSync(ownedDir, { recursive: true, force: true });
      break;
    } catch {
      await sleep(100);
    }
  }
}

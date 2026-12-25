// A temporary folder for a test. It is deleted when the process ends, also after
// a failed assertion or an uncaught error.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made = [];

export function tempFolder(prefix) {
  if (!made.length) {
    process.on('exit', () => {
      for (const folder of made) {
        // One that cannot be deleted must not keep the others.
        try {
          rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {}
      }
    });
  }
  const folder = mkdtempSync(join(tmpdir(), prefix));
  made.push(folder);
  return folder;
}

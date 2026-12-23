import { cleanupOwnedDisposableDb, getRegisteredOwnedDisposableDb } from './disposable-db';

export default async function globalTeardown(): Promise<void> {
  await cleanupOwnedDisposableDb(getRegisteredOwnedDisposableDb());
}

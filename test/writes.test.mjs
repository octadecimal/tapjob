import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { cellUpdates, reconcileAppend } from '../skills/shared/lib/writes.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { records, jobRecord, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const headers = Object.keys(TABS.Jobs.columns);
const extra = (n) => jobRecord('A', { jobId: ids.make(600 + n), postingId: `X-${n}`, url: `https://jobs.example.test/x${n}`, employer: `=HYPERLINK("x")` });
const readJobs = async (services) => parseTable('Jobs', (await readSnapshot(services, ['Jobs'])).tabs.Jobs.pages.flatMap((p) => p.values));

test('paging past a read limit returns every row', async () => {
  const services = createPracticeServices(records(), { rowsPerRead: 3 });
  const store = loadStore(await readSnapshot(services));
  assert.equal(store.jobs.length, 8);
  assert.ok(services.log.reads.filter((r) => r.tab === 'Jobs').length >= 3);
  assert.deepEqual(services.log.writes, []);
});

test('an interrupted append is reconciled by ID before anything is retried', async () => {
  const services = createPracticeServices(records(), { rowsPerRead: 4, failAfterRows: 2 });
  const intended = [1, 2, 3].map(extra);
  await assert.rejects(services.sheet.appendRecords('Jobs', intended));
  const result = reconcileAppend('Jobs', intended, (await readJobs(services)).records);
  assert.deepEqual(result, { landed: [intended[0].jobId, intended[1].jobId], missing: [intended[2].jobId], conflicting: [] });
  await services.sheet.appendRecords('Jobs', intended.slice(2));
  assert.equal((await readJobs(services)).records.length, 11);
  const changed = reconcileAppend('Jobs', [{ ...intended[0], title: 'Another' }], (await readJobs(services)).records);
  assert.deepEqual(changed.conflicting, [intended[0].jobId]);
});

test('updates find the record by ID and touch only the named owned cells', async () => {
  const services = createPracticeServices(records(), { rowsPerRead: 100, columns: { Jobs: [...headers].reverse().concat('myNotes') } });
  const table = await readJobs(services);
  const updates = cellUpdates('Jobs', table, ids.job.C, { dismissed: true, selected: false });
  assert.deepEqual(updates.map((u) => u.header), ['dismissed', 'selected']);
  await services.sheet.updateCells(updates);
  const after = (await readJobs(services)).records.find((j) => j.jobId === ids.job.C);
  assert.equal(after.dismissed, true);
  assert.equal(after.employer, 'Employer C');
  assert.throws(() => cellUpdates('Jobs', table, ids.make(999), { selected: false }), (e) => e.code === 'NOT_FOUND');
  assert.throws(() => cellUpdates('Jobs', table, ids.job.C, { jobId: ids.make(999) }), (e) => e.code === 'MALFORMED');
  assert.throws(() => cellUpdates('Jobs', table, ids.job.C, { myNotes: 'x' }), (e) => e.code === 'MALFORMED');
  assert.throws(() => cellUpdates('Jobs', table, ids.job.C, { checkedAt: 'yesterday' }), (e) => e.code === 'MALFORMED');
});

test('practice mail only counts', async () => {
  const services = createPracticeServices(records());
  await services.mail.send({ to: 'hiring@employer-b.example.test', sentAt: NOW });
  assert.equal(services.log.sends.length, 1);
  assert.deepEqual(services.log.mailReads, []);
});

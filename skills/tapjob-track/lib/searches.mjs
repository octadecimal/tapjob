// Which mail to search for what earlier attempts left open. Read-only.
import { openSheet } from '../../shared/lib/context.mjs';
import { unfinished, usable } from '../../shared/lib/evidence.mjs';
import { mailSearches } from '../../shared/lib/mail-search.mjs';
import { readProof } from '../../shared/lib/proof.mjs';
import { DISPATCHED, RESOLVED_NEGATIVE } from '../../shared/lib/states.mjs';
import { attemptedAt } from './receipts.mjs';

// Answers { queries, unchecked, search: { from, through } } for `reconcile`.
export function searches(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { store, root, now } = context;
  const open = unfinished(context);
  const about = store.applications
    .filter((row) => open.includes(row.applicationId) || (row.state !== 'confirmed' && row.attemptedAt && [...DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state)))
    .map((row) => {
      const job = store.jobs.find((j) => j.jobId === row.jobId);
      const proof = open.includes(row.applicationId) ? readProof(root, row.applicationId) : null;
      // An attempt cut short may have its time only on this machine.
      const times = [attemptedAt(row), ...[proof?.begun, proof?.pending].map((part) => Date.parse(usable(part)?.at))].filter(Number.isFinite);
      const byMail = row.channel === 'email';
      return { employer: job.employer, urls: [job.url, ...(byMail ? [] : [row.destination])], addresses: byMail ? [row.destination] : [], since: new Date(Math.min(...times)).toISOString() };
    });
  const from = about.map((one) => one.since).sort()[0]?.replace('.000Z', 'Z') ?? now;
  return { ok: true, ...mailSearches(about), search: { from, through: now } };
}

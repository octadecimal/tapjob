// Which mail to search for what earlier attempts left open. Read-only.
import { mailRun, openSheet } from '../../shared/lib/context.mjs';
import { unfinished, usable } from '../../shared/lib/evidence.mjs';
import { inMailbox, mailSearches } from '../../shared/lib/mail-search.mjs';
import { mailboxFirst } from '../../shared/lib/mailbox.mjs';
import { readProof } from '../../shared/lib/proof.mjs';
import { DISPATCHED, RESOLVED_NEGATIVE } from '../../shared/lib/states.mjs';
import { attemptedAt, CLOCK_AHEAD_SECONDS, canConfirmManual } from './receipts.mjs';

// What to search for about one attempt. An attempt cut short may have its time only
// on this machine. It starts early enough for an answer that looks older.
export function aboutAttempt(row, store, proof = null) {
  const job = store.jobs.find((j) => j.jobId === row.jobId);
  const times = [attemptedAt(row), ...[proof?.begun, proof?.pending].map((part) => Date.parse(usable(part)?.at))].filter(Number.isFinite);
  const byMail = row.channel === 'email';
  return { employer: job.employer, urls: [job.url, ...(byMail ? [] : [row.destination])], addresses: byMail ? [row.destination] : [], since: new Date(Math.min(...times) - CLOCK_AHEAD_SECONDS * 1000).toISOString() };
}

// The attempts that mail may still say something about.
export function waitingForMail(context) {
  const open = unfinished(context);
  return context.store.applications.filter((row) => open.includes(row.applicationId)
    || (row.state !== 'confirmed' && row.attemptedAt && [...DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state))
    || canConfirmManual(row, context.store, context.now));
}

// Answers { queries, unchecked, search: { from, through } } for `reconcile`. In Claude
// Code also `mailbox`, the searches that show whose mailbox it is, when that is due.
export function searches(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { store, root, now, profile, session } = context;
  const open = unfinished(context);
  const about = waitingForMail(context)
    .map((row) => aboutAttempt(row, store, open.includes(row.applicationId) ? readProof(root, row.applicationId) : null));
  const from = about.map((one) => one.since).sort()[0]?.replace('.000Z', 'Z') ?? now;
  const { queries, unchecked } = mailSearches(about);
  return { ok: true, ...(queries.length && mailboxFirst(mailRun(context))), queries: queries.map((query) => inMailbox(query, profile.mailbox, session)), unchecked, search: { from, through: now }, then: 'Send `search` to `reconcile` with `"complete"` added: true only when every page of every search was read and `unchecked` is empty, else false.' };
}

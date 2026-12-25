// The receipt report, in the shared layout. It counts only what the Sheet shows.
import { LABELS, DISPATCHED, currentAttempt, displayState } from '../../shared/lib/states.mjs';
import { renderScreen, external } from '../../shared/lib/render.mjs';
import { attemptedAt, dueForCheck } from './receipts.mjs';

export function clock(now, timeZone) {
  const format = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? 'UTC' });
  return `${format.format(new Date(now))}${timeZone ? '' : ' UTC'}`;
}
const day = (time, timeZone) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(new Date(time));

const nameOf = (job) => [job.employer, job.title].filter(Boolean).map((v) => external(v, 60)).join(' · ');

export function trackScreen({ store, profile, now }, { search, stuck, first = [] }) {
  const { timeZone } = profile;
  const shown = [];
  for (const job of store.jobs) {
    const { row, conflict, sent } = currentAttempt(store.applications.filter((a) => a.jobId === job.jobId));
    if (row && DISPATCHED.includes(row.state)) shown.push({ job, row, label: displayState(row, job).label, accepted: sent.length > 1 && !conflict });
  }
  // Two attempts the person already looked at and accepted are not asked about.
  const due = shown.filter(({ row, accepted }) => !accepted && dueForCheck(row, now));
  const waiting = shown.filter(({ row }) => row.state === 'uncertain').length - due.length;
  const unclear = store.replies.filter((reply) => reply.match === 'ambiguous').length;

  const items = [];
  for (const { symbol, label } of LABELS) {
    const count = shown.filter((entry) => entry.label === label).length;
    if (count) items.push(`${symbol} ${label} · ${count}`);
  }
  if (!shown.length) items.push('No applications have been sent yet');
  if (search?.complete !== true) items.push('Mail was not checked completely · receipts may be missing');
  if (unclear) items.push(`Mail that fits more than one application, or none clearly · ${unclear} · nothing was upgraded`);
  if (stuck) items.push(`! Records on this machine that the Sheet does not explain · ${stuck} · nothing will be sent until someone looks`);

  if (first.length) items.push(`! Check first · ${first.length} · nothing will be sent until this is settled`);

  const actions = [];
  if (first.length) actions.push('Look for each job to check first on the employer’s site, then say what you see.');
  if (due.length) actions.push('Look for each job without a receipt on the employer’s site, then say whether it went through.');
  if (stuck) actions.push('Ask whoever set up Tapjob to look at the unexplained records.');
  if (search?.complete !== true || waiting || !due.length) actions.push('Say “check my receipts” again later.');
  actions.push('Say “what’s my status?” for the full counts.');

  return renderScreen({
    skill: 'Track', context: ['Receipts'], time: clock(now, timeZone), items, actions,
    tables: [{
      headers: ['Check first', 'Why'],
      rows: first.map(({ jobId, why }) => [nameOf(store.jobs.find((job) => job.jobId === jobId)), why]),
    }, {
      headers: ['No receipt after two days', 'Tried on'],
      rows: due.map(({ job, row }) => [nameOf(job), day(attemptedAt(row), timeZone)]),
    }],
  });
}

export const refusalScreen = (reason, { now, timeZone }) => renderScreen({
  skill: 'Track', context: ['Receipts'], time: clock(now, timeZone), items: ['! Receipts could not be checked', external(reason.replace(/\.$/, '')), 'Nothing was changed'],
  actions: ['Say “check my receipts” to try again.', 'Say “what’s my status?” to see what is recorded.'],
});

// Runs the rehearsal and compares every outcome with sites.mjs.
//
//   node --import ./practice/apply/guard.mjs practice/apply/check.mjs [--prompt-minutes 10]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rehearse } from './rehearsal.mjs';
import { LETTER, PERSON, othersOf } from './sites.mjs';

const at = process.argv.indexOf('--prompt-minutes');
const promptMinutes = at > 0 ? Number(process.argv[at + 1]) : 0;
const result = await rehearse({ promptMinutes, say: promptMinutes ? (line) => console.log(line) : () => {} });
const resume = createHash('sha256').update(result.resume).digest('hex');
const values = { phone: PERSON.phone, referral: PERSON.referral, certify: 'on', letter: LETTER };
const eligible = result.jobs.filter((job) => job.end !== null && job.end !== 'parked' && job.end !== 'queued');

for (const job of result.jobs) {
  assert.equal(result.afterAway[job.key], job.away, `${job.key} after Away`);
  assert.equal(result.end[job.key], job.end, `${job.key} at the end`);
  // One action for each eligible job, none for any other.
  assert.equal(result.clicks.get(job.key) ?? 0, eligible.includes(job) ? 1 : 0, `${job.key} clicks`);
  const posts = result.posts.get(job.key) ?? [];
  assert.equal(posts.length, job.posts, `${job.key} applications received`);
  if (!job.posts) continue;
  // The exact payload: nothing missing, nothing extra, marketing unticked.
  const extra = Object.fromEntries(job.fields.filter((f) => values[f] !== undefined).map((f) => [f, values[f]]));
  // What is about a reference or an employer stays blank.
  for (const field of [...othersOf(job), ...(job.fields.includes('employer') ? ['company'] : [])]) extra[field] = '';
  // The invisible challenge's own field, left empty without its script.
  const { 'g-recaptcha-response': token = '', ...sent } = posts[0];
  assert.equal(token, '', job.key);
  assert.deepEqual(sent, { name: PERSON.name, email: PERSON.mailbox, ...(job.noUpload ? {} : { resume }), ...extra }, `${job.key} payload`);
}
assert.ok(result.jobs.length >= 12);
// Submit is the person's only where they have a challenge to solve.
assert.deepEqual(result.handoffs.toSorted(), ['captcha', 'solveSends']);
assert.equal(result.awayOrder.filter((key) => key === 'trimmed' || key === 'unticked').length, 0, 'an opted-out job was handed out');
// One shared question, asked once, released both forms and the challenge.
assert.equal(result.questions.filter((q) => q.question === 'Phone').length, 1);
assert.equal(result.questions.find((q) => q.question === 'Phone').jobs, 3);
assert.equal(new URL(result.verified).hostname, '127.0.0.1');
assert.deepEqual(result.prompts, ['signIn']);
assert.equal(result.sends, 0);
assert.deepEqual(result.leaks, [], 'a secret was saved');
assert.match(result.screens.status, /✓✓ Confirmed · 2/);
assert.match(result.screens.final, /✓ Submitted · 11/);
console.log(`rehearsal matches fixture truth: ${result.jobs.length} synthetic jobs, ${eligible.length} single actions, ${result.minutes.toFixed(1)} minutes`);

// The guard as Claude Code runs it: before and after every tool. It asks the
// launcher (google.mjs), and whatever goes wrong here is a refusal. The connector
// tools and the web are not on the allowed list either, so without an answer they stay
// refused. A page of the web has to wait its turn, so that the answer may take long.
import { readFileSync } from 'node:fs';

const { TAPJOB_WORLD_URL: url, TAPJOB_HOOK_TOKEN: token } = process.env;
const deny = (why) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } });
let first = true;
let answer;
try {
  const event = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  first = !['PostToolUse', 'PostToolUseFailure'].includes(event.hook_event_name);
  const response = await fetch(`${url}/hook`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(event), signal: AbortSignal.timeout(170000) });
  if (!response.ok) throw new Error('refused');
  ({ answer } = await response.json());
  if (answer === undefined) throw new Error('no answer');
} catch {
  answer = first ? deny('The practice guard could not answer, so this call was not made.') : null;
}
if (answer) process.stdout.write(JSON.stringify(answer));

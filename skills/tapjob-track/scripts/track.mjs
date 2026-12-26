// Run control and receipt checks. See ../SKILL.md for the order and the input.
import { start, heartbeat, stop, stopped } from '../../shared/lib/run.mjs';
import { reconcile, reconciled } from '../lib/reconcile.mjs';
import { searches } from '../lib/searches.mjs';
import { refusalScreen } from '../lib/screen.mjs';
import { runCli } from '../../shared/lib/cli.mjs';

runCli(import.meta.url, { start, heartbeat, stop, stopped, searches, reconcile, reconciled }, (step, result, env, input) => (
  // What only the caller can put right is not shown to the person.
  result.ok || result.missing || result.again || result.misused ? result : { ...result, screen: refusalScreen(result.reason, { now: env.now, tabs: input.tabs }) }
));

// Run control and receipt checks. See ../SKILL.md for the order and the input.
import { start, heartbeat, stop, stopped } from '../lib/run.mjs';
import { reconcile, reconciled } from '../lib/reconcile.mjs';
import { refusalScreen } from '../lib/screen.mjs';
import { runCli } from '../lib/cli.mjs';

runCli(import.meta.url, { start, heartbeat, stop, stopped, reconcile, reconciled }, (step, result, env) => (
  result.ok ? result : { ...result, screen: refusalScreen(result.reason, env) }
));

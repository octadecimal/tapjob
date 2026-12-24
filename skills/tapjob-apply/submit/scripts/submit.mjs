// One step of a run or of a submission. See ../guide.md for the order and input.
import { runCli } from '../../../shared/lib/cli.mjs';
import { start, heartbeat, stop, stopped } from '../../../shared/lib/run.mjs';
import { begin, record, dispatch, finish, close, abort } from '../lib/attempt.mjs';
import { planRetry } from '../lib/retry.mjs';

runCli(import.meta.url, { start, heartbeat, stop, stopped, begin, record, dispatch, finish, close, abort, retry: planRetry });

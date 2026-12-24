// One step of a submission. See ../guide.md for the order and the input.
import { begin, record, dispatch, finish, close, abort } from '../lib/attempt.mjs';
import { planRetry } from '../lib/retry.mjs';
import { runCli } from '../../../tapjob-track/lib/cli.mjs';

runCli(import.meta.url, { begin, record, dispatch, finish, close, abort, retry: planRetry });

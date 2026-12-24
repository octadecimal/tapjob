// One step of the approved batch. See ../SKILL.md for the order and input.
import { runCli } from '../../shared/lib/cli.mjs';
import { approve, ready, cancel, next, block, park, answer, verify, report } from '../lib/batch.mjs';

runCli(import.meta.url, { approve, ready, cancel, next, block, park, answer, verify, report });

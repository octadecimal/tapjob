// One step of the approved batch. See ../SKILL.md for the order and input.
import { runCli } from '../../shared/lib/cli.mjs';
import { offer, approve, ready, history, cancel, next, block, park, answer, verify, report } from '../lib/batch.mjs';

runCli(import.meta.url, { offer, approve, ready, history, cancel, next, block, park, answer, verify, report });

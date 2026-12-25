// Preloaded into what the agent's process starts with Node. The skills' own hook has
// to look for this machine's lock where the practice scripts keep it, in the practice
// home. The agent keeps the real home, because its sign-in is there.
import { basename } from 'node:path';

const { TAPJOB_HOOK_HOME: home } = process.env;
if (home && basename(process.argv[1] ?? '') === 'keep-read.mjs') Object.assign(process.env, { USERPROFILE: home, HOME: home });

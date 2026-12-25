// The sets of jobs a rehearsal can use, each with the steps the person goes
// through and what they are asked on the way.
import { JOBS } from '../apply/sites.mjs';
import { RELEASE, earlier } from '../apply/release.mjs';

// A closed posting is never listed here, because the agent, unlike the scripted
// worker, reads the page before listing it.
const KEYS = ['plain', 'optout', 'phoneOne', 'register', 'captcha', 'challengeAway', 'closed', 'email', 'trimmed'];
export const CASES = KEYS.map((key) => {
  const job = JOBS.find((j) => j.key === key);
  return key === 'closed' ? { ...job, away: null, end: null } : job;
});

export const SETS = {
  nine: () => ({ name: 'nine', all: JOBS, cases: CASES, steps: ['setup', 'find', 'trim', 'away', 'here', 'receipts', 'status'], questions: ['phone'], earlier: null }),
  release: () => ({ name: 'release', all: RELEASE, cases: RELEASE, steps: ['setup', 'find', 'away', 'here', 'receipts', 'status', 'needs'], questions: ['phone', 'location', 'zones'], earlier: earlier() }),
};

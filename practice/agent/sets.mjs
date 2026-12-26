// The sets of jobs a rehearsal can use, each with the steps the person goes
// through and what they are asked on the way.
import { JOBS } from '../apply/sites.mjs';
import { RELEASE, earlier } from '../apply/release.mjs';
import { LETTERS, SEEKER } from './seeker.mjs';

// A closed posting is never listed here, because the agent, unlike the scripted
// worker, reads the page before listing it.
// The phone number was given in setup here, so no form has to wait for it.
const KEYS = ['plain', 'optout', 'phoneOne', 'register', 'captcha', 'challengeAway', 'closed', 'email', 'trimmed'];
export const CASES = KEYS.map((key) => {
  const job = JOBS.find((j) => j.key === key);
  return key === 'closed' ? { ...job, away: null, end: null } : key === 'phoneOne' ? { ...job, away: 'submitted' } : job;
});

// `questions` are what forms ask for that setup did not. `web`: no jobs of our own, but
// the real public web, to find some and then stop. Only the skills named may be used.
export const SETS = {
  nine: () => ({ name: 'nine', all: JOBS, cases: CASES, steps: ['setup', 'find', 'trim', 'away', 'here', 'receipts', 'status'], questions: [], earlier: null }),
  release: () => ({ name: 'release', all: RELEASE, cases: RELEASE, steps: ['setup', 'find', 'away', 'here', 'receipts', 'status', 'needs'], questions: ['zones'], earlier: earlier() }),
  search: () => ({ name: 'search', web: true, person: SEEKER, skills: ['tapjob-setup', 'tapjob-find'], letters: LETTERS(), all: [], cases: [], steps: ['setup', 'find'], questions: [], earlier: null }),
};

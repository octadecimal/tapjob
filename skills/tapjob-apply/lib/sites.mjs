// Which sites to keep off, over every run on record.
export const hostOf = (address) => {
  try {
    return new URL(address).host.toLowerCase();
  } catch {
    return '';
  }
};

// Sites limit visits by the hour or by the day, so a day outlasts both, and
// trying again sooner only looks like more of what they blocked.
export const BLOCK_HOURS = 24;
export const blockOver = (since, now) => Date.parse(now) - Date.parse(since) >= BLOCK_HOURS * 3600000;

// A site is a host or an address, and covers the hosts below it. One that
// cannot be read covers everything.
const covers = (site, host) => {
  if (typeof site !== 'string') return true;
  const name = hostOf(site) || site.trim().toLowerCase();
  return host === name || host.endsWith(`.${name}`);
};

// blocked(host): whether to keep off it now. rested(host, since): whether a row
// parked for it then may go on, because the block behind it is over or the person
// asked to try the site again. Ask it only of a site that is not blocked.
export function siteBlocks(profile, { now, runId }) {
  const runs = Object.entries(profile).filter(([key]) => key.startsWith('run/')).map(([key, run]) => ({ own: key === `run/${runId}`, ...run }));
  const retried = (host, since) => runs.some((run) => Object.entries(run.retried ?? {}).some(([site, at]) => covers(site, host) && !(Date.parse(at) < Date.parse(since))));
  const blocks = runs.flatMap((run) => (run.blockedSites ?? []).map((site) => ({ site, at: run.blockedAt?.[site] ?? run.lastAt ?? run.startedAt, own: run.own })));
  return {
    // A block of this run holds to its end, also when its time is not known.
    blocked: (host) => blocks.some(({ site, at, own }) => covers(site, host) && (own || (at && !blockOver(at, now))) && !(at && retried(host, at))),
    rested: (host, since) => blockOver(since, now) || retried(host, since) || blocks.some(({ site, at }) => covers(site, host) && at && !blockOver(at, since)),
  };
}

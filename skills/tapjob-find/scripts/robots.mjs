// A site's robots rules, as RFC 9309 means them. Pure.

export function robotsOf(text) {
  const groups = [];
  let open = false;
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const [, key, value] = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line.replace(/(^|\s)#.*$/, '')) ?? [];
    if (!key) continue;
    const name = key.toLowerCase();
    if (name === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [], delay: 0 });
      groups.at(-1).agents.push(value.toLowerCase());
      open = true;
    } else if (groups.length && ['allow', 'disallow', 'crawl-delay'].includes(name)) {
      open = false;
      if (name === 'crawl-delay') groups.at(-1).delay = Math.max(Number(value) || 0, groups.at(-1).delay);
      else if (value) groups.at(-1).rules.push({ allow: name === 'allow', path: value });
    }
  }
  return groups;
}
const matching = (pattern) => new RegExp(`^${pattern.replace(/\$$/, '').split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${pattern.endsWith('$') ? '$' : ''}`);
// Whether a reader of this name may have the path, and how long to wait between pages.
// The longest rule counts, and of two as long the one that allows.
export function robotsSay(groups, agent, path) {
  const named = groups.filter(({ agents }) => agents.some((one) => one !== '*' && agent.toLowerCase() === one));
  const own = named.length ? named : groups.filter(({ agents }) => agents.includes('*'));
  const rule = own.flatMap(({ rules }) => rules).filter(({ path: pattern }) => matching(pattern).test(path))
    .toSorted((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
  return { allowed: rule?.allow ?? true, delay: Math.max(0, ...own.map(({ delay }) => delay)) };
}

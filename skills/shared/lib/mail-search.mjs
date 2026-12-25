// The only searches of a mailbox a skill may make, ready to use. Each one names
// the employers it is about and the sites their mail comes from, and starts at
// the first attempt. They are Gmail searches, with the time in the query itself.
const GMAIL_LIMIT = 1200;
// Application systems that send mail from another domain than their forms.
const SENDS_FOR = { 'greenhouse-mail.io': 'greenhouse.io', 'myworkday.com': 'myworkdayjobs.com' };
export const SHARED_MAIL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com'];
// Setup has the person make these two alerts, and only they count.
export const ALERT_SEARCH = 'from:(linkedin.com OR indeed.com)';

// The part of a host that one organization controls, near enough: two labels,
// or three below a short country suffix such as co.uk.
export function site(host) {
  if (/^[\d.]+$/.test(host)) return host;
  const labels = host.toLowerCase().split('.');
  const short = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3;
  const name = labels.slice(short ? -3 : -2).join('.');
  return SENDS_FOR[name] ?? name;
}
export const siteOfUrl = (url) => {
  try {
    return site(new URL(url).hostname) || null;
  } catch {
    return null;
  }
};
export const company = (name) => name.replace(/[\s,]+(inc|llc|ltd|limited|corp|corporation|gmbh|plc)\.?$/i, '');

// A posting supplies the name and address, so neither may bring an operator.
const phrase = (text) => {
  const plain = String(text ?? '').replace(/[^\p{L}\p{M}\p{N} .&'’+-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(plain) ? [`"${plain}"`] : [];
};
const domains = (name) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name ?? '') ? [name, ...Object.keys(SENDS_FOR).filter((from) => SENDS_FOR[from] === name)] : []);
const ofAddress = (address) => {
  const [, domain] = /^[a-z0-9._+-]+@([a-z0-9.-]+)$/i.exec(address) ?? [];
  if (!domain) return [];
  // The address itself finds what a mail system says about a message to it.
  return [...(SHARED_MAIL.includes(domain.toLowerCase()) ? [`from:${address}`] : domains(site(domain)).map((d) => `from:${d}`)), `"${address}"`];
};
const after = (since) => (Number.isFinite(Date.parse(since)) ? ` after:${Math.floor(Date.parse(since) / 1000)}` : '');

// about: [{ employer?, urls?, addresses?, since? }]. sent: also what the person
// wrote to them.
export function mailSearches(about, { sent = false } = {}) {
  const groups = [];
  for (const { employer, urls = [], addresses = [], since } of [...about].sort((a, b) => String(a.since ?? '').localeCompare(String(b.since ?? '')))) {
    const from = urls.flatMap((url) => domains(siteOfUrl(url)));
    const terms = [...phrase(company(String(employer ?? ''))), ...from.map((d) => `from:${d}`), ...(sent ? from.map((d) => `to:${d}`) : []), ...addresses.flatMap(ofAddress)];
    if (!terms.length) continue;
    let group = groups.at(-1);
    const all = new Set([...group?.terms ?? [], ...terms]);
    // Each group starts at its first attempt, which is its earliest.
    if (group && [...all].join(' OR ').length <= GMAIL_LIMIT - 30) group.terms = all;
    else groups.push(group = { terms: new Set(terms), since });
  }
  return groups.map(({ terms, since }) => `(${[...terms].join(' OR ')})${after(since)}`);
}

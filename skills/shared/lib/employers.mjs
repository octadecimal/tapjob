// What an employer is called, and which part of a host is theirs. Every search,
// comparison and check of a sender takes both from here, so they agree.

const ENDINGS = ['inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'gmbh', 'plc'];
export const nameWords = (name) => String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function employerKey(name) {
  const words = nameWords(name);
  if (words.length > 1 && words[0] === 'the') words.shift();
  while (words.length > 1 && ENDINGS.includes(words.at(-1))) words.pop();
  if (!words.length) throw new Error('An employer needs a name.');
  return words.join('-');
}

// The name as written, without the endings its key leaves out.
export function company(name) {
  let left = String(name ?? '').trim();
  if (!nameWords(left).length) return '';
  for (;;) {
    const shorter = left.replace(/[\s,]+[^\s,]+$/u, '');
    if (shorter === left || !nameWords(shorter).length || employerKey(shorter) !== employerKey(left)) return left.replace(/[\s,]+$/u, '');
    left = shorter;
  }
}

// Names under which anybody can register, such as co.uk. The first are used
// below many countries, the others below the one they are listed with.
const ANYWHERE = ['ac', 'co', 'com', 'edu', 'gov', 'net', 'org'];
const BY_COUNTRY = {
  at: 'gv or', au: 'asn id', br: 'blog eco emp eng ind jus leg', es: 'gob nom', fr: 'asso gouv', hk: 'idv', id: 'biz go my or sch web', il: 'k12 muni', in: 'firm gen ind nic res',
  jp: 'ad ed go gr lg ne or', ke: 'go ne or', kr: 'go ne or pe re', mx: 'gob', ar: 'gob', cl: 'gob', nz: 'geek gen govt iwi maori school', pl: 'biz info', th: 'go in mi or', tr: 'bel gen k12 web',
  tw: 'idv', tz: 'go ne or', ug: 'go ne or', uk: 'ltd me nhs plc police sch', za: 'law nom web',
};
export function isSuffix(domain) {
  const [name, country, ...more] = domain.split('.');
  return country === undefined || (more.length === 0 && country.length === 2 && (ANYWHERE.includes(name) || (BY_COUNTRY[country]?.split(' ').includes(name) ?? false)));
}

// Application systems that send mail from another domain than their forms.
export const SENDS_FOR = { 'greenhouse-mail.io': 'greenhouse.io', 'myworkday.com': 'myworkdayjobs.com' };
// Shared hiring systems whose sender domain alone says nothing about which employer it is for.
export const HIRING_SYSTEMS = new Set([
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workable.com', 'smartrecruiters.com',
  'myworkdayjobs.com', 'myworkdaysite.com', 'icims.com', 'jobvite.com', 'taleo.net',
  'bamboohr.com', 'breezy.hr', 'recruitee.com', 'teamtailor.com', 'applytojob.com',
  'personio.com', 'personio.de', 'rippling.com', 'paylocity.com', 'paycomonline.net', 'ultipro.com',
  'dayforcehcm.com', 'adp.com', 'oraclecloud.com', 'successfactors.com', 'eightfold.ai', 'jazz.co',
  'jazzhr.com', 'pinpointhq.com', 'comeet.com', 'dover.com', 'gem.com', 'wellfound.com',
]);
// Where anybody can have an address, so the domain says nothing about who writes.
export const SHARED_MAIL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com'];

// The part of a host one organization registered.
export function site(host) {
  const plain = host.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(plain)) return plain;
  const labels = plain.split('.');
  const name = labels.slice(isSuffix(labels.slice(-2).join('.')) ? -3 : -2).join('.');
  return SENDS_FOR[name] ?? name;
}
// Null where that part says nothing about the employer.
export const siteOfUrl = (url) => {
  try {
    const name = site(new URL(url).hostname);
    return name && !isSuffix(name) && !SHARED_MAIL.includes(name) ? name : null;
  } catch {
    return null;
  }
};

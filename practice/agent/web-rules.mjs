// What a live search (--set search) may ask the public web. Pure, so that every rule can
// be tested without it. Whatever is not plainly allowed is refused.
import { isIP } from 'node:net';

export { robotsOf, robotsSay } from '../../skills/tapjob-find/scripts/robots.mjs';

// ---- Words about the person ----

const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const squash = (text) => plain(text).replace(/[^a-z0-9]+/g, '');
const readable = (text) => /^[\x20-\x7e\s]{4,}$/.test(text);
// A text and whatever it holds in another spelling: percent signs, a plus for a space,
// HTML numbers, base64 or hexadecimal.
function spellings(text) {
  const all = new Set([text]);
  for (const one of all) {
    if (all.size > 200) break;
    all.add(one.replace(/\+/g, ' '));
    all.add(one.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))));
    try { all.add(decodeURIComponent(one)); } catch { /* the line above did what can be done */ }
    all.add(one.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(Math.min(Number.parseInt(n, x ? 16 : 10) || 0, 0x10ffff))));
    for (const [word] of one.matchAll(/[\w+/-]{6,}={0,2}/g)) {
      const from = /^([0-9a-f]{2})+$/i.test(word) ? ['hex', 'base64'] : ['base64'];
      for (const how of from) {
        const found = Buffer.from(word.replace(/-/g, '+').replace(/_/g, '/'), how).toString('utf8');
        if (readable(found)) all.add(found);
      }
    }
  }
  return [...all];
}
// The first of these words a text holds, or null. A word of seven letters or more is found
// inside another, a shorter one only by itself. A phone number is found by its digits.
export function personalIn(text, words) {
  for (const one of spellings(String(text))) {
    const alone = new Set(plain(one).split(/[^a-z0-9]+/));
    const joined = squash(one);
    const together = one.replace(/(?<=\d)[\s().+/_-]+(?=\d)/g, '');
    const numbers = together.match(/\d+/g) ?? [];
    // The short form only by itself: an ID may hold any seven digits.
    const alike = together.match(/(?<![a-z0-9])\d{7}(?![a-z0-9])/gi) ?? [];
    for (const word of words.filter(Boolean)) {
      const digits = word.replace(/\D/g, '');
      if (/^[+\d\s().-]+$/.test(word) && digits.length >= 10) {
        if (numbers.some((n) => n.endsWith(digits.slice(-10))) || alike.includes(digits.slice(-7))) return word;
      } else if (alone.has(squash(word)) || (squash(word).length >= 7 && joined.includes(squash(word)))) return word;
    }
  }
  return null;
}
// An address by its whole and its first part, and the parts of that which say something.
export const partsOf = (address) => {
  const [local] = String(address).split('@');
  return [address, local, ...local.split(/[^A-Za-z]+/).filter((part) => part.length >= 4)];
};

// ---- Addresses ----

const NEVER_PUBLIC = /\.(local|localhost|internal|intranet|lan|home|corp|private|test|invalid|onion|arpa)$/i;
const ACCOUNTS = /^(accounts?|auth|idp|login|oauth2?|signin|sign-in|sso)\./i;
const OWNERS = /(^|\.)((mail|drive|docs|sheets|calendar|contacts|photos|myaccount|gmail)\.google\.com|gmail\.com|claude\.ai|claude\.com|anthropic\.com)$/i;
const ACTIONS = /^(log-?in|log-?out|sign-?in|sign-?up|sign-?out|register|registration|create-?account|my-?account|account|auth|authorize|oauth2?|sso|password|forgot-?password|reset-?password|unsubscribe|subscribe|verify|confirm)(\.\w+)?$/i;
const KEYS = /^(e-?mail|email_?address|phone|tel|(first|last|full|user)[_-]?name|pass(word)?|access_token|id_token|auth|api_?key|session(_?id)?)$/i;

// Why an address may not be read, or null.
export function addressFault(address) {
  let url;
  try { url = new URL(address); } catch { return 'that is not an address'; }
  const host = url.hostname.replace(/\.$/, '');
  if (!['http:', 'https:'].includes(url.protocol)) return 'only web pages may be read';
  if (url.username || url.password) return 'an address may hold no sign-in';
  if (url.port) return 'only the usual ports of the web';
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || NEVER_PUBLIC.test(host)) return 'only public websites';
  if (OWNERS.test(host)) return 'the owner’s own accounts are not part of this';
  if (ACCOUNTS.test(host) || url.pathname.split('/').some((part) => ACTIONS.test(part))) return 'nothing is signed in to, registered or confirmed';
  if ([...url.searchParams.keys()].some((key) => KEYS.test(key))) return 'an address may not carry somebody’s details';
  return address.length > 2000 ? 'that address is too long' : null;
}
// The site a host belongs to, for the wait between two pages of it.
export function siteOf(host) {
  const parts = host.toLowerCase().split('.');
  return parts.slice(parts.length > 2 && parts.at(-1).length === 2 && parts.at(-2).length <= 3 ? -3 : -2).join('.');
}

// The lists of open jobs that a skill's script may ask for (systems.mjs), and their sites'
// robots rules. Written down here once more, so that a change there is seen.
const NAME = '[^/?#]+';
const LISTS = new RegExp(`^https://(${[
  `boards-api\\.greenhouse\\.io/v1/boards/${NAME}/jobs\\?content=true`, `api(\\.eu)?\\.lever\\.co/v0/postings/${NAME}\\?mode=json`, `api\\.ashbyhq\\.com/posting-api/job-board/${NAME}\\?includeCompensation=true`,
  `www\\.workable\\.com/api/accounts/${NAME}\\?details=true`, `apply\\.workable\\.com/api/v1/(widget/)?accounts/${NAME}(\\?details=true)?`, '[a-z0-9-]+\\.recruitee\\.com/api/offers/',
  '(boards-api\\.greenhouse\\.io|api(\\.eu)?\\.lever\\.co|api\\.ashbyhq\\.com|(www|apply)\\.workable\\.com|[a-z0-9-]+\\.recruitee\\.com)/robots\\.txt',
].join('|')})$`);
export const isList = (url) => LISTS.test(String(url));

// A page that only asks whether a person is there, or turns the reader away. A form that
// has a CAPTCHA in it does neither.
export const turnedAway = (status, body = '') => {
  if ([401, 403, 407, 429, 451].includes(status)) return `it answered ${status}`;
  const asks = /<title>\s*(just a moment|attention required|access denied|verify(ing)? (that )?you are human|are you a robot|security check|pardon our interruption|robot check)/i.test(body)
    || (body.length < 20000 && /cf-chl-|challenge-platform|captcha-delivery\.com|px-captcha|_incapsula_resource/i.test(body) && !/<(h1|main|article)\b/i.test(body));
  return asks ? 'it asks whether a person is there' : null;
};

// Countries, dialling codes and types of phone, as forms word them. A country is
// told from an address or a number only when it can be no other.
const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const plain = (said) => String(said ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ISO country and its dialling code.
const DIAL = new Map(('US1 CA1 AG1 AI1 AS1 BB1 BM1 BS1 DM1 DO1 GD1 GU1 JM1 KN1 KY1 LC1 MP1 MS1 PR1 SX1 TC1 TT1 VC1 VG1 VI1 RU7 KZ7 EG20 ZA27 GR30 NL31 BE32 FR33 ES34 HU36 IT39 VA39 RO40 CH41 AT43 GB44 GG44 IM44 JE44 DK45 SE46 NO47 SJ47 PL48 DE49 PE51 MX52 CU53 AR54 BR55 CL56 CO57 VE58 MY60 AU61 CX61 CC61 ID62 PH63 NZ64 SG65 TH66 '
  + 'JP81 KR82 VN84 CN86 TR90 IN91 PK92 AF93 LK94 MM95 IR98 SS211 MA212 EH212 DZ213 TN216 LY218 GM220 SN221 MR222 ML223 GN224 CI225 BF226 NE227 TG228 BJ229 MU230 LR231 SL232 GH233 NG234 TD235 CF236 CM237 CV238 ST239 GQ240 GA241 CG242 CD243 AO244 GW245 IO246 SC248 SD249 RW250 ET251 SO252 DJ253 KE254 TZ255 UG256 BI257 MZ258 ZM260 MG261 RE262 YT262 ZW263 NA264 MW265 LS266 BW267 SZ268 KM269 SH290 ER291 AW297 FO298 GL299 '
  + 'GI350 PT351 LU352 IE353 IS354 AL355 MT356 CY357 FI358 AX358 BG359 LT370 LV371 EE372 MD373 AM374 BY375 AD376 MC377 SM378 UA380 RS381 ME382 XK383 HR385 SI386 BA387 MK389 CZ420 SK421 LI423 FK500 BZ501 GT502 SV503 HN504 NI505 CR506 PA507 PM508 HT509 GP590 BL590 MF590 BO591 GY592 EC593 GF594 PY595 MQ596 SR597 UY598 CW599 BQ599 '
  + 'TL670 NF672 BN673 NR674 PG675 TO676 SB677 VU678 FJ679 PW680 WF681 CK682 NU683 WS685 KI686 NC687 TV688 PF689 TK690 FM691 MH692 KP850 HK852 MO853 KH855 LA856 BD880 TW886 MV960 LB961 JO962 SY963 IQ964 KW965 SA966 YE967 OM968 PS970 AE971 IL972 BH973 QA974 BT975 MN976 NP977 TJ992 TM993 AZ994 GE995 KG996 UZ998')
  .split(' ').map((one) => [one.slice(0, 2), one.slice(2)]));
const ALIASES = {
  US: ['usa', 'us', 'u s', 'u s a', 'united states of america', 'the united states', 'america'], GB: ['uk', 'u k', 'great britain', 'united kingdom of great britain and northern ireland', 'the united kingdom'],
  KR: ['korea republic of', 'republic of korea'], RU: ['russian federation'], CZ: ['czech republic'], TR: ['turkey'], NL: ['the netherlands'], AE: ['uae'], VN: ['viet nam'], HK: ['hong kong'], MO: ['macau', 'macao'], CI: ['ivory coast'], MM: ['burma', 'myanmar'],
  BO: ['bolivia plurinational state of'], VE: ['venezuela bolivarian republic of'], TW: ['taiwan province of china'], IR: ['iran islamic republic of'], MD: ['moldova republic of'], TZ: ['tanzania united republic of'], PS: ['palestine state of'], SK: ['slovak republic'], CN: ['peoples republic of china'],
};
const COUNTRIES = new Map([...DIAL.keys()].flatMap((code) => [plain(names.of(code) ?? ''), ...ALIASES[code] ?? []].filter(Boolean).map((name) => [name, code])));

const US_STATES = 'AL alabama AK alaska AZ arizona AR arkansas CA california CO colorado CT connecticut DE delaware FL florida GA georgia HI hawaii ID idaho IL illinois IN indiana IA iowa KS kansas KY kentucky LA louisiana ME maine MD maryland MA massachusetts MI michigan MN minnesota MS mississippi MO missouri MT montana NE nebraska NV nevada NH new_hampshire NJ new_jersey NM new_mexico NY new_york NC north_carolina ND north_dakota OH ohio OK oklahoma OR oregon PA pennsylvania RI rhode_island SC south_carolina SD south_dakota TN tennessee TX texas UT utah VT vermont VA virginia WA washington WV west_virginia WI wisconsin WY wyoming DC district_of_columbia';
const PROVINCES = 'AB alberta BC british_columbia MB manitoba NB new_brunswick NL newfoundland_and_labrador NS nova_scotia NT northwest_territories NU nunavut ON ontario PE prince_edward_island QC quebec SK saskatchewan YT yukon';
const listOf = (said) => new Map(said.split(' ').flatMap((one, i, all) => (i % 2 ? [] : [[one, one], [all[i + 1].replaceAll('_', ' '), one]])));
const REGIONS = [['US', listOf(US_STATES)], ['CA', listOf(PROVINCES)]];
const CANADIAN = new Set('204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 460 468 474 506 514 519 548 579 581 584 587 600 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942'.split(' '));

// The code of a country named in full, or ''. Two letters alone may be a state.
export const countryName = (code) => (code && names.of(code)) || '';
// Whether several countries have this dialling code.
const withDial = (dial) => [...DIAL.keys()].filter((one) => DIAL.get(one) === dial);
export const sharedDial = (dial) => withDial(dial).length > 1;
// The one country that has it, or ''.
export const countryWith = (dial) => (withDial(dial).length === 1 ? withDial(dial)[0] : '');
export const countryOf = (said) => COUNTRIES.get(plain(said).replace(/^the (?=\p{L})/u, '')) ?? '';

// Those that a text names. "US" in capitals alone is no "us".
const NAMED = [...COUNTRIES].filter(([name]) => name.length > 3).map(([name, code]) => [new RegExp(`(^| )(${name})( |$)`), code]);
export function countriesIn(said) {
  const text = plain(said);
  const short = [...String(said ?? '').matchAll(/(?<![\p{L}.])(U\.?S\.?A?|U\.?K|[A-Z]{3})(?![\p{L}])/gu)].map(([one]) => countryOf(one));
  return [...new Set([...NAMED.filter(([name]) => name.test(text)).map(([, code]) => code), ...short])].filter(Boolean);
}

// { dial, area } of a phone number, with '' for what it does not say.
export function numberOf(phone) {
  const said = String(phone ?? '').trim();
  const digits = said.replace(/^00/, '+').replace(/[^\d+]/g, '');
  const area = (all) => all.slice(0, 3);
  if (digits.startsWith('+')) {
    const all = digits.slice(1);
    const dial = [1, 2, 3].map((n) => all.slice(0, n)).find((one) => [...DIAL.values()].includes(one)) ?? '';
    return { dial, area: dial === '1' ? area(all.slice(1)) : '' };
  }
  // The way numbers are written in North America, and hardly anywhere else.
  return /^(\([2-9]\d\d\) ?|[2-9]\d\d[-.])[2-9]\d\d[-.]\d{4}$/.test(said) ? { dial: '1', area: area(digits) } : { dial: '', area: '' };
}

// The country of an address, or ''. A state in two letters may also be a country,
// so it needs a postal code or a phone number that agrees.
export function countryIn(location, phone) {
  const parts = String(location ?? '').split(/[,\n]/).map((one) => one.trim()).filter(Boolean);
  const last = parts.at(-1) ?? '';
  const code = /^(US|USA|U\.S\.A?\.?|UK|U\.K\.)$/.test(last) ? countryOf(last) : last.length > 3 ? countryOf(last) : '';
  if (code && !(code === 'GE' && parts.length < 3)) return code;
  const { dial, area } = numberOf(phone);
  for (const [country, regions] of REGIONS) {
    const zip = country === 'US' ? / \d{5}(-\d{4})?$/ : / [A-Z]\d[A-Z] ?\d[A-Z]\d$/i;
    const bare = last.replace(zip, '');
    const region = regions.get(bare) ?? regions.get(plain(bare));
    if (!region || parts.length < 2) continue;
    if (bare !== last || (bare.length > 3 && region !== 'GA')) return country;
    // Letters that are also a country, such as DE or IL, stay open: people keep a number
    // when they move.
    if (dial === '1' && area && !DIAL.has(bare) && CANADIAN.has(area) === (country === 'CA')) return country;
  }
  return '';
}

// The state or province a text names, as its code, or ''.
export const regionOf = (said) => REGIONS.map(([, regions]) => regions.get(String(said ?? '').trim()) ?? regions.get(plain(said))).find(Boolean) ?? '';
// The one option for a state, such as "IL", "Illinois" or "IL - Illinois".
export const stateOption = (options, said) => {
  const code = regionOf(said);
  return code ? only(options.filter((one) => regionOf(one) === code || one.split(/\s*[-\u2013(),]\s*/).filter(Boolean).every((part) => regionOf(part) === code))) : undefined;
};
// { city, state } of an address without a street, with '' for what it does not plainly say.
// Two letters after a town, or a name such as "Georgia", are a state only in a country that
// has it: one named behind it, or `country`, the person's.
export function townIn(location, country = '') {
  const parts = String(location ?? '').split(/[,\n]/).map((one) => one.trim()).filter(Boolean);
  const nation = (said) => countryOf(said) || (/^(U\.?S\.?A?\.?)$/.test(said) ? 'US' : said === 'UK' ? 'GB' : '');
  const both = parts.length === 2 && regionOf(parts[1]) !== '' && (nation(parts[1]) || parts[1].length <= 3);
  let home = country;
  if (parts.length > 1 && !both && nation(parts.at(-1))) home = nation(parts.pop());
  if (parts.length > 2 || (parts.length === 1 && !String(location).includes(',')) || !parts.length || /\d/.test(parts[0])) return { city: '', state: '' };
  const [city, last = ''] = parts;
  const region = last && regionOf(last);
  if (last && !region && !(both || DIAL.has(last))) return { city: '', state: '' };
  const has = REGIONS.some(([code, regions]) => (!both && !home) || code === home ? regions.has(last) || regions.has(plain(last)) : false);
  return { city, state: region && has ? last : '' };
}

// Whether one title is the other with only a place, a way of working or a level behind it:
// "Example Role" and "Example Role II - Berlin, Germany". `place` is where the job is.
const WAY = /^(remote|hybrid|on ?site|in office|i{1,3}|iv|v|[1-5]|(level|grade|l) ?[1-9]|senior|sr|junior|jr|mid( level)?|entry( level)?|full ?time|part ?time)$/;
export function onlyAdds(one, other, place = '') {
  const [short, long] = [one, other].map((said) => String(said ?? '').replace(/\s+/g, ' ').trim()).sort((a, b) => a.length - b.length);
  if (!short || short === long || !long.toLowerCase().startsWith(short.toLowerCase())) return false;
  const rest = long.slice(short.length);
  if (!/^\s*[-\u2013\u2014|,(/\u00b7]|^ ([IV]{1,3}|[1-5])\b/.test(rest)) return false;
  const where = plain(place).split(' ');
  const parts = rest.split(/\s+[-\u2013\u2014]\s+|^\s*[-\u2013\u2014]\s*|[|,()/;\u00b7]|\bor\b|(?<=^ (?:[IV]{1,3}|[1-5]))\s/).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => WAY.test(plain(part)) || countryOf(part) || regionOf(part) || (where.length && plain(part) && ` ${where.join(' ')} `.includes(` ${plain(part)} `)));
}

// The countries whose numbers keep a zero at the start behind the code.
const KEEPS_ZERO = ['39', '378', '379', '225', '241', '242'];
// A number as it is written behind the code of its country.
const NANP = /^\s*1[\s.-]*(?=(\D*\d){10}\D*$)/;
export function withoutCode(value, dial) {
  const code = new RegExp(`^\\s*(?:\\+|00)\\s*${[...dial].join('[\\s.-]*')}[\\s.-]*(\\(0\\)\\s*)?`);
  const said = String(value).replace(code, '');
  // The zero that is only dialled within the country goes with it.
  return dial === '1' ? said.replace(NANP, '') : KEEPS_ZERO.includes(dial) ? said : said.replace(/^(\s*\(?)0[\s.-]*(?=.*\d)/, '$1');
}
// The digits behind the code, less what is only dialled within the country.
const national = (digits, dial) => (dial === '1' ? digits.replace(/^1(?=\d{10}$)/, '') : KEEPS_ZERO.includes(dial) ? digits : digits.replace(/^0/, ''));

// Whether a page shows the amount that was entered, when either has its thousands set apart.
const amountIn = (said) => (/^\d+(\.\d+)?$/.test(said) ? said : /^\d{1,3}(([, '\u2019])\d{3})(\2\d{3})*(\.\d+)?$/.test(said) ? said.replace(/[, '\u2019]/g, '') : null);
export const sameAmount = (shown, value) => amountIn(shown) !== null && amountIn(shown) === amountIn(value);

// Whether a phone field shows this number in another notation. `beside` is the country
// code the form shows with it, which must be that of the number, or `own` when the number
// does not say it. They are the same in full, with the code. A number without its country is
// another number, and so is one that lost a digit.
export function samePhone(shown, value, beside = '', own = '') {
  const [a, all] = [shown, value].map((one) => String(one ?? '').replace(/\D/g, '').replace(/^00/, ''));
  if (!a || !all) return false;
  const dial = numberOf(value).dial || own;
  const code = beside ? codeOption(beside).dial : '';
  if (code && code !== dial) return false;
  if (a === all) return true;
  if (!dial) return false;
  const [mine, theirs] = [value, shown].map((one) => (/^\s*(\+|00)/.test(one) ? numberOf(one).dial : ''));
  if (theirs && theirs !== dial) return false;
  const full = national(mine ? all.slice(dial.length) : all, dial);
  if (a.startsWith(dial) && national(a.slice(dial.length), dial) === full) return true;
  return !theirs && (code || numberOf(shown).dial) === dial && national(a, dial) === full;
}

// What an option for a dialling code offers.
function codeOption(option) {
  const dial = /\+\s?(\d{1,3})(?!\d)/.exec(option)?.[1] ?? /^\(?(\d{1,3})\)?$/.exec(option.trim())?.[1] ?? '';
  const country = countryOf(option.replace(/\(?\+?\s?\d[\d\s-]*\)?/g, ' ')) || (dial && [...DIAL.keys()].find((one) => new RegExp(`(^|[^A-Z])${one}([^A-Z]|$)`).test(option))) || '';
  return { dial: dial || DIAL.get(country) || '', country };
}
// Whether a list has them all, so that nobody has to take one that is not theirs.
export const allCountries = (options) => new Set(options.map((one) => countryOf(one) || codeOption(one).country).filter(Boolean)).size >= 150;
export const allStates = (options) => { const has = new Set(options.flatMap((one) => [one, ...one.split(/\s*[-\u2013(),]\s*/)].map(regionOf))); return REGIONS.some(([, regions]) => [...new Set(regions.values())].filter((one) => !['DC', 'PR', 'NT', 'NU', 'YT'].includes(one)).every((one) => has.has(one))); };
const nationOf = (region) => REGIONS.find(([, regions]) => regions.has(region))?.[0] ?? '';
// What stands behind a town: { town, region, country, rest }, or null when it contradicts
// itself. A region that may also be a country, such as "DE" or "Georgia", has `doubt`, and
// says nothing of the country.
function behind(said) {
  const [town, ...parts] = String(said ?? '').split(',').map((one) => one.trim());
  const place = { town: plain(town), region: '', country: '', rest: [], doubt: false };
  parts.forEach((part, i) => {
    const [country, region] = [countryOf(part), regionOf(part)];
    if (country && !region && i === parts.length - 1) place.country = country;
    else if (region && !place.region) Object.assign(place, { region, doubt: Boolean(country) || DIAL.has(part) });
    else place.rest.push(plain(part));
  });
  if (place.region && place.country && nationOf(place.region) !== place.country) return null;
  if (place.region && !place.doubt) place.country = nationOf(place.region);
  return place;
}
// The one offered place that is this town with more behind it, such as its country.
// `region` and `country` say where the person lives, as far as that is known. What the
// offer says must agree with that, and it may say nothing that is not known.
export function townOption(options, town, region = '', country = '') {
  const home = behind(town);
  if (!home?.town) return undefined;
  const lives = regionOf(region);
  if (region && (!lives || (home.region && home.region !== lives))) return undefined;
  if (country && home.country && home.country !== country) return undefined;
  const nation = country || home.country || (home.region && home.region === lives ? nationOf(lives) : '') || (lives && !home.region ? nationOf(lives) : '');
  const state = home.region || lives;
  if (state && nation && nationOf(state) !== nation) return undefined;
  const known = state && nation ? state : '';
  return only(options.filter((one) => {
    const offer = behind(one);
    if (!offer || offer.town !== home.town) return false;
    if (plain(one) === plain(town) && one.includes(',') && !region && !country) return true;
    if (state ? !known || offer.region !== known : offer.region) return false;
    if (offer.region && offer.doubt && !offer.country) return false;
    if (offer.rest.join() !== home.rest.join()) return false;
    if (offer.country ? nation && offer.country !== nation : !offer.region) return false;
    return Boolean(nation || home.rest.length);
  }));
}
const only = (all) => (new Set(all).size === 1 ? all[0] : undefined);

export const countryOption = (options, code) => (code ? only(options.filter((one) => countryOf(one) === code || one.trim() === code)) : undefined);
// The one option for a dialling code. Several countries may share it.
export function dialOption(options, dial, country) {
  if (!dial) return undefined;
  const fits = options.filter((one) => codeOption(one).dial === dial);
  return only(fits) ?? (country ? only(fits.filter((one) => codeOption(one).country === country)) : undefined);
}
export const dialOf = (country) => DIAL.get(country) ?? '';
export const codeOf = (said) => codeOption(String(said ?? ''));

const TYPES = [['mobile', /^(mobile|cell|cellular|cell phone|mobile phone|smartphone|mobile number|personal cell|personal mobile)$/], ['home', /^(home|landline|land line|home phone|telephone|home landline)$/], ['work', /^(work|office|business|work phone)$/]];
const typeOf = (said) => TYPES.find(([, words]) => words.test(plain(said)))?.[0];
export const phoneTypeOption = (options, said) => (typeOf(said) ? only(options.filter((one) => typeOf(one) === typeOf(said))) : undefined);

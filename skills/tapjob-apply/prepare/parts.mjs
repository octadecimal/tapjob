// Which fields of one form are about somebody other than the applicant. The words
// of a heading say it first (somebody.mjs). They are never complete, so how the
// form is built says it too: a part that asks how the applicant knows a person, and
// a name that is asked again under a heading nobody knows. The first part with a
// name and an email is the applicant's, unless its heading or such a question says
// otherwise. With the résumé it is theirs whatever is asked in it.
import { ORDINARY_ABROAD, RELATION_ABROAD } from './languages.mjs';
import { aboutEmployer, aboutSomebodyElse, namesApplicant, namesSomebodyElse, partsOfTitle, pointsAtSomebody, titleAboutSomebodyElse, words } from './somebody.mjs';

const DEMOGRAPHIC = /^demographics(\.|$)/;
// What an answer about the person fills. Their reference and portfolio links are
// theirs in any part.
const ABOUT_THEM = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|phoneType|country|location|street|city|state|postcode|startDate|willingToRelocate|linkedinLink|githubLink|workAuthorization|sponsorshipRequired|citizenship|salaryExpectation)$/;
// Fields whose own label may name another person: "Referee's email".
const CONTACT = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|phoneType|country|location|street|city|state|postcode)$/;
const NAME = /^(fullName|firstName|lastName)$/;
const REACHES = /^(fullName|firstName|lastName|email|phone)$/;
const own = (f) => !f.meaning || f.meaning.startsWith('question.');
const RELATION = /^((what is|please state|state) )?((your|the|their|his|her) )?relation(ship)?( type)?$|\brelation(ship)? (to|with) (you|me|yourself|((the|this|your) )?(applicant|candidate|person|contact|referee|reference|him|her|them)|him|her|them)\b|\bhow (do|did|long have|have) (you|they) know(n)? (this|the|him|her|them|you|your|each)\b|\bhow (are|were) you (related|connected|acquainted)\b/;
const relates = (said) => RELATION.test(said) || RELATION_ABROAD.test(said);
// "Relationship to you" stands beside the name of that person. A whole question with it,
// such as "If you have a relative here, what is your relation to them?", stands for itself.
const besideName = (said) => relates(said) && said.split(' ').length <= 7 && !/^(if|do|does|are|is|have|has)\b/.test(said);
const EMPLOYED = /^((current|present|their|his|her|most recent|previous) )?(company|employer|organi[sz]ation|job title|position|occupation|job role|school|college|university|institution)( name)?$/;

// Words that say nothing about whose part it is, and those of the parts where an
// applicant signs, consents or reviews. Any other word makes it unknown.
const ORDINARY = new Set(('a an and the of to for in at with this our on or please my your us me i we you have has read agree that above is are true correct accurate get started let s know tell now quick easy simple fast apply applying application applications form online submit submission start begin '
  + 'job role position vacancy career careers opportunity step page section part details detail information info data personal contact basic general key main essential primary additional profile candidate candidates applicant applicants name names full legal first middle last preferred email e mail phone '
  + 'telephone mobile cell number country code address home mailing postal permanent current location required optional fields field questions confirm confirmation resume cv upload background summary final review finish complete send '
  + 'voluntary self identification identify disability veteran veterans protected eeo eeoc equal employment employer opportunities diversity inclusion monitoring survey demographic demographics disclosure disclosures signature signatures sign electronic e declaration certification certify '
  + 'acknowledgement acknowledgment acknowledge consent consents authorization authorisation release check agreement terms conditions privacy notice policy statement account login log in register registration create new password verify gender sex race ethnicity status invitation federal government 305 cc '
  + 'attestation attest finalize finalise here date pre screening drug test fair credit reporting act consumer report arbitration will gdpr protection equality job alert alerts stay touch almost done one thing talent community pool network newsletter interview availability accommodation accommodations request').split(' ').concat(ORDINARY_ABROAD));
const kindOf = (parts) => {
  let kind = 'general';
  for (const part of parts) {
    if (namesApplicant(part)) {
      kind = 'own';
      continue;
    }
    const all = words(part).replace(/\b(step|page|section|part) (\d{1,2}|[a-z])( of \d{1,2})?\b/g, '$1').split(' ').filter(Boolean);
    if (!all.every((one) => ORDINARY.has(one))) return 'unknown';
  }
  return kind;
};
// Where an applicant signs, consents or reviews, after their details elsewhere.
const AFTER = /\b(signatures?|sign|review|submit|consents?|certif\w+|acknowledg\w+|declaration|authori[sz]ation|agreement|terms|privacy|voluntary|self|equal|disability|veterans?)\b/;
// What asks for the applicant's own name or email a second time.
const AGAIN = /\b(confirm|confirmation|again|repeat|re ?enter|re ?type|verify|signature|sign|signed|signing)\b/;
// A field that says itself that it is the applicant's.
const OWN_FIELD = /\b(you|your|my|applicants?|candidates?|signature|signed)\b/;
// The title of a page to apply on.
const APPLY = /\b(apply|application|applications|applicant|applicants|candidate|candidates|jobs?|careers?|step)\b/;
const UNCLEAR = 'Not clear about whom';
// The heading of a part about a job somebody has.
const JOB = /\b(employment|employer|(current|present) (position|job|role))\b/;
// A full name and its parts ask for the same.
const sameAsk = (a = '', b = '') => a === b || (NAME.test(a) && NAME.test(b) && [a, b].includes('fullName'));
const within = (all, some) => some.every((one) => all.includes(one));

// Whether a field asks who another person is.
const asksWho = (label) => {
  const said = words(label).split(' ');
  return said.includes('name') ? aboutSomebodyElse(label) || pointsAtSomebody(label) : said.length <= 4 && aboutSomebodyElse(said.at(-1));
};

// names: what the job and its employer are called. Returns a map from each such
// field to what its part is called or what it stands with, or '' when its own label
// says it all. The answers about the person never fill one of these.
export function aboutOthers(fields, names) {
  const same = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const called = names.map(same).filter(Boolean).sort((a, b) => b.length - a.length);
  // The job's own title and employer are left out: "Partner Manager" is not about
  // anybody's partner. A title of one word, such as "Partner", only when the
  // heading says nothing but these names: "Referee | Example Co".
  const without = (part) => (same(part).split(/\s*[|\u00b7\u2022]\s*|\s+[\u2013\u2014-]\s+/).every((one) => called.includes(one)) ? ''
    : called.filter((one) => one.includes(' ')).reduce((all, one) => all.replaceAll(one, ' '), same(part)));

  const places = new Map();
  const placeOf = new Map();
  for (const f of fields.filter((one) => one.visible !== false)) {
    const titles = [f.pageTitle ?? []].flat();
    const key = JSON.stringify([titles, f.section ?? '']);
    if (!places.has(key)) {
      const headings = (f.section ?? '').split(' · ').filter(Boolean);
      const parts = headings.map(without).filter((part) => words(part));
      const named = parts.some(namesApplicant);
      places.set(key, { titles, title: JSON.stringify(titles), section: f.section ?? '', headings, parts, above: named ? [] : titles.flatMap((one) => partsOfTitle(without(one))).filter((part) => words(part)), named, fields: [] });
    }
    places.get(key).fields.push(f);
    placeOf.set(f, places.get(key));
  }
  const all = [...places.values()];

  const others = new Map();
  const counts = (f) => ABOUT_THEM.test(f.meaning ?? '') || DEMOGRAPHIC.test(f.meaning ?? '') || own(f);
  // An ordinary heading does not say whose part it is, so the question does.
  const under = (place) => {
    const [title] = place.titles;
    const twin = all.some((one) => one !== place && one.section === place.section);
    const named = (place.section && !twin ? place.headings : [title, ...place.headings]).filter(Boolean);
    return kindOf(named) === 'unknown' ? named.join(' · ') : `${UNCLEAR} (${named.join(' · ') || 'no heading'})`;
  };
  const theirs = (place, name = under(place), which = counts) => {
    place.other = true;
    for (const f of place.fields) if (which(f)) others.set(f, name);
  };
  // An employer or a school is no person. What else such a part asks is about the
  // applicant, but its phone and address are not theirs.
  const elsewhere = (place) => {
    place.other = true;
    for (const f of place.fields) if (ABOUT_THEM.test(f.meaning ?? '')) others.set(f, under(place));
  };
  // A part of a part is about the same person.
  const inside = (place, parts, title) => place.title === title && (parts.length ? within(place.parts, parts) : !place.parts.length);

  for (const place of all) {
    if (place.headings.some((part) => aboutSomebodyElse(without(part)))) {
      theirs(place, place.section);
      continue;
    }
    const title = !place.named && place.titles.find((one) => titleAboutSomebodyElse(without(one)));
    if (title) theirs(place, [title, ...place.headings].join(' · '));
    else if (place.parts.some(aboutEmployer)) elsewhere(place);
  }
  // Where the applicant's résumé goes in with their email, a question about how they
  // know somebody is only one more question.
  const applicants = (place) => ['email', 'resume'].every((what) => place.fields.some((f) => f.meaning === what));
  const mark = (parts, title, which) => {
    for (const place of all) {
      if (!place.other && inside(place, parts, title)) theirs(place, undefined, which);
    }
  };
  for (const place of all) {
    const labels = place.fields.map((f) => [f, words(f.label ?? ''), words(f.question ?? '')]);
    // The question may be a heading of its own.
    const asks = (part) => relates(words(part));
    if (applicants(place)) continue;
    const near = labels.filter(([, ...said]) => said.some(besideName)).map(([f]) => f);
    if (place.parts.some(asks)) mark(place.parts.filter((part) => !asks(part)), place.title);
    // With a name or a number to reach that person, the whole part is about them, but for
    // what says itself that it is the applicant's.
    else if (labels.some(([, ...said]) => said.some(relates)) && (near.length || place.fields.some((f) => REACHES.test(f.meaning ?? '')))) {
      mark(place.parts, place.title, (f) => counts(f) && (relates(words(f.label ?? '')) || relates(words(f.question ?? '')) || ![f.label, f.question].some((said) => OWN_FIELD.test(words(said ?? '')))));
    }
    for (const [f, ...said] of labels) if (own(f) && !near.includes(f) && !others.has(f) && said.some(relates)) others.set(f, '');
  }
  // The label or question of a field may name another person by itself.
  for (const f of placeOf.keys()) {
    const said = [f.label, f.question].map(without);
    const short = CONTACT.test(f.meaning ?? '') || (DEMOGRAPHIC.test(f.meaning ?? '') && said.every((one) => words(one).split(' ').length <= 8));
    if (!others.has(f) && (ABOUT_THEM.test(f.meaning ?? '') || DEMOGRAPHIC.test(f.meaning ?? '')) && said.some((one) => (short ? aboutSomebodyElse(one) || (f.meaning !== 'demographics.pronouns' && pointsAtSomebody(one)) : namesSomebodyElse(one)))) others.set(f, '');
  }
  // Within one part, whatever is personal after the name of another person is theirs,
  // until the part ends or a field plainly names the applicant. Other questions in
  // between change nothing. A name that is asked twice, whole or in parts, is another
  // person's when an email or phone follows it again, when the part asks how they know
  // each other, or right after a question about somebody.
  const isEmployer = (f) => own(f) && EMPLOYED.test(words(f.label ?? ''));
  for (const place of all.filter((one) => !one.other)) {
    const relation = (f) => relates(words(f.label ?? '')) || relates(words(f.question ?? ''));
    const again = (f, i) => !AGAIN.test(words(f.label ?? '')) && place.fields.slice(0, i).some((one) => sameAsk(one.meaning, f.meaning) && !others.has(one));
    // "Supervisor name", also when it is an ordinary question to whoever read it.
    const person = (f) => (NAME.test(f.meaning ?? '') ? others.has(f) : own(f) && !['checkbox', 'radio', 'select', 'file'].includes(f.type) && asksWho(f.label ?? ''));
    const related = place.fields.some(relation);
    let whose = '';
    let near = false;
    place.fields.forEach((f, i) => {
      const meaning = f.meaning ?? '';
      const before = place.fields[i - 1];
      const personal = ABOUT_THEM.test(meaning) || DEMOGRAPHIC.test(meaning);
      if (person(f)) whose = `With "${f.label}"`;
      else if (NAME.test(meaning) && !others.has(f) && again(f, i) && (related || whose
        || place.fields.some((one, at) => at > i && /^(email|phone)$/.test(one.meaning ?? '') && again(one, i))
        || (own(before) && [before.label, before.question].some((said) => said && (pointsAtSomebody(said) || namesSomebodyElse(said)))))) whose ||= UNCLEAR;
      else if (personal && !others.has(f) && !relation(f) && OWN_FIELD.test(words(f.label ?? ''))) {
        whose = '';
        near = false;
      }
      // The way to reach a person may stand right after how they know each other.
      if (besideName(words(f.label ?? '')) || besideName(words(f.question ?? ''))) near = true;
      else if (!CONTACT.test(meaning)) near = false;
      if (personal && !others.has(f) && !relation(f) && (whose || near)) others.set(f, whose || UNCLEAR);
      // "Phone", then an employer, then "Phone".
      const same = place.fields.findIndex((one) => one.meaning === meaning && words(one.label ?? '') === words(f.label ?? ''));
      const job = place.fields.findLastIndex((one, at) => at < i && isEmployer(one));
      if (CONTACT.test(meaning) && !NAME.test(meaning) && !others.has(f) && same < job && !AGAIN.test(words(f.label ?? ''))) others.set(f, `With "${place.fields[job].label}"`);
    });
  }

  // The parts that are left, and what tells them apart.
  const left = all.filter((place) => !place.other);
  const has = (place, test) => place.fields.some((f) => !others.has(f) && test.test(f.meaning ?? ''));
  const named = left.filter((place) => has(place, NAME));
  const employed = (place) => place.fields.some(isEmployer);
  // Beside an employer, what the applicant was asked elsewhere is the employer's, and
  // so is an address. `kind` says whether the part names the applicant.
  const employers = (place, kind) => {
    for (const f of place.fields.filter((one) => CONTACT.test(one.meaning ?? '') && !others.has(one) && !OWN_FIELD.test(words(one.label ?? '')))) {
      if ((kind !== 'own' && /^(location|country|street|city|state|postcode)$/.test(f.meaning)) || left.some((one) => one !== place && one.fields.some((it) => it.meaning === f.meaning))) others.set(f, under(place));
    }
  };
  if (!named.length) {
    for (const place of left) if (employed(place) && place.parts.some((part) => JOB.test(words(part)))) employers(place, kindOf(place.parts));
    return others;
  }
  const oneTitle = left.every((place) => place.title === left[0].title);
  const whole = (place) => (oneTitle ? place.parts : [...place.above, ...place.parts]);
  const common = whole(named[0]).filter((part) => named.every((place) => whole(place).includes(part)));
  const kind = (place, known = common) => kindOf(whole(place).filter((part) => !known.includes(part)));
  // The applicant's part: one that names them, or else the first with a name and an
  // email. That is not one under a heading nobody knows which also asks where the
  // person works, when an ordinary part asks for a name and an email too.
  const mine = named.filter((place) => kind(place) === 'own');
  const plain = named.filter((place) => kind(place) === 'general' && has(place, /^email$/) && !whole(place).some((part) => AFTER.test(words(part))));
  const likely = named.filter((place) => kind(place) !== 'unknown' || !employed(place) || !plain.length);
  const [home] = [...mine, ...likely.filter((place) => has(place, /^email$/)), ...likely, ...named];
  // Without an email or a résumé anywhere, nothing says that this is the applicant's
  // but a heading that is known.
  const [title = ''] = home.titles;
  const said = home.parts.length || APPLY.test(words(title)) ? home.parts : home.above;
  if (kindOf(said) === 'unknown' && !fields.some((f) => !others.has(f) && /^(email|resume)$/.test(f.meaning ?? ''))) theirs(home);
  for (const place of left) {
    if (place === home || place.other) continue;
    const about = kind(place, [...common, ...whole(home)]);
    if (about !== 'unknown') {
      if (!has(place, NAME) && employed(place)) employers(place, about);
      continue;
    }
    // A name again is another person.
    if (!has(place, NAME)) {
      if (employed(place)) elsewhere(place);
    } else if (place.parts.length) mark(place.parts, place.title);
    else theirs(place);
  }
  return others;
}

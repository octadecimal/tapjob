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
const ABOUT_THEM = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|location|startDate|willingToRelocate|linkedinLink|githubLink|workAuthorization|sponsorshipRequired|citizenship|salaryExpectation)$/;
// Fields whose own label may name another person: "Referee's email".
const CONTACT = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|location)$/;
const NAME = /^(fullName|firstName|lastName)$/;
const own = (f) => !f.meaning || f.meaning.startsWith('question.');
const RELATION = /^((what is|please state|state) )?((your|the|their|his|her) )?relation(ship)?( type)?$|\brelation(ship)? (to|with) (you|me|yourself|((the|this|your) )?(applicant|candidate|person|contact|referee|reference|him|her|them)|him|her|them)\b|\bhow (do|did|long have|have) (you|they) know(n)? (this|the|him|her|them|you|your|each)\b|\bhow (are|were) you (related|connected|acquainted)\b/;
const relates = (said) => RELATION.test(said) || RELATION_ABROAD.test(said);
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
// The title of a page to apply on.
const APPLY = /\b(apply|application|applications|applicant|applicants|candidate|candidates|jobs?|careers?|step)\b/;
const UNCLEAR = 'Not clear about whom';
const within = (all, some) => some.every((one) => all.includes(one));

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
  const theirs = (place, name = under(place)) => {
    place.other = true;
    for (const f of place.fields) if (counts(f)) others.set(f, name);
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
  const mark = (parts, title) => {
    for (const place of all) {
      if (!place.other && inside(place, parts, title)) theirs(place);
    }
  };
  for (const place of all) {
    const labels = place.fields.map((f) => [f, words(f.label ?? ''), words(f.question ?? '')]);
    // The question may be a heading of its own.
    const asks = (part) => relates(words(part));
    if (applicants(place)) continue;
    if (labels.some(([, label, question]) => relates(label) || relates(question)) || place.parts.some(asks)) mark(place.parts.filter((part) => !asks(part)), place.title);
  }
  // The label or question of a field may name another person by itself.
  for (const f of placeOf.keys()) {
    const said = [f.label, f.question].map(without);
    const short = CONTACT.test(f.meaning ?? '') || (DEMOGRAPHIC.test(f.meaning ?? '') && said.every((one) => words(one).split(' ').length <= 8));
    if (!others.has(f) && (ABOUT_THEM.test(f.meaning ?? '') || DEMOGRAPHIC.test(f.meaning ?? '')) && said.some((one) => (short ? aboutSomebodyElse(one) || (f.meaning !== 'demographics.pronouns' && pointsAtSomebody(one)) : namesSomebodyElse(one)))) others.set(f, '');
  }
  // Within one part: what stands right after the name of another person goes with it,
  // and so does what is asked a second time from there on. A name that is asked twice
  // is another person's when an email or phone follows it again, when the part asks
  // how they know each other, or right after a question about somebody.
  for (const place of all.filter((one) => !one.other)) {
    const relation = (f) => relates(words(f.label ?? '')) || relates(words(f.question ?? ''));
    const again = (f, i) => !AGAIN.test(words(f.label ?? '')) && place.fields.slice(0, i).some((one) => one.meaning === f.meaning && !others.has(one));
    const related = place.fields.some(relation);
    let person = false;
    let near = '';
    let whose = '';
    place.fields.forEach((f, i) => {
      const meaning = f.meaning ?? '';
      const before = place.fields[i - 1];
      const twice = NAME.test(meaning) && !others.has(f) && again(f, i) && (related || person
        || place.fields.some((one, at) => at > i && /^(email|phone)$/.test(one.meaning ?? '') && again(one, at))
        || (own(before) && [before.label, before.question].some((said) => said && (pointsAtSomebody(said) || namesSomebodyElse(said)))));
      if (twice || (NAME.test(meaning) && others.has(f))) {
        person = true;
        whose = twice ? UNCLEAR : `With "${f.label}"`;
        near = /\b(refer\w*|employees?|colleagues?)\b/.test(words(f.label ?? '')) ? 'contact' : 'person';
      } else if (relation(f)) near ||= 'contact';
      else if (!CONTACT.test(meaning) && !(near === 'person' && DEMOGRAPHIC.test(meaning))) near = '';
      if (!others.has(f) && !relation(f) && (twice || near || (person && CONTACT.test(meaning) && again(f, i)))) others.set(f, whose || UNCLEAR);
    });
  }

  // The parts that are left, and what tells them apart.
  const left = all.filter((place) => !place.other);
  const has = (place, test) => place.fields.some((f) => !others.has(f) && test.test(f.meaning ?? ''));
  const named = left.filter((place) => has(place, NAME));
  if (!named.length) return others;
  const oneTitle = left.every((place) => place.title === left[0].title);
  const whole = (place) => (oneTitle ? place.parts : [...place.above, ...place.parts]);
  const common = whole(named[0]).filter((part) => named.every((place) => whole(place).includes(part)));
  const kind = (place, known = common) => kindOf(whole(place).filter((part) => !known.includes(part)));
  const employed = (place) => place.fields.some((f) => own(f) && EMPLOYED.test(words(f.label ?? '')));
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
    if (place === home || place.other || kind(place, [...common, ...whole(home)]) !== 'unknown') continue;
    // A name again is another person.
    if (!has(place, NAME)) {
      if (employed(place)) elsewhere(place);
    } else if (place.parts.length) mark(place.parts, place.title);
    else theirs(place);
  }
  return others;
}

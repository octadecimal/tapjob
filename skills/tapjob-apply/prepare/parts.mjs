// Which fields of one form are about somebody other than the applicant. The words
// of a heading say it first (somebody.mjs). They are never complete, so how the
// form is built says it too: a part that asks how the applicant knows a person, or
// for a company or job title beside a name, and whatever the form asks twice.
import { aboutSomebodyElse, namesApplicant, partsOfTitle, titleAboutSomebodyElse, words } from './somebody.mjs';

const DEMOGRAPHIC = /^demographics(\.|$)/;
// What an answer about the person fills. Their reference and portfolio links are
// theirs in any part.
const ABOUT_THEM = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|location|startDate|willingToRelocate|linkedinLink|githubLink|workAuthorization|sponsorshipRequired|citizenship|salaryExpectation)$/;
// Fields whose own label may name another person: "Referee's email".
const CONTACT = /^(email|fullName|firstName|lastName|preferredName|phone|phoneCountry|location)$/;
const NAME = /^(fullName|firstName|lastName)$/;
const own = (f) => !f.meaning || f.meaning.startsWith('question.');
// An employer's own question that asks for something personal.
const PERSONAL = /\b(names?|e ?mail|phone|telephone|mobile|address|street|city|town|state|zip|post ?code|postal|county|country|birth|relation(ship)?|company|employer|organi[sz]ation|job title|occupation|know)\b/;
const ADDRESS = /^((home|street|postal|mailing|permanent|current|full) )?address( (line )?\d)?$|^(street|city|town|zip|zip code|post ?code|postal code)$/;
const RELATION = /^((what is|please state|state) )?((your|the|their|his|her) )?relation(ship)?( type)?$|\brelation(ship)? (to|with) (you|me|yourself|((the|this|your) )?(applicant|candidate|person|contact|referee|reference|him|her|them)|him|her|them)\b|\bhow (do|did|long have|have) (you|they) know(n)? (this|the|him|her|them|you|your|each)\b|\bhow (are|were) you (related|connected|acquainted)\b/;
const EMPLOYED = /^((current|present|their|his|her|most recent) )?(company|employer|organi[sz]ation|job title|position|occupation|job role)( name)?$/;

// Words that say nothing about whose part it is. Any other word makes it unknown.
const GENERAL = new Set(('a an and the of to for in at with this our on please my your us me get started let s know tell apply applying application applications form online submit start begin job role position vacancy career careers opportunity step page section part '
  + 'details detail information info data personal contact basic general key main essential primary profile candidate candidates applicant applicants name names full legal first last preferred email e mail phone telephone mobile cell number country code address home mailing postal permanent current '
  + 'location required optional fields field questions confirm confirmation resume cv upload').split(' '));
// Parts that only ever hold the applicant's own, beside their details elsewhere.
const THEIRS = new Set('voluntary self identification identify disability veteran veterans eeo eeoc equal opportunity opportunities diversity demographic demographics disclosure disclosures signature sign declaration certification certify acknowledgement acknowledgment account login log register registration gender sex race ethnicity'.split(' '));
const BESIDE = new Set('305 cc us employment employer status protected federal government invitation inclusion survey monitoring form create new password verify statement electronic'.split(' '));
const kindOf = (parts) => {
  let kind = 'general';
  for (const part of parts) {
    if (namesApplicant(part)) {
      kind = 'own';
      continue;
    }
    const all = words(part).replace(/\b(step|page|section|part) (\d{1,2}|[a-z])( of \d{1,2})?\b/g, '$1').split(' ').filter(Boolean);
    const theirs = all.some((one) => THEIRS.has(one));
    if (!all.every((one) => GENERAL.has(one) || (theirs && (THEIRS.has(one) || BESIDE.has(one))))) return 'unknown';
    if (theirs && kind !== 'own') kind = 'theirs';
  }
  return kind;
};
const within = (all, some) => some.every((one) => all.includes(one));

// What a form asks for once about one person.
function thingOf(f) {
  if (NAME.test(f.meaning ?? '')) return 'name';
  if (f.meaning === 'email') return 'email';
  if (/^phone(Country)?$/.test(f.meaning ?? '')) return 'phone';
  if (f.meaning === 'location' || (own(f) && ADDRESS.test(words(f.label ?? '')))) return 'address';
  return DEMOGRAPHIC.test(f.meaning ?? '') ? f.meaning : '';
}

// names: what the job and its employer are called. Returns a map from each such
// field to what its part is called, or '' when its own label says it all. The
// answers about the person never fill one of these.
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
  const counts = (f) => ABOUT_THEM.test(f.meaning ?? '') || DEMOGRAPHIC.test(f.meaning ?? '') || (own(f) && PERSONAL.test(words(f.label ?? '')));
  // An ordinary heading does not say whose part it is, so the question does.
  const under = (place) => {
    const [title] = place.titles;
    const twin = all.some((one) => one !== place && one.section === place.section);
    const named = (place.section && !twin ? place.headings : [title, ...place.headings]).filter(Boolean);
    return kindOf(named) === 'unknown' ? named.join(' · ') : `Not clear about whom (${named.join(' · ') || 'no heading'})`;
  };
  const theirs = (place, only = () => true, name = under(place)) => {
    for (const f of place.fields) if (counts(f) && only(f) && !others.has(f)) others.set(f, name);
  };
  // A part of a part is about the same person.
  const inside = (place, parts, title) => place.title === title && (parts.length ? within(place.parts, parts) : !place.parts.length);

  for (const place of all) {
    if (place.headings.some((part) => aboutSomebodyElse(without(part)))) {
      theirs(place, undefined, place.section);
      place.other = true;
      continue;
    }
    const title = !place.named && place.titles.find((one) => titleAboutSomebodyElse(without(one)));
    if (title) {
      theirs(place, undefined, [title, ...place.headings].join(' · '));
      place.other = true;
    }
  }
  const mark = (parts, title) => {
    for (const place of all) {
      if (place.other || !inside(place, parts, title)) continue;
      theirs(place);
      place.other = true;
    }
  };
  for (const place of all) {
    const labels = place.fields.map((f) => [f, words(f.label ?? ''), words(f.question ?? '')]);
    // The question may be a heading of its own.
    const asks = (part) => RELATION.test(words(part));
    if (labels.some(([, label, question]) => RELATION.test(label) || RELATION.test(question)) || place.parts.some(asks)) mark(place.parts.filter((part) => !asks(part)), place.title);
    else if (kindOf(place.parts) === 'unknown' && place.fields.some((f) => NAME.test(f.meaning ?? '')) && labels.some(([f, label]) => own(f) && EMPLOYED.test(label))) mark(place.parts, place.title);
  }
  for (const f of placeOf.keys()) if (!others.has(f) && CONTACT.test(f.meaning ?? '') && aboutSomebodyElse(without(f.label))) others.set(f, '');

  // Whatever is asked in more than one place is the applicant's only where a
  // heading says so, or in the one place where nothing says otherwise.
  const doubted = [];
  for (const thing of new Set(fields.map(thingOf).filter(Boolean))) {
    const asked = all.filter((place) => !place.other && place.fields.some((f) => thingOf(f) === thing && !others.has(f)));
    if (asked.length < 2) continue;
    // What is above all of them tells nothing apart.
    const oneTitle = asked.every((place) => place.title === asked[0].title);
    const whole = (place) => (oneTitle ? place.parts : [...place.above, ...place.parts]);
    const common = whole(asked[0]).filter((part) => asked.every((place) => whole(place).includes(part)));
    const groups = [];
    for (const place of [...asked].sort((a, b) => a.parts.length - b.parts.length)) {
      const kind = kindOf(whole(place).filter((part) => !common.includes(part)));
      if (kind === 'theirs') groups.push({ kind, places: [place] });
      else {
        // "Personal details" and "Phone" below it are one part.
        const outer = groups.find((one) => one.kind !== 'theirs' && one.places[0].parts.length && one.places[0].title === place.title && within(place.parts, one.places[0].parts)
          && kindOf(place.parts.filter((part) => !one.places[0].parts.includes(part))) === 'general');
        if (outer) outer.places.push(place);
        else groups.push({ kind, places: [place] });
      }
    }
    if (groups.length < 2) continue;
    const general = groups.filter((one) => one.kind === 'general');
    const settled = groups.some((one) => one.kind === 'own') ? 'own' : general.length === 1 ? 'general' : 'theirs';
    for (const { kind, places: lost } of groups) if (kind !== settled && kind !== 'theirs') doubted.push(...lost.map((place) => ({ place, kind, thing })));
  }
  for (const { place, kind, thing } of doubted) {
    // A name of their own makes it another person's part. So does an unknown heading.
    if (kind === 'unknown' && place.parts.length) mark(place.parts, place.title);
    else theirs(place, kind === 'unknown' || thing === 'name' ? undefined : (f) => thingOf(f) === thing);
  }
  return others;
}

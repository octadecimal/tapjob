// About whom a field is: `about`, by whoever read the page. Every visible field needs
// it but files, letters, consents and what only the person enters. Said of one of
// those, it counts as much.
export const ABOUT = ['applicant', 'other', 'unclear'];
export const CONSENT = /^(standardConsent|retentionConsent|terms|payment|newObligation|otherConsent)$/;
const NO_ONE = /^(resume|coverLetter)$/;
export const needsAbout = (f) => f.visible !== false && f.type !== 'file' && f.type !== 'password' && f.secret !== true && !NO_ONE.test(f.meaning ?? '') && !CONSENT.test(f.meaning ?? '');
export const lacksAbout = (fields) => fields.filter((f) => f.visible !== false && (needsAbout(f) || f.about !== undefined) && !ABOUT.includes(f.about));
// Whether it may be filled from what the person gave, as far as `about` says.
export const isApplicants = (f) => f.about === undefined || f.about === 'applicant';
// What the manifest keeps. Where nothing need be said, silence means the applicant.
export const aboutOf = (f) => (needsAbout(f) || !isApplicants(f) ? f.about : undefined);

const same = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const placeOf = (f) => [f.pageTitle ?? '', f.section ?? ''];
// The tick boxes with one demographic topic under one question.
export function boxesOf(fields) {
  const boxes = fields.filter((f) => f.type === 'checkbox' && f.visible !== false && f.secret !== true && /^demographics(\.|$)/.test(f.meaning ?? ''));
  return [...Map.groupBy(boxes, (f) => JSON.stringify([...placeOf(f), f.meaning, same(f.question), f.group ?? ''])).values()].filter((group) => group.length > 1);
}
// What a control is a part of, and which part: of a phone number, a name, an address or a date.
const DATE_PART = /\b(month|mm|day|dd|year|yyyy)\W*$/i;
function partOf({ meaning = '', label = '' }) {
  if (/^phone(Country|Type)?$/.test(meaning)) return ['phone', /\bext(ension)?\b/i.test(label) ? 'extension' : meaning];
  if (/^(first|last)Name$/.test(meaning)) return ['name', meaning];
  if (/^(street|city|state|postcode)$/.test(meaning)) return ['address', meaning];
  const date = meaning === 'startDate' && DATE_PART.exec(label);
  return date ? ['date', date[1].slice(0, 1).toLowerCase()] : [];
}
// Controls that are one question together, so what is said of one is said of all.
// A part that comes again begins the next.
export function setsOf(fields) {
  const sets = [];
  let run = null;
  for (const f of fields.filter((one) => one.visible !== false)) {
    const [whole, part] = partOf(f);
    const place = JSON.stringify([whole, ...placeOf(f)]);
    if (!whole) run = null;
    else if (run?.place === place && !run.parts.has(part)) {
      run.parts.add(part);
      run.fields.push(f);
    } else sets.push(run = { place, parts: new Set([part]), fields: [f] });
  }
  return [...boxesOf(fields), ...sets.map((one) => one.fields).filter((set) => set.length > 1)];
}
// The same fields, with one `about` for each question: `unclear` where it is mixed.
export function oneAbout(fields) {
  const mixed = new Set(setsOf(fields).filter((set) => new Set(set.map((f) => f.about)).size > 1).flat());
  return fields.map((f) => (mixed.has(f) ? { ...f, about: 'unclear' } : f));
}

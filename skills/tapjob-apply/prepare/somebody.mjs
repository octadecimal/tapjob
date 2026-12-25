// Whether the heading or name of a part of a form says that it is about somebody
// other than the applicant. One that is missed gets the person's own answers in
// somebody else's fields, and one too many only costs a question. So a word that
// is not known here never makes a part the applicant's own: only the lists of what
// plainly is ordinary do, and what is added to those needs a test.
import { CERTAIN_ABROAD, NOBODY_ABROAD, OFTEN_ABROAD } from './languages.mjs';

// Each noun once, in the singular. The plural and "'s" are made from it.
const MANY = { child: 'children', grandchild: 'grandchildren', stepchild: 'stepchildren', wife: 'wives' };
const manyOf = (one) => MANY[one] ?? (/[^aeiou]y$/.test(one) ? `${one.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(one) ? `${one}es` : `${one}s`);
const either = (nouns) => nouns.flatMap((one) => [one, manyOf(one)]).join('|');

// Only ever somebody around the applicant, wherever they stand and whatever follows.
const ALWAYS = ['spouse', 'husband', 'wife', 'fiance', 'dependant', 'beneficiary', 'referee', 'referrer', 'reference', 'recommender', 'guarantor', 'cosigner', 'witness', 'relative', 'sibling', 'grandparent', 'grandfather', 'grandmother',
  'grandchild', 'stepchild', 'stepparent', 'significant other', 'in law', 'emergency contact', 'contact person', 'line manager', 'family member', 'household member', 'domestic partner', 'civil partner', 'life partner', 'unmarried partner'];
// Somebody too, but jobs and employers are called that as well.
const OFTEN = ['partner', 'child', 'parent', 'guardian', 'mother', 'father', 'son', 'daughter', 'brother', 'sister', 'aunt', 'uncle', 'cousin', 'niece', 'nephew', 'friend', 'colleague', 'coworker', 'supervisor', 'sponsor', 'mentor', 'coach', 'doctor', 'physician',
  'landlord', 'recruiter', 'agent', 'interpreter', 'translator', 'preparer', 'professor', 'carer', 'caregiver', 'nominee'];
const CERTAIN = [
  new RegExp(`(?<![\\p{L}\\p{N}])(${either(ALWAYS)}|dependents?(?! (up)?on )|someones|next of kin)(?![\\p{L}\\p{N}])`, 'u'), // "someones" is "partner's", from `words`
  /\b(in case of|in an|in the event of an?|in event of) emergency$/,
  /\b(contact|call|notify|reach|inform)\b.*\bemergency$/,
  /\b(person|people|someone|somebody|who) (we (can|should|may) |should we |to |can we )(contact|call|notify)\b/,
  /\b(alternate|alternative|secondary) contacts?\b(?! (phone|telephone|mobile|numbers?|no|methods?|email|times?)\b)/,
  /\b(other|second|third|backup|back up) contacts?\b|\bcontacts? \d{1,2}\b/,
  /\b(hiring|direct|reporting|immediate|current|previous|former|last|your) managers?\b|^managers?( \d{1,2})?$|\bmanagers? (\w+ )?(details?|information|info|contacts?|names?|email|phone)\b/,
  /\b(referred|refers|referring) (by|you)\b|\bwho referred\b|\breferring (person|employee|colleague)\b/,
  /\brefer (a|your) (friend|colleague)\b/,
  ...CERTAIN_ABROAD,
];
const EITHER = new RegExp(`^(${either(OFTEN)}|parental|spousal|family|household|kin|emergency|referrals?|${OFTEN_ABROAD})$`);
// What plainly names work. "Partner Manager" has nothing else beside the person.
const WORK = new Set(('otherwork services service medicine vacancies vacancy hiring recruitment management manager managers officer officers analyst analysts coordinator coordinators '
  + 'ordinator worker workers assistant assistants nurse nurses nursing teacher teachers engineer engineers specialist specialists consultant consultants director directors executive executives administrator administrators '
  + 'advisor advisors adviser advisers technician technicians therapist therapists lawyer lawyers solicitor solicitors practitioner practitioners developer developers representative representatives '
  + 'programme programmes program programs planning response operations success marketing sales enablement law accident ward clinic newspaper media news').split(' '));
// The same, but a partner has a department and a career of their own.
const PLACE = new Set('department departments careers career jobs leave'.split(' '));
const PLACES = /^(emergency|children|child|family|parental)$/;
// Says nothing either way. Beside a person alone it is not enough to name work.
const NEUTRAL = new Set(('a an and the of for in at with to our your working check senior junior lead head principal chief deputy regional national global international care support cover medical health hospital social clinical '
  + 'early years public private account customer client product project data application job role position part full time temporary permanent section step page').split(' '));
// The number of a job or an application, the applicant's own last name, another
// company, and an employer that speaks of itself.
const NOBODY = [
  /\breferences? (numbers?|no(?= \S*\d|$)|id|code|ref)\b(?! ([1-9]|10)\b)/g,
  /\breferences?( [a-z]{1,3}){0,2} \S*\d{3}\S*/g,
  /\bfamily name\b/g,
  /\bparent (company|companies|organi[sz]ation|group|entity)\b/g,
  /\b(to|visa) sponsor\b|\bsponsor (you|your|me|a visa|visas?)\b/g,
  /\b(our|join the) (\w+ )?(partners|family)\b/g,
  ...NOBODY_ABROAD,
];
// The same, but only beside other work: "Business partner details" is a person's.
const AS_WORK = [
  /\b(business|channel|strategic|technology|talent|finance|people) (?=partners?\b)/g,
  /\bhr (?=(otherwork )?partners?\b)/g,
  /\byoung people\b/g,
  /\bworking with (?=(\w+ )?(children|parents|guardians|partners)\b)/g,
  /\breference (data|library|laboratory)(?= (\w+ )*(analyst|manager|engineer|specialist|assistant|technician)s?$)/g,
];

// The words of a heading. "Partner's" says that a person is meant, which
// "Children's" alone does not. "Dependent care" is no person by itself.
const OWNER = new RegExp(`(?<![\\p{L}\\p{N}])((${[...ALWAYS, ...OFTEN, 'contact', 'manager'].join('|')})'s|(${[...ALWAYS, ...OFTEN, 'contact', 'manager'].map(manyOf).join('|')})')(?!\\p{L})`, 'gu');
export const words = (said) => said.normalize('NFKC').replace(/\p{L}/gu, (one) => one.normalize('NFKD').replace(/\p{M}/gu, '')).toLowerCase().replace(/[\u2018\u2019\u02bc\u00b4`]/g, "'").replace(OWNER, ' someones ').replace(/'s\b|(?<=s)'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\bdependent (?=care\b)/g, 'family ').replace(/\bco (?=(worker|signer)s?\b)/g, 'co').trim();
// An employer of theirs: no person, but its phone is not the applicant's.
const EMPLOYER = /\b(previous|current|former|last|present|most recent|your) employers?\b|\bemployers? \d{1,2}\b/g;
const certain = (said) => CERTAIN.some((one) => one.test(said));
// A heading without what is nobody, in its words.
const rest = (said) => AS_WORK.reduce((all, one) => all.replace(one, 'otherwork '), NOBODY.reduce((all, one) => all.replace(one, ' '), said)).split(' ').filter(Boolean);

export const aboutEmployer = (heading) => words(heading).search(EMPLOYER) >= 0;

export function aboutSomebodyElse(heading) {
  const said = words(heading);
  const all = rest(said);
  if (certain(all.join(' '))) return true;
  const others = all.filter((one) => !EITHER.test(one));
  if (others.length === all.length) return false;
  const place = all.every((one) => !EITHER.test(one) || PLACES.test(one));
  return !(others.some((one) => WORK.has(one) || (place && PLACE.has(one))) && others.every((one) => WORK.has(one) || PLACE.has(one) || NEUTRAL.has(one) || /^([a-z]|\d{1,2})$/.test(one)));
}

// Whether the label of a name, an email or the like points at another person by who
// they are here, a pronoun or a condition: "Employee name (if referred)", "If so,
// please provide their name".
const POINTS = [
  /\b(their|theirs|them|his|her|hers|him)\b/,
  /\b(employee|colleague|coworker|staff member|team member|someone|somebody|individual|interviewer)s?\b/,
  /\b(person|people)\b(?! (applying|completing|submitting|filling))/,
  /\bif (so|yes|referred|anyone|anybody)\b/,
  /\b(who|whom|whose)\b(?! are you)/,
  /\brefer(red|rer|rers|ral|rals|ring|s)\b/,
];
export const pointsAtSomebody = (label) => POINTS.some((one) => one.test(words(label)));

// An employer or a job may be called "Partner", "Children" or "Emergency". As the
// title of a page such a word counts only beside ones that make it a person here:
// nothing but these, or at the end what is asked about a person, and never work.
const FILLER = new Set(('a about add additional address addresses all an any applicable are at character child children close contact contacts current detail details do each email employee employer employment enter first for form former from give have his her '
  + 'and another direct domestic former previous present last if immediate info information least legal list main maximum minimum more my name names new no number of on one only optional or other page part personal phone please primary professional provide relationship required second section step '
  + 'tell than the their third three to two up us voluntary who with work business academic you your').split(' '));
const WHOSE = /^(your|my|his|her|their|details?|info|information|contacts?|names?|address|relationship|add|another|current|previous|former|present|last|direct|immediate|\d{1,2})$/;
const ASKED = /^(details?|info|information|particulars|data|demographics?|gender|sex|race|ethnicity|names?|profile|address|birth|relationship|email|phone)$/;

// Whether a question names somebody around the applicant, whatever else it says.
export const namesSomebodyElse = (said) => certain(rest(words(said)).join(' '));

// The title of a page, or of its document: "Emergency Contact | Example Co". The
// number of a job stands beside its "Reference:".
const JOB_NUMBER = /\breference\s*(number|no\.?|id|code)?\s*[:#]?\s*([a-z]{1,3}[\s-])?[a-z]*\d{3}\S*/gi;
export const partsOfTitle = (title) => title.replace(JOB_NUMBER, ' ').split(/\s*[|:]\s*|\s+[\u00b7\u2022\u2013\u2014-]\s+/).filter((part) => part.trim());
export const titleAboutSomebodyElse = (title) => partsOfTitle(title).some((part) => {
  if (!aboutSomebodyElse(part)) return false;
  const all = rest(words(part));
  if (certain(all.join(' '))) return true;
  if (all.some((one) => WORK.has(one) || PLACE.has(one) || one === 'group')) return false;
  return ASKED.test(all.at(-1)) || (all.some((one) => WHOSE.test(one)) && all.every((one) => EITHER.test(one) || FILLER.has(one) || /^([a-z]|\d{1,2})$/.test(one)));
});

// A heading that says that what follows is about the applicant after all.
const APPLICANT = /^((section|step|part) \w{1,2} )?((tell us )?(more )?about )?(you|yourself|me|(the )?(applicant|candidate)|(your|my|(the )?(applicant|candidate)) (own |personal |basic |contact )*(details?|information|info|particulars|profile))$/;
export const namesApplicant = (heading) => APPLICANT.test(words(heading));

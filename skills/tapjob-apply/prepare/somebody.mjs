// Whether the heading or name of a part of a form says that it is about somebody
// other than the applicant. One that is missed gets the person's own answers in
// somebody else's fields, and one too many only costs a question. So a word that
// is not known here never makes a part the applicant's own: only the lists of what
// plainly is ordinary do, and what is added to those needs a test.

// Only ever somebody around the applicant, wherever they stand and whatever follows.
const CERTAIN = [
  /\bsomeones\b/, // "partner's", from `words`
  /\b(spouses?|husbands?|wife|wives|next of kin|dependants?|dependents?(?! (up)?on\b)|beneficiar(y|ies)|referees?|referrers?|relatives|siblings?|grandparents?|grandchild(ren)?|step(child(ren)?|parents?)|significant others?|in laws?)\b|\bfianc[e\u00e9]/,
  /\bemergency contacts?\b/,
  /\b(family|household) members?\b/,
  /\b(domestic|civil|life|unmarried) partners?\b/,
  /\byour references\b/,
  /\b(in case of|in an|in the event of an?|in event of) emergency$/,
  /\b(contact|call|notify|reach|inform)\b.*\bemergency$/,
  /\b(person|someone|somebody|who) (we (can|should|may) |should we |to |can we )(contact|call|notify)\b/,
  /\b(alternate|alternative|secondary) contacts?\b(?! (phone|telephone|mobile|numbers?|no|methods?|email|times?)\b)/,
  /\b(referred|refers|referring) (by|you)\b|\bwho referred\b|\breferring (person|employee|colleague)\b/,
  /\brefer (a|your) (friend|colleague)\b/,
];
// Somebody too, but jobs and employers are called that as well.
const EITHER = /^(partners?|child|children|parents?|parental|guardians?|spousal|family|mothers?|fathers?|son|daughters?|brother|sisters?|household|kin|relative|friends?|nominees?|emergency|references?|referrals?)$/;
// What plainly names work. "Partner Manager" has nothing else beside the person.
const WORK = new Set(('work services service department departments medicine careers career jobs vacancies vacancy hiring recruitment leave management manager managers officer officers analyst analysts coordinator coordinators '
  + 'ordinator worker workers assistant assistants nurse nurses nursing teacher teachers engineer engineers specialist specialists consultant consultants director directors executive executives administrator administrators '
  + 'advisor advisors adviser advisers technician technicians therapist therapists lawyer lawyers solicitor solicitors practitioner practitioners developer developers representative representatives '
  + 'programme programmes program programs planning response operations success marketing sales enablement law accident ward clinic newspaper media news').split(' '));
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
  /\b(our|join the) (\w+ )?(partners|family)\b/g,
];
// The same, but only beside other work: "Business partner details" is a person's.
const AS_WORK = [
  /\b(business|channel|strategic|technology|talent|finance|people) (?=partners?\b)/g,
  /\bhr (?=(work )?partners?\b)/g,
  /\byoung people\b/g,
  /\bworking with (?=(\w+ )?(children|parents|guardians|partners)\b)/g,
  /\breference (data|library|laboratory)(?= (\w+ )*(analyst|manager|engineer|specialist|assistant|technician)s?$)/g,
];

// The words of a heading. "Partner's" says that a person is meant, which
// "Children's" alone does not. "Dependent care" is no person by itself.
const OWNER = /(?<![\p{L}\p{N}])(partner|parent|child|guardian|mother|father|son|daughter|brother|sister|relative|friend|nominee|reference)(s'(?!\p{L})|'s(?!\p{L}))/gu;
const words = (said) => said.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc\u00b4`]/g, "'").replace(OWNER, ' someones ').replace(/'s\b|(?<=s)'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\bdependent (?=care\b)/g, 'family ').trim();
const certain = (said) => CERTAIN.some((one) => one.test(said));
// A heading without what is nobody, in its words.
const rest = (said) => AS_WORK.reduce((all, one) => all.replace(one, 'work '), NOBODY.reduce((all, one) => all.replace(one, ' '), said)).split(' ').filter(Boolean);

export function aboutSomebodyElse(heading) {
  const said = words(heading);
  if (certain(said)) return true;
  const all = rest(said);
  const others = all.filter((one) => !EITHER.test(one));
  if (others.length === all.length) return false;
  // References are given by managers and teachers, so no work makes one ordinary.
  if (all.some((one) => /^references?$/.test(one))) return true;
  return !(others.some((one) => WORK.has(one)) && others.every((one) => WORK.has(one) || NEUTRAL.has(one) || /^([a-z]|\d{1,2})$/.test(one)));
}

// An employer or a job may be called "Partner", "Children" or "Emergency". As the
// title of a page such a word counts only beside ones that make it a person here:
// nothing but these, or at the end what is asked about a person, and never work.
const FILLER = new Set(('a about add additional address addresses all an any applicable are at character child children close contact contacts current detail details do each email employee employer employment enter first for form former from give have his her '
  + 'and another domestic if immediate info information least legal list main maximum minimum more my name names new no number of on one only optional or other page part personal phone please primary professional provide relationship required second section step '
  + 'tell than the their third three to two up us voluntary who with work business academic you your').split(' '));
const WHOSE = /^(your|my|his|her|their|details?|info|information|contacts?|names?|address|relationship|references)$/;
const ASKED = /^(details?|info|information|particulars|data|demographics?|gender|sex|race|ethnicity|names?|profile|address|birth|relationship)$/;

// The title of a page, or of its document: "Emergency Contact | Example Co".
export const titleAboutSomebodyElse = (title) => title.split(/\s*[|:]\s*|\s+[\u00b7\u2022\u2013\u2014-]\s+/).some((part) => {
  if (!aboutSomebodyElse(part)) return false;
  if (certain(words(part))) return true;
  const all = rest(words(part));
  if (all.some((one) => WORK.has(one) || one === 'group')) return false;
  return ASKED.test(all.at(-1)) || (all.some((one) => WHOSE.test(one)) && all.every((one) => EITHER.test(one) || FILLER.has(one) || /^([a-z]|\d{1,2})$/.test(one)));
});

// A heading that says that what follows is about the applicant after all.
const APPLICANT = /^((section|step|part) \w{1,2} )?((tell us )?(more )?about )?(you|yourself|me|(the )?(applicant|candidate)|(your|my|(the )?(applicant|candidate)) (own |personal |basic |contact )*(details?|information|info|particulars|profile))$/;
export const namesApplicant = (heading) => APPLICANT.test(words(heading));

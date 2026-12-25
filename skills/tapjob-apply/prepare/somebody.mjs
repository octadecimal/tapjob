// Whether the heading or name of a part of a form says that it is about somebody
// other than the applicant. It goes by what the whole heading says: "Partner
// details" is about a partner, "Partner Manager" and "Children's Services" are
// not. A name that is missing here gets the person's own answers in somebody
// else's fields, so add to it with a test.

// Always somebody else, wherever they stand.
const PHRASES = [
  /\bemergency contacts?\b(?! (cent(re|er)s?|handl\w+|officers?|operat\w+|agents?|manag\w+|teams?|lines?|services?|coordinat\w+)\b)/,
  /\bnext of kin\b/,
  /\b(in case of|in an|in the event of an?|in event of) emergency( contact)?$/,
  /\b(contact|call|notify|reach|inform)\b.*\bemergency$/,
  /\b(person|someone|somebody|who) (we (can|should|may) |should we |to |can we )(contact|call|notify)\b/,
  /\b(alternate|alternative|secondary) contacts?$/,
  /\b(referred|refers|referring) (by|you)\b|\bwho referred\b|\breferring (person|employee|colleague)\b/,
  /\brefer (a|your) (friend|colleague)\b/,
  /\byour (spouses?|husband|wife|partner|child|children|dependan?ts?|dependent children|parents?|guardians?|relatives?|referees?|references?|referrer|beneficiar(y|ies)|family members?|household members?)\b(?! (in|for|of|to|compan\w+|organi\w+|numbers?|no|id|code)\b)/,
  /^(relatives?|family members?) (who|employed|working|that)\b/,
];
// Somebody else when the heading says nothing more than that.
const PERSON = new Set(('emergency spouse spouses husband wife partner dependant dependants dependent dependents child children parent parents guardian guardians mother father sibling siblings '
  + 'relative relatives family household kin friend referee referees reference references referral referrals referrer referrers beneficiary beneficiaries nominee').split(' '));
const FILLER = new Set(('a about add additional address addresses all an and another any applicable are at close contact contacts current detail details do domestic civil each email enter first '
  + 'for form former from give have his her their if immediate info information least legal list main maximum member members minimum more my name names new next no of on one only optional or other '
  + 'page part phone please primary provide relationship required second secondary section step tell than the third three to two up us voluntary who with you your').split(' '));
const REFERENCE_KINDS = /\b(professional|personal|business|work|employment|employer|employee|academic|character|job|trade)(?= (references?|referees?|referrals?|referrers?)\b)/g;
// The number of a job or an application, and the applicant's own last name.
const NOBODY = /\breferences? (numbers?|no|id|code|ref)\b.*|\breference(?= (?!([1-9]|10)( of \d+)?$)\S*\d).*|\bfamily names?\b/g;
// These head a longer line too: "References - give two".
const HEADS = /^(references|referees|dependan?ts|spouse|beneficiaries|family members)$/;

const words = (said) => said.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/'s\b|(?<=s)'/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const parts = (text) => text.replace(REFERENCE_KINDS, '').split(' ').filter(Boolean);

export function aboutSomebodyElse(heading) {
  const said = words(heading).replace(NOBODY, ' # ').trim();
  if (PHRASES.some((one) => one.test(said))) return true;
  const only = (text) => {
    const all = parts(text);
    return all.some((one) => PERSON.has(one)) && all.every((one) => PERSON.has(one) || FILLER.has(one) || /^([a-z]|\d{1,2})$/.test(one));
  };
  if (only(said)) return true;
  const [head, ...rest] = String(heading).split(/\s*[:(\u2013\u2014]\s*|\s+-\s+/);
  return rest.length > 0 && HEADS.test(words(head).replace(REFERENCE_KINDS, '').trim());
}

// An employer or a job may be called "Partner", "Children" or "Emergency". As the
// title of a page such a word counts only beside one that makes it a person here.
const CERTAIN = /^(references|referees|dependan?ts|spouses?|beneficiar(y|ies)|relatives|referrers?)$/;
const WHOSE = /^(your|my|his|her|their|details?|info|information|contacts?|names?|address|relationship)$/;

// The title of a page, or of its document: "Emergency Contact | Example Co".
export const titleAboutSomebodyElse = (title) => title.split(/\s*[|:]\s*|\s+[\u00b7\u2022\u2013\u2014-]\s+/).some((part) => aboutSomebodyElse(part)
  && (PHRASES.some((one) => one.test(words(part))) || parts(words(part)).some((one) => CERTAIN.test(one) || WHOSE.test(one))));

// A heading that says that what follows is about the applicant after all.
const APPLICANT = /^((section|step|part) \w{1,2} )?((tell us )?(more )?about )?(you|yourself|me|(the )?(applicant|candidate)|(your|my|(the )?(applicant|candidate)) (own |personal |basic |contact )*(details?|information|info|particulars|profile))$/;
export const namesApplicant = (heading) => APPLICANT.test(words(heading));

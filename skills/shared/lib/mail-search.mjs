// The only searches of a mailbox a skill may make, ready to use. Each one names
// the employers it is about and the sites their mail comes from, and starts at
// the first attempt. They are Gmail searches, with the time in the query itself.
import { company, HIRING_SYSTEMS, nameWords, SENDS_FOR, SHARED_MAIL, site, siteOfUrl } from './employers.mjs';

const GMAIL_LIMIT = 1200;
// Claude does not say whose mailbox its Gmail tool searches. There every query is
// held to mail delivered to the account setup recorded, or sent from it: another
// mailbox then has nothing to show. When finding nothing counts: mailbox.mjs.
export const inMailbox = (query, mailbox, session) => (session ? `deliveredto:${mailbox} ${query}` : query);
export const sentFrom = (query, mailbox) => `in:sent from:${mailbox} ${query}`;
// Setup has the person make these two alerts, and only they count. The second
// and third are the first, made apart.
export const ALERT_SEARCH = 'from:(linkedin.com OR indeed.com)';
export const ALERT_SEARCHES = [ALERT_SEARCH, 'from:linkedin.com', 'from:indeed.com'];

// Words that fill a mailbox. An employer called by nothing else cannot be
// searched for by name.
const EVERYDAY = new Set(`
  about above access account across action active add address advance after again age agency agent ahead air alert all alliance along already also always am an and angel animal another
  answer any anyone app apple apply april are area arrive art as ask assembly asset at august auto available away
  baby back bad balance ball bank bar base basic be beach bear beat beautiful because become bed been before begin being believe below benefit best better between beyond big bill bird birthday
  black blend block blue board boat body bolt bond bonus book boost border bot both bottom box boy brain branch brand bread break bridge bright bring broad brother brown bubble budget
  build building bus business busy but button buy by
  calendar call calm came camp can candidate canvas capital car card care career case cash cat catalog catch center central certain chain chair chance change channel charge chart chase chat
  check chief child choice choose church circle city class clean clear click client clock close cloud club coast code coffee cold collective color come comfort common community compass complete
  computer concert confirm connect contact content control cook cool copy core corner cost could count country course court cover craft create credit crew cross crown cup current custom customer cut
  daily dark dash data date daughter day deal dear december decide deep deliver delivery design desk detail develop did digital dinner direct discover discovery dish do doctor does dog done door
  down dream dress drink drive drop during
  each earlier early earth easy eat echo edge education eight either element else email empire employment empower end energy engine enjoy enough enter equal essential even event ever every everyone
  everything example excellent except exchange expert explore express extra eye
  face fact fair faith fall family fan far farm fast father favorite february feel fellow few field fifth figure file fill final finance find fine fire first fish fit five flash flat flex flight
  floor flow flower fly focus follow food foot for force foreign forest form forward found foundation four frame free freedom fresh friday friend from front fruit fuel full fun fund future
  game gap garden gate gather gave general get gift girl give glad glass global go goal gold good got grand graph gray great green grid ground group grow growth guest guide guild
  had hair half hall hand happy harbor hard harvest has have he head health hear heart heat height hello help her here hero hey high hill him his history hold holiday home honest honey hope horizon
  horse hospital host hot hour house how human hundred
  i ice idea if image impact important in inbox include indeed index industry info information innovation inside insight instant insurance interest international interview into invite invoice is
  island issue it item its
  january job join journey joy july jump june junior just
  keep key kid kind king kitchen know
  lab lake land language large last late later launch law lead leader learn learning least leave left legal less lesson let letter level library life light like lime line link lion list listen
  little live local lock logic long look loop lot love low loyal lucky lunch
  made magic mail main make man manager many map march mark market master match matter may maybe me mean measure media medical medium meet meeting member memory men menu mercury message meta metal
  method metro middle might mile milk mind mine minute mirror miss mission mix mobile model modern moment monday money month moon more morning most mother motion mountain move movie much music
  must my
  name nation national native natural nature near need nest net network never new news next nice night nine no noble none noon north not note notes nothing notice notion november now number
  object ocean october of off offer office official often oil ok okay old on once one online only open option or oracle orange orbit order origin other our out outside over own
  pace page paid paper parent park part partner party pass past path patient pay payment peace pen people perfect person personal phone photo physical piece pilot pink place plaid plain plan plane
  planet plant plate platform play please plus pocket point policy pool poor popular port position positive possible post power practice present press price primary prime print private pro problem
  process product profile program progress project promise promo proof property protect public pulse pure purple purpose put
  quality quarter queen question quick quiet quit
  race radio rain raise ramp range rapid rate rather reach read ready real really reason receipt receive recent recipe record red reference reflect region regular relay release remember reminder
  remote rent reply report request rest result retail return review reward rich ride right ring rise river road robot rock role roof room root rose round route row run
  safe safety said sale salt same sand saturday save saw say scale school science scope sea search season seat second secret secure security see seed segment select self sell send senior sense sent
  september serve service session set seven shape share she sheet shell shift ship shoe shop short should show side sign signal silver simple since single sister site six size sky slack sleep slice
  slow small smart smile snow so social society soft software solar solid solution some someone something son song soon sorry soul sound source south space spark special speed spirit split sport
  spot spring square stable staff stage stand standard star start state station status stay steady step still stone stop store storm story straight stream street stride strike string stripe
  strong student studio study stuff style subject success such sugar summer summit sun sunday super supply support sure surface sweet swift switch system
  table take talent talk tall target task tax tea teach team tech technology tell ten term test text than thank thanks that the their them then there these they thing think third this those though
  thought thousand three through thrive thursday ticket tide tiger time tiny tip title to today together told tomorrow tonight too took tool top total touch tour toward tower town track trade
  train training transfer transport travel tree trip true trust truth try tuesday turn twelve twenty twin two type
  under understand union unique unit united unity universal university until up update upon urban us use user usual
  vacation valley value van various vault vector venture verify very via video view village vision visit vital voice volume volunteer
  wait walk wall want war warm was wash watch water wave way we weather web wednesday week weekend welcome well went were west what wheel when where which while white who whole why wide wife wild
  will win wind window wine wing winter wire wise wish with within without woman women wonder wood word work workday world would write wrong
  yard year yellow yes yesterday yet you young your
  zero zone zoom
  co company corp corporation gmbh inc limited llc ltd plc`.trim().split(/\s+/));
const BOILERPLATE = new Set(`
  browser condition confidential copyright disclaimer discount login logout membership newsletter noreply notification notify password preference privacy promotion promotional
  recipient refund reserved setting shipment shipping statement subscribe subscribed subscriber subscription transaction unauthorized unsubscribe unsubscribed verification
`.trim().split(/\s+/));
const everyday = (word) => EVERYDAY.has(word) || (word.endsWith('s') && EVERYDAY.has(word.slice(0, -1)));
const boilerplate = (word) => BOILERPLATE.has(word) || (word.endsWith('s') && BOILERPLATE.has(word.slice(0, -1)));
// Two Latin letters or fewer in all, or only single letters and everyday words.
function findsAnything(name) {
  const words = nameWords(name);
  const letters = words.join('').match(/\p{L}/gu) ?? [];
  if (letters.some((letter) => !/\p{Script=Latin}/u.test(letter))) return false;
  return letters.length < 3 || (words.length === 1 && boilerplate(words[0])) || words.every((word) => word.length === 1 || everyday(word));
}
const APPLICATION = 'subject:(application OR applying OR applied OR candidate OR candidacy)';
// What a receipt, a reply or a rejection says. Loose words such as role or position
// match newsletters, so many that the check could not finish.
const HISTORY_WORDS = '("your application" OR "application for" OR "application to" OR "application with" OR "application at" OR "application was" OR "application has" OR "you applied" OR "for applying" OR "applying for" OR "applying to" OR "your interest in" OR "your candidacy" OR "your interview" OR subject:(application OR applying OR applied OR candidate OR candidacy OR interview))';
const EXCLUDE_ALERTS = ' -from:jobalerts-noreply@linkedin.com -from:jobs-listings@linkedin.com -from:alert@indeed.com';

// A posting supplies the name and address, so neither may bring an operator.
const phrase = (text) => {
  const plain = String(text ?? '').replace(/[^\p{L}\p{M}\p{N} .&'’+-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(plain) ? [`"${plain}"`] : [];
};
const domains = (name) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name ?? '') ? [name, ...Object.keys(SENDS_FOR).filter((from) => SENDS_FOR[from] === name)] : []);
const ofAddress = (address) => {
  const [, domain] = /^[a-z0-9._+-]+@([a-z0-9.-]+)$/i.exec(address) ?? [];
  if (!domain) return [];
  // The address itself finds what a mail system says about a message to it.
  return [...(SHARED_MAIL.includes(domain.toLowerCase()) ? [`from:${address}`] : domains(site(domain)).map((d) => `from:${d}`)), `"${address}"`];
};
const after = (since) => (since ? ` after:${Math.floor(Date.parse(since) / 1000)}` : '');

// about: [{ employer?, urls?, addresses?, since? }]. sent: also what the person
// wrote to them, or `only` that. history: true scopes employer-name searches to
// application-related mail, avoids bare shared hiring-system senders, and excludes job alerts.
export function mailSearches(about, { sent = false, history = false } = {}) {
  const groups = [];
  const unchecked = [];
  const dated = about.map((one) => ({ ...one, since: Number.isFinite(Date.parse(one.since)) ? one.since : '' })).sort((a, b) => a.since.localeCompare(b.since));
  const formatGroup = ({ names, terms, since }) => {
    const parts = [
      ...(names.size ? [`((${[...names].join(' OR ')}) ${HISTORY_WORDS})`] : []),
      ...terms,
    ];
    return `(${parts.join(' OR ')})${history ? EXCLUDE_ALERTS : ''}${after(since)}`;
  };
  for (const { employer, urls = [], addresses = [], since, common } of dated) {
    const sites = urls.map((url) => siteOfUrl(url)).filter(Boolean);
    const ownDomains = (history ? sites.filter((s) => !HIRING_SYSTEMS.has(s)) : sites).flatMap(domains);
    const systemDomains = history ? sites.filter((s) => HIRING_SYSTEMS.has(s)).flatMap(domains) : [];
    const ownSenders = [...(sent === 'only' ? [] : ownDomains.map((d) => `from:${d}`)), ...(sent ? ownDomains.map((d) => `to:${d}`) : []), ...addresses.flatMap(ofAddress)];
    const systemSenders = sent === 'only' ? [] : systemDomains.map((d) => `from:${d}`);
    let named = phrase(company(employer));
    const names = [];
    const terms = [...ownSenders];
    if (named.length && (common || findsAnything(company(employer)))) {
      if (history && systemSenders.length) terms.push(`((${systemSenders.join(' OR ')}) ${named[0]})`);
      else if (!ownSenders.length && (since || history)) terms.push(`(subject:${named[0]} ${APPLICATION})`);
    } else if (named.length) {
      if (history) names.push(named[0]);
      else terms.unshift(named[0]);
    }
    if (!names.length && !terms.length) {
      unchecked.push(String(employer ?? ''));
      continue;
    }
    let group = groups.at(-1);
    const mergedNames = new Set([...group?.names ?? [], ...names]);
    const mergedTerms = new Set([...group?.terms ?? [], ...terms]);
    // Each group starts at its first attempt, which is its earliest.
    if (group && Boolean(group.since) === Boolean(since) && formatGroup({ names: mergedNames, terms: mergedTerms, since: group.since }).length <= GMAIL_LIMIT - 30) {
      group.names = mergedNames;
      group.terms = mergedTerms;
    } else {
      groups.push(group = { names: new Set(names), terms: new Set(terms), since });
    }
  }
  return { queries: groups.map(formatGroup), unchecked };
}

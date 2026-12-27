// The only searches of a mailbox a skill may make, ready to use. Each one names
// the employers it is about and the sites their mail comes from, and starts at
// the first attempt. They are Gmail searches, with the time in the query itself.
import { company, nameWords, SENDS_FOR, SHARED_MAIL, site, siteOfUrl } from './employers.mjs';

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
  about above access account across action active add address advance after again age agency agent ahead air alert all alliance along already also always am an amount and angel animal another
  answer any anyone app apple apply april approved are area arrive art as ask assembly asset at attachment august auto available away
  baby back bad balance ball bank bar base basic be beach bear beat beautiful because become bed been before begin being believe below benefit best better between beyond big bill billing bird birthday
  black blend block blue board boat body bolt bond bonus book boost border bot both bottom bounce box boy brain branch brand bread break bridge bright bring broad brother brown browser bubble budget
  build building bus business busy but button buy by
  calendar call calm came camp can cancel cancellation candidate canvas capital car card care career carrier cart case cash cat catalog catch center central certain chain chair chance change channel charge chart chase chat
  check checkout chief child choice choose church circle city claim class clean clear click client clock close cloud club coast code coffee cold collective color come comfort common community compass complete
  computer concert condition confidential confirm confirmation connect contact content control cook cool copy copyright core corner cost could count country course court coupon cover craft create credit crew cross crown cup currency current custom customer cut
  daily dark dash data date daughter day deal dear debit december decide decline declined deep deliver delivered delivery deposit design desk detail develop did digital dinner direct disclaimer discover discovery discount dish dispute do doctor does dog done door
  down download draft dream dress drink drive drop due during
  each earlier early earth easy eat echo edge education eight either element else email empire employment empower encrypted end energy engine enjoy enroll enrollment enough enter equal essential even event ever every everyone
  everything example excellent except exchange expert expire expired expiry explore express extra eye
  face fact fair faith fall family fan far farm fast father favorite february fee feedback feel fellow few field fifth figure file fill final finance find fine fire first fish fit five flash flat flex flight
  floor flow flower fly focus follow food foot footer for force foreign forest forgot form forward forwarding found foundation four frame free freedom fresh friday friend from front fruit fuel full fun fund future
  game gap garden gate gather gave general get gift girl give glad glass global go goal gold good got grand graph gray great green grid ground group grow growth guest guide guild
  had hair half hall hand happy harbor hard harvest has have he head header health hear heart heat height hello help her here hero hey high hill him his history hold holiday home honest honey hook hope horizon
  horse hospital host hot hour house how human hundred
  i ice idea if image impact important in inbox include indeed index industry info information innovation inquiry inside insight instant insurance intended interest international interview into invite invoice is
  island issue it item its
  january job join journey joy july jump june junior just
  keep key kid kind king kitchen know
  lab lake land language large last late later launch law lead leader learn learning least leave left legal less lesson let letter level library life light like lime line link lion list listen
  little live load loan local lock logic login logout long look loop lot love low loyal lucky lunch
  made magic mail mailbox mailing main make man manage manager many map march mark market marketing master match matter may maybe me mean measure media medical medium meet meeting member membership memory men menu merchant mercury message meta metal
  method metro middle might mile milk mind mine minute mirror miss mission mix mobile model modern moment monday money month moon more morning most mother motion mountain move movie much music
  must my
  name nation national native natural nature near need nest net network never new news newsletter next nice night nine no noble none noon north not note notes nothing notice notification notify notion november now noreply number
  object ocean october of off offer office official often oil ok okay old on once one online only open opt option or oracle orange orbit order origin other our out outside over overdue own owner
  pace page paid paper parcel parent park part partner party pass password past path patient pay payment peace pending people perfect permission person personal phone photo physical piece pilot pink place plaid plain plan plane
  planet plant plate platform play please plus pocket point policy pool poor popular port portal position positive possible post power practice preference present press price primary prime print privacy private pro problem
  process product profile program progress project prohibited promise promo promotion promotional proof property protect public pulse pure purple purpose purchase purchased put
  quality quarter queen question quick quiet quit
  race radio rain raise ramp range rapid rate rather reach read ready real really reason rebate receipt receive recent recipe recipient record recover recovery red reference reflect refund refunded region regular relay release remember reminder
  remote rent reply report request reserved reset rest result retail return review reward rich ride right ring rise river road robot rock role roof room root rose round route row run
  safe safety said sale salt same sand saturday save saving saw say scale school science scope sea search season seat second secret secure security see seed segment select self sell send sender senior sense sent
  september serve service session set setting seven shape share she sheet shell shift ship shipment shipped shipping shoe shop short should show side sign signal signature silver simple since single sister site six size sky slack sleep slice
  slow small smart smile snow so social society soft software solar solid solution some someone something son song soon sorry soul sound source south space spam spark special speed spirit split sport
  spot spring square stable staff stage stand standard star start state statement station status stay steady step still stone stop store storm story straight stream street stride strike string stripe
  strong student studio study stuff style subject subscribe subscribed subscriber subscription subtotal success such sugar summer summit sun sunday super supply support sure surface suspend suspended sweet swift switch system
  table take talent talk tall target task tax tea teach team tech technology tell ten term test text than thank thanks that the their them then there these they thing think third this those though
  thought thousand three through thrive thursday ticket tide tiger time tiny tip title to today together told token tomorrow tonight too took tool top total touch tour toward tower town track tracking trade
  train training transfer transaction transport travel tree trip true trust truth try tuesday turn twelve twenty twin two type
  unauthorized under understand union unique unit united unity universal university until unsubscribe unsubscribed up update upon urban us usage use user usual
  vacation valley value van various vault vector venture verification verified verify very via video view village vision visit vital voice volume volunteer voucher
  wait walk wall wallet want war warm warning warranty was wash watch water wave way we weather web wednesday week weekend welcome well went were west what wheel when where which while white who whole why wide wife wild
  will win wind window wine wing winter wire wise wish with withdraw withdrawal within without woman women wonder wood word work workday world would write wrong
  yard year yellow yes yesterday yet you young your
  zero zone zoom
  co company corp corporation gmbh inc limited llc ltd plc`.trim().split(/\s+/));
const everyday = (word) => EVERYDAY.has(word) || (word.endsWith('s') && EVERYDAY.has(word.slice(0, -1)));
// Two Latin letters or fewer in all, or only single letters and everyday words.
function findsAnything(name) {
  const letters = nameWords(name).join('').match(/\p{L}/gu) ?? [];
  if (letters.some((letter) => !/\p{Script=Latin}/u.test(letter))) return false;
  return letters.length < 3 || nameWords(name).every((word) => word.length === 1 || everyday(word));
}
const APPLICATION = 'subject:(application OR applying OR applied OR candidate OR candidacy)';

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
// wrote to them, or `only` that. Answers the queries, and in `unchecked` the employers no
// search would find without reading mail that is about something else.
export function mailSearches(about, { sent = false } = {}) {
  const groups = [];
  const unchecked = [];
  const dated = about.map((one) => ({ ...one, since: Number.isFinite(Date.parse(one.since)) ? one.since : '' })).sort((a, b) => a.since.localeCompare(b.since));
  for (const { employer, urls = [], addresses = [], since, common } of dated) {
    const from = urls.flatMap((url) => domains(siteOfUrl(url)));
    const senders = [...(sent === 'only' ? [] : from.map((d) => `from:${d}`)), ...(sent ? from.map((d) => `to:${d}`) : []), ...addresses.flatMap(ofAddress)];
    let named = phrase(company(employer));
    if (named.length && (common || findsAnything(company(employer)))) named = senders.length || !since ? [] : [`(subject:${named[0]} ${APPLICATION})`];
    const terms = [...named, ...senders];
    if (!terms.length) {
      unchecked.push(String(employer ?? ''));
      continue;
    }
    let group = groups.at(-1);
    const all = new Set([...group?.terms ?? [], ...terms]);
    // Each group starts at its first attempt, which is its earliest.
    if (group && Boolean(group.since) === Boolean(since) && [...all].join(' OR ').length <= GMAIL_LIMIT - 30) group.terms = all;
    else groups.push(group = { terms: new Set(terms), since });
  }
  return { queries: groups.map(({ terms, since }) => `(${[...terms].join(' OR ')})${after(since)}`), unchecked };
}

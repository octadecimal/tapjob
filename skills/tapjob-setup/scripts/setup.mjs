// Guided setup, one step at a time. It reads what the agent gathered on standard
// input and prints the next step as JSON: something to read, writes to perform,
// a question for the person, or a stop. The Sheet is the state, so a later run
// continues from what was actually saved. In the project it writes only
// .tapjob/setup.json, accounts-shown.json, setup-reads.json, binding.json and
// a copy of a résumé attached in chat. The setup files
// hold IDs, the account and the résumé path; beside the machine's locks, only
// which folder is waiting for a new Sheet. It opens no connection and reads no
// mail. The clock is this machine's.
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, NEW_SCHEMA_VERSION, PERMISSION_KINDS, SCHEMA_VERSION, SCHEMA_VERSIONS, TABS, TAB_NAMES, tabNamesForVersion, tabsForVersion, TapjobError } from '../../shared/lib/schema.mjs';
import { parseSchemaVersion } from '../../shared/lib/profile.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { giveBack, keepSave, retirePendingSave } from '../../shared/lib/claude-saves.mjs';
import { copyFolderFault, proven } from '../../shared/lib/context.mjs';
import { MORE_PER_EMPLOYER } from '../../shared/lib/history.mjs';
import { assemblePages, parseTable, encodeCell, encodeRecord } from '../../shared/lib/table.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { LEAVE_BLANK, DECLINE } from '../../shared/lib/answers.mjs';
import { TOPICS } from '../../shared/lib/demographics.mjs';
import { isUuid, isTime, isDate, isObject } from '../../shared/lib/values.mjs';
import { sha256, digestOf } from '../../shared/lib/digest.mjs';
import { acquireLocalLock, creatingDir, holdsLocalLock, isFullPath, isLockBlock, LockError, localLockState, lockErrorReason, releaseLocalLock, renewLocalLock, resolveLockRoot, standingLock, takeOverLocalLock } from '../../shared/lib/local-lock.mjs';
import { access, readSearches, searchesFault, trashStatus } from '../../shared/lib/sheet-file.mjs';
import { checkWriter, claimLock, holdsLock, describeLock, checkAccount, checkSheet, STALE_AFTER_MINUTES } from '../../shared/lib/writer.mjs';
import { renderScreen, external, screenTime, savedZone } from '../../shared/lib/render.mjs';

// What the connected apps must be able to do before anything is created.
export const CAPABILITIES = ['accountMetadata', 'fileMetadata', 'findFiles', 'createSheet', 'addTab', 'readRows', 'appendRows', 'updateCells'];
export const TITLE_PREFIX = 'Tapjob - ';
// Drive matches the start of any word, so titles are filtered here afterwards.
const SHEETS_NAMED = "name contains 'Tapjob' and mimeType = 'application/vnd.google-apps.spreadsheet'";
const QUERIES = { active: `${SHEETS_NAMED} and trashed = false`, trashed: `${SHEETS_NAMED} and trashed = true` };
// Claude's Drive tool calls the same field `title`.
const queriesFor = (c) => (c.session ? Object.fromEntries(Object.entries(QUERIES).map(([name, query]) => [name, query.replace(/^name /, 'title ')])) : QUERIES);

// A tab of its own for checking how the app saves text, so an interrupted check
// never touches a record tab. It is left empty.
export const CHECK_TAB = 'Setup check';
const CHECKS = {
  append: ['=1+1', '+15550100', '12345678901234567890', '2026-01-02', 'true', '{"check":["=1+1",true]}', true],
  update: ['=2+2', '+15550199', '98765432109876543210', '2026-03-04', 'false', '{"check":["+2",false]}', false],
};

const QUESTIONS = [
  'Which job titles should we look for?',
  'Where can you work, including remote and on-site limits?',
  'What pay floor should filter postings? It never goes on a form.',
  'For required salary questions, what approved figure (currency, pay period, base or total), or should I ask each time?',
  'Where are you authorized to work?',
  'Where do you need sponsorship?',
  'What citizenship answer applies for each country?',
  'When can you start, would you relocate, and which employers or kinds of work should I skip?',
  'Which reference or portfolio links may I use, and where?',
  'How should I handle optional demographic questions? If you choose decline or leave blank, I do that for every demographic question you have not answered yourself. '
    + 'If you choose ask, I ask you even when the question is optional. You can also give your own answers by topic now. '
    + 'They go in your private Sheet for reuse across employers and countries. I ask when no option clearly fits.',
  'Are these the contact details for your application forms, and what goes where one is missing?',
];
const CHOICES = { 3: ['No pay floor'], 4: ['Ask each time'], 9: ['None'], 10: ['Ask me', 'Decline to answer', 'Leave blank'], 11: ['All correct'] };
// Question 11: what nearly every form asks for. The email is always the account's.
const CONTACT = 11;
const DETAILS = { name: 'Full name', phone: 'Phone', city: 'City', state: 'State or province', country: 'Country' };
// Where an address names its state or province.
const HAS_STATES = /^(the )?(us|usa|u\.s\.a?\.?|united states( of america)?|ca|canada)$/i;

const PERMISSIONS = {
  standardConsent: ['Standard consents', 'Tick ordinary application declarations and consents'],
  emailVerification: ['Email verification', 'Use a code or link sent to you while applying'],
  emailApplication: ['Email applications', 'Send your application by email when a posting asks for it'],
  coverLetter: ['Cover letters', 'Write truthful tailored cover letters'],
};
// Claude Code cannot send an application email (checkMailReady), so its permission is
// not asked for there. One saved elsewhere stays, and can still be changed.
const offered = (c) => PERMISSION_KINDS.filter((kind) => !(c.session && kind === 'emailApplication'));
const SITES = { linkedin: 'LinkedIn', indeed: 'Indeed' };
const OUTCOMES = ['verified', 'skipped', 'incomplete'];
const PERIODS = ['year', 'month', 'week', 'day', 'hour'];
const SALARY = 'salaryExpectation';
// Questions answered one country at a time: the Answers field and its wording.
const BY_COUNTRY = {
  5: ['workAuthorization', (c) => `Are you authorized to work in ${c}?`],
  6: ['sponsorshipRequired', (c) => `Do you need sponsorship to work in ${c}?`],
  7: ['citizenship', (c) => `What is your citizenship answer for ${c}?`],
};

// Identifiers Tapjob never stores, whatever a reply or résumé holds.
const PRIVATE_KEY = /pass(word|wd|port)|^pin$|ssn|social.?sec|national.?id|government.?id|tax.?id|licen[cs]e.?(no|num)|secur.*(answer|question)|cookie|token|session|verification.?(code|link)|date.?of.?birth|^dob$|street|home.?address/i;
const PRIVATE_VALUE = /\b\d{3}-\d{2}-\d{4}\b|\bpassword\s*[:=]/i;

class Stop extends Error {
  constructor(reason, fix) {
    super(reason);
    this.fix = fix;
  }
}
const AGAIN = 'Say “set up Tapjob” again';
const stop = (reason, ...fix) => {
  throw new Stop(reason, fix.length ? [...fix, `${AGAIN} after that.`] : [`${AGAIN} once that is fixed.`]);
};

// ---- Replies -----------------------------------------------------------------

// About the input alone. The agent puts it right, or asks for that one answer again, so no
// screen goes with it.
const refuse = (what) => {
  throw Object.assign(new Stop(`${what} could not be saved as given, so nothing from this reply was saved`), { misused: true });
};
const words = (v, what, max = 500) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) refuse(what);
  if (PRIVATE_VALUE.test(v)) refuse(`${what} (it looks like it holds a private identifier)`);
  return v.trim();
};
const list = (v, what, { min = 0 } = {}) => {
  if (!Array.isArray(v) || v.length < min || v.length > 50) refuse(what);
  return v.map((x) => words(x, what, 200));
};
const money = (v, what) => {
  if (!isObject(v) || !(Number.isFinite(v.amount) && v.amount > 0) || !/^[A-Z]{3}$/.test(v.currency ?? '')
    || !PERIODS.includes(v.period) || !['base', 'total', ''].includes(v.basis)) refuse(what);
  return { amount: v.amount, currency: v.currency, period: v.period, basis: v.basis };
};
// null drops a country's saved answer. An empty reply only says that what is
// already saved is all of it, so it needs something saved.
const byCountry = (v, what, saved) => {
  if (!isObject(v)) refuse(what);
  const entries = Object.entries(v).map(([country, value]) => {
    if (!/^[A-Z]{2}$/.test(country)) refuse(what);
    return [country, value === null ? '' : words(value, what)];
  });
  if (!saved && !entries.some(([, value]) => value)) refuse(what);
  return entries;
};

// What is known of the person: what the résumé says until question 11 is answered, even
// in part, and from then on only what they saved.
function contactOf({ answers }, stated, told = false) {
  const saved = (field) => answers.find((a) => a.scope.field === field && a.value !== '' && ofSetup(a))?.value;
  // Saved as "city, state" where addresses name one, and else as "city, country".
  const [place, country] = [saved('location') ?? '', saved('country')];
  const cut = place.lastIndexOf(', ');
  const last = cut < 0 ? '' : place.slice(cut + 2);
  const [city, state] = last && (last === country || !country || HAS_STATES.test(country)) ? [place.slice(0, cut), last === country ? '' : last] : [place, ''];
  const own = { name: saved('fullName'), phone: saved('phone'), city, state: saved('state') ?? state, country };
  const read = isObject(stated.contact) ? stated.contact : {};
  const known = told || Object.values(own).some(Boolean) ? own : { name: stated.name, phone: stated.phone, ...read };
  return Object.fromEntries(Object.keys(DETAILS).map((key) => [key, typeof known[key] === 'string' ? known[key].trim() : '']));
}
// `declined`: what they keep back. It is not missing until they give it.
const lacking = (contact, declined = []) => Object.keys(DETAILS).filter((key) => contact[key] === '' && !declined.includes(key)
  && (key !== 'state' || (contact.country ? HAS_STATES.test(contact.country) : !declined.includes('country'))));
const declinedIn = (profile) => (Array.isArray(profile.facts?.setupDeclined) ? profile.facts.setupDeclined : []);

// Each answer becomes changes to Profile objects and to Answers rows.
// A row is { field, jurisdiction, question, value }.
function reply(number, value, saved, declined = []) {
  const what = `Your answer to question ${number}`;
  const out = { search: {}, rows: [] };
  const row = (field, question, v, jurisdiction = 'any') => out.rows.push({ field, jurisdiction, question, value: v });
  if (number === 1) out.search.titles = list(value, what, { min: 1 });
  if (number === 2) out.search.locations = list(value, what, { min: 1 });
  if (number === 3) out.search.payFloor = value === 'none' ? null : money(value, what);
  if (number === 4) {
    // "ask" saves no figure; a blank row below retires an earlier one.
    out.retire = (field) => field.startsWith(`${SALARY}/`);
    if (value !== 'ask') {
      const { amount, currency, period, basis } = money(value, what);
      if (!basis) refuse(`${what} (say whether the figure is base or total pay)`);
      row(`${SALARY}/${currency}/${period}/${basis}`, `Salary expectation, ${currency} per ${period}, ${basis} pay`, String(amount));
    }
  }
  if (BY_COUNTRY[number]) {
    // Countries add to what is saved, so a cut-off reply is finished, not redone.
    const [field, question] = BY_COUNTRY[number];
    for (const [country, v] of byCountry(value, what, saved.length > 0)) row(field, question(country), v, country);
  }
  if (number === 8) {
    if (!isObject(value)) refuse(what);
    if (value.excluded != null) out.search.skipEmployers = list(value.excluded, what);
    if (value.skipKinds != null) out.search.skipKinds = list(value.skipKinds, what);
    if (value.startDate != null) row('startDate', 'When can you start?', words(value.startDate, what));
    if (value.relocate != null) row('willingToRelocate', 'Would you relocate?', words(value.relocate, what));
  }
  if (number === 9) {
    if (!Array.isArray(value)) refuse(what);
    out.links = {
      items: value.map((link) => {
        if (!isObject(link) || !['reference', 'portfolio'].includes(link.kind) || !/^https:\/\/[^\s/@]+(\/\S*)?$/i.test(link.url ?? '')) refuse(what);
        return { kind: link.kind, url: link.url, placements: list(link.placements, what) };
      }),
    };
  }
  if (number === 10) {
    out.retire = (f) => f === 'demographics';
    const given = isObject(value) ? value : { choice: value };
    const choices = { decline: DECLINE, blank: LEAVE_BLANK, ask: null };
    if (typeof given.choice !== 'string' || !Object.hasOwn(choices, given.choice)) refuse(what);
    const choice = choices[given.choice];
    if (choice) row('demographics', 'Optional demographic questions', choice);
    if (given.answers !== undefined) {
      if (!isObject(given.answers)) refuse(what);
      for (const [topic, answer] of Object.entries(given.answers)) {
        if (!TOPICS.includes(topic)) refuse(`${what} (an unknown demographic topic)`);
        const value = answer === null ? '' : words(answer, what);
        const blank = /^(?:blank|skip|leave (?:it )?(?:blank|empty))[.!]?$/i.test(value);
        row(`demographics.${topic}`, topic.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`), blank ? LEAVE_BLANK : value);
      }
    }
  }
  if (number === CONTACT) {
    // What they leave out is right as it was shown. `null` is a detail they keep back,
    // so it is not missing: a form that needs it asks for it then.
    if (!isObject(value) || Object.keys(value).some((key) => !Object.hasOwn(DETAILS, key))) refuse(what);
    const told = Object.fromEntries(Object.entries(value).map(([key, v]) => [key, v === null ? null : words(v, what, 100)]));
    // Another town or country never keeps the old state.
    const moved = ['city', 'country'].some((key) => saved[key] && told[key] && told[key] !== saved[key]);
    const now = { ...saved, ...(moved && { state: '' }), ...told };
    if (now.phone && (now.phone.match(/\d/g) ?? []).length < 5) refuse(`${what} (the phone number)`);
    const states = HAS_STATES.test(now.country ?? '');
    out.declined = Object.keys(DETAILS).filter((key) => (told[key] === undefined ? declined.includes(key) : told[key] === null));
    out.open = lacking(now, out.declined).length > 0;
    row('fullName', 'What is your full name?', now.name ?? '');
    row('phone', 'What is your phone number?', now.phone ?? '');
    row('country', 'Which country do you live in?', now.country ?? '');
    row('state', 'Which state or province do you live in?', states ? '' : now.state ?? '');
    row('location', 'Where do you live?', now.city ? [now.city, states ? now.state : now.country].filter(Boolean).join(', ') : '');
  }
  return out;
}

function checkFacts(facts) {
  const bad = () => refuse('The facts read from your résumé');
  if (!isObject(facts) || !isObject(facts.stated) || !isObject(facts.provisional)) bad();
  const walk = (value) => {
    if (typeof value === 'string') return PRIVATE_VALUE.test(value) ? bad() : undefined;
    if (value === null || typeof value !== 'object') return undefined;
    for (const [key, inner] of Object.entries(value)) {
      if (PRIVATE_KEY.test(key)) bad();
      walk(inner);
    }
    return undefined;
  };
  walk(facts);
  return { stated: facts.stated, provisional: facts.provisional };
}

function grant(kind, value, today) {
  const what = `The ${PERMISSIONS[kind][0]} permission`;
  const reach = (v) => v === 'any' || (Array.isArray(v) && v.every((x) => typeof x === 'string' && x));
  if (!isObject(value) || typeof value.enabled !== 'boolean' || !reach(value.jurisdictions) || !reach(value.recipients)) refuse(what);
  const { enabled, jurisdictions, recipients, expiresAt } = value;
  if (expiresAt !== undefined && !isTime(expiresAt)) refuse(what);
  return { enabled, scope: { jurisdictions, recipients }, date: today, ...(expiresAt ? { expiresAt } : {}) };
}

// ---- This machine ------------------------------------------------------------

function inGit(folder) {
  return existsSync(join(folder, '.git')) || (dirname(folder) !== folder && inGit(dirname(folder)));
}

// null when there is none. One that cannot be read, or lacks what it must hold,
// stops setup: what it recorded may still be true.
function readJson(file, what, valid, fix = (path) => `Ask whoever set up Tapjob to look at ${path}.`) {
  if (!existsSync(file)) return null;
  const value = tryJson(file);
  return value && valid(value) ? value : stop(`${what} on this machine is damaged`, fix(external(file, 300)));
}
function tryJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
const isAddress = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+$/.test(v);
// Either may be from before the account was recorded.
const isBinding = (b) => [b.profileId, b.deviceId].every(isUuid) && typeof b.sheetId === 'string' && b.sheetId !== ''
  && Number.isInteger(b.writerEpoch) && b.writerEpoch > 0 && (b.mailbox === undefined || isAddress(b.mailbox))
  && (b.copy === undefined || typeof b.copy === 'boolean');
const isPending = (p) => [p.profileId, p.deviceId].every(isUuid) && (p.mailbox === undefined || isAddress(p.mailbox))
  && (p.reading === undefined || typeof p.reading === 'string') && (p.createRequestedBy === undefined || isUuid(p.createRequestedBy)) && (p.lookedFor === undefined || (Array.isArray(p.lookedFor) && p.lookedFor.every(isUuid)));

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  for (let tries = 0; ; tries += 1) {
    try {
      renameSync(`${file}.tmp`, file);
      return;
    } catch (error) {
      // On Windows another program, such as a virus scanner, may hold it briefly.
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries === 20) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

function checkProject(input) {
  if (Number(process.versions.node.split('.')[0]) < 24) stop('Tapjob needs Node.js 24 on this machine', 'Ask whoever set up Tapjob to install it.');
  if (!isFullPath(input.project)) stop('Setup needs the full path of the data project folder', 'Open your own Tapjob project folder and give its full path as `project`.');
  const folder = resolve(input.project);
  if (!existsSync(folder) || inGit(folder) || inGit(realpathSync.native(folder))) stop('This folder cannot hold personal records: it is missing or inside a Git repository', 'Open your own Tapjob project folder.');
  const at = (name) => join(folder, '.tapjob', name);
  const install = tryJson(at('install.json'));
  if (!install || existsSync(at('switch.json')) || typeof install.revision !== 'string' || !install.revision
    || !['shared', 'tapjob-setup'].every((name) => install.entries?.[name])) {
    stop('The installed Tapjob skills could not be checked', 'Ask whoever set up Tapjob to run the installer on this machine.');
  }
  return { at, folder, install, has: (name) => Boolean(install.entries[name]) };
}

function checkTools(c, input) {
  // Claude shows no account. There the person names it, and the Sheet's owner proves it.
  const missing = CAPABILITIES.filter((name) => !(Array.isArray(input.capabilities) && input.capabilities.includes(name)) && !(c.session && name === 'accountMetadata'));
  if (missing.length) stop(`Gmail or Drive cannot do something setup needs here: ${missing.join(', ')}`, 'Turn on the Gmail and Google Drive apps for this session.');
  if (typeof input.interpretsInput !== 'boolean') stop('How the Sheet reads typed text is unknown, so nothing can be written safely', 'Ask for setup to check how the Drive app writes cells.');
}

const START_OVER = 'To choose another account instead, say “start setup over”.';

// The one account setup works with, or the question which one. `recorded` is
// the account this machine already started with. Addresses compare exactly, and
// with several linked only the person decides, even when one is in both apps.
// Their choice counts only for exactly the lists that were shown.
function chooseAccount(c, recorded) {
  const { accounts, useAccount } = c.input;
  const { gmail, drive } = accounts ?? {};
  const read = (v) => Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && v.every(isAddress);
  if (!read(gmail) || !read(drive)) stop('The accounts connected to Gmail and Drive could not be read, or one is connected twice', 'Connect your own account once to both apps.');
  const both = gmail.filter((a) => drive.includes(a));
  if (recorded !== undefined) {
    const others = c.binding ? [] : [START_OVER];
    if (useAccount !== undefined && useAccount !== recorded) stop('This setup already uses another account, so nothing was changed', 'Go on with the account it started with.', ...others);
    if (!both.includes(recorded)) stop('The account set up for Tapjob is not connected to both Gmail and Drive', 'Connect the account used for setup.', ...others);
    return recorded;
  }
  if (!both.length) stop('Gmail and Drive have no account in common', 'Connect your own account to both apps.');
  const single = gmail.length === 1 && drive.length === 1;
  const lists = digestOf([[...gmail].sort(), [...drive].sort()]);
  const path = c.project.at('accounts-shown.json');
  if (useAccount !== undefined && (single || tryJson(path)?.lists === lists)) {
    if (!both.includes(useAccount)) stop('That account is not connected to both Gmail and Drive', 'Give the full address of one that is, exactly as listed, or connect it in the Drive app first.');
    return useAccount;
  }
  if (single) return both[0];
  writeJson(path, { lists });
  const only = (list, app) => list.filter((a) => !both.includes(a)).map((a) => [a, `${app} only`]);
  return ask(c, 'account', 'Account', ['More than one account is connected', 'Tapjob will use only the one you choose, for Gmail and for your Sheet'],
    ['Say which address to use.', 'If yours is not connected to both apps, connect it in the Drive app first.', 'Say “stop” to set up later.'],
    [{ headers: ['Account', 'Connected to'], rows: [...both.map((a) => [a, 'Gmail and Drive']), ...only(gmail, 'Gmail'), ...only(drive, 'Drive')].map(([a, apps]) => [external(a), apps]) }],
    [{ question: `Which address should Tapjob use for Gmail and your Sheet? These addresses are connected to both apps: ${both.map((address) => external(address)).join(', ')}.`,
      choices: [...both, 'Stop'] }]);
}

// The same in Claude, whose tools do not say which account they work for. The
// person says it, once they were asked to look, and it is held against the owner of
// the new Sheet before anything is written.
function namedAccount(c, recorded) {
  const { connectedAccount: told } = c.input;
  if (recorded !== undefined) {
    if (told !== undefined && told !== recorded) stop('This setup already uses another account, so nothing was changed', 'Go on with the account it started with.', ...(c.binding ? [] : [START_OVER]));
    return recorded;
  }
  const path = c.project.at('accounts-shown.json');
  if (told !== undefined && tryJson(path)?.lists === CLAUDE_ASKED) return isAddress(told) ? told : stop('That is not a whole email address', 'Give the full address, exactly as Google shows it.');
  writeJson(path, { lists: CLAUDE_ASKED });
  return ask(c, 'account', 'Account', ['Claude does not show Tapjob which Google account it uses', 'Gmail, Google Drive and Google Sheets must all be connected to the same one', 'Nothing has been created yet'],
    ['Look in Claude’s settings, under Connectors, and connect all three to your own account.', 'Then give its full address, exactly as Google shows it, and say that all three use it.', 'Say “stop” to set up later.']);
}
const CLAUDE_ASKED = 'claude-code';

// Saved before Drive is first searched, so that no later step, thread or change of
// the connected accounts can move setup to another one.
function saveAccount(c) {
  const path = c.project.at('setup.json');
  if (!c.pendingFile) {
    c.pendingFile = { profileId: randomUUID(), deviceId: randomUUID(), mailbox: c.mailbox };
    mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(path, `${JSON.stringify(c.pendingFile)}\n`, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      stop('Another setup run has just started in this folder', 'Go on in that thread, or close it.');
    }
  } else if (c.pendingFile.mailbox !== c.mailbox) {
    c.pendingFile = { ...c.pendingFile, mailbox: c.mailbox };
    writeJson(path, c.pendingFile);
  }
  rmSync(c.project.at('accounts-shown.json'), { force: true });
}

function readResume(path, c) {
  try {
    if (!isFullPath(path)) return null;
    if (inside(c.project.folder, path)) {
      const project = realpathSync.native(c.project.folder);
      const real = realpathSync.native(path);
      if (!inside(project, real) || (inResumeFolder(c, path) && real !== join(project, relative(c.project.folder, path)))) return null;
    }
    if (!statSync(path).isFile()) return null;
    return { file: path, name: basename(path), digest: sha256(readFileSync(path)) };
  } catch {
    return null;
  }
}

function inside(folder, file) {
  const path = relative(folder, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function temporaryResume(file) {
  const isTemporary = (path, root) => inside(root, path) || /(?:^|[\\/])\.(?:t3|codex|claude)[\\/](?:[^\\/]+[\\/])*attachments[\\/]/i.test(path);
  const root = tmpdir();
  return isTemporary(resolve(file), root) || isTemporary(realpathSync.native(file), existsSync(root) ? realpathSync.native(root) : root);
}

function inResumeFolder(c, file) {
  const parts = relative(join(c.project.folder, 'resume'), file).split(sep);
  return parts.length === 2 && /^[a-f0-9]{8}$/.test(parts[0]);
}

function attachment(c, resume) {
  if (inResumeFolder(c, resume.file) || !temporaryResume(resume.file)) return resume;
  const name = c.input.resumeName;
  if (name === undefined) return null;
  if (typeof name !== 'string' || !name || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) || name.length > 255
    || PRIVATE_VALUE.test(name)
    || /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$)(?:\s*\.|$)/i.test(name)
    || extname(name).toLowerCase() !== extname(resume.name).toLowerCase()) refuse('The résumé file name');
  const folder = join(c.project.folder, 'resume', resume.digest.slice(0, 8));
  return { ...resume, name, file: join(folder, name), original: resume.file };
}

function copyAttachment(c, resume) {
  if (!resume.original) return;
  const project = realpathSync.native(c.project.folder);
  const folder = join(project, 'resume', resume.digest.slice(0, 8));
  const dest = join(folder, resume.name);
  const staged = join(folder, `.${randomUUID()}.tmp`);
  try {
    for (const dir of [dirname(folder), folder]) {
      try { mkdirSync(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (realpathSync.native(dir) !== dir || !lstatSync(dir).isDirectory()) throw new Error('Linked résumé folder');
    }
    const bytes = readFileSync(resume.original);
    if (sha256(bytes) !== resume.digest) throw new Error('Résumé changed during setup');
    const fd = openSync(staged, 'wx', 0o600);
    try {
      try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
      try {
        linkSync(staged, dest);
      } catch (error) {
        if (error.code !== 'EEXIST' || readResume(resume.file, c)?.digest !== resume.digest || !lstatSync(dest).isFile()) throw error;
      }
    } finally {
      rmSync(staged, { force: true });
    }
  } catch {
    stop('The attached résumé could not be copied into your data folder', 'Give the full path to a stable copy of the résumé, then say “set up Tapjob”.');
  }
}

// ---- Screens and results -----------------------------------------------------

const dayIn = (now, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

function screen(c, context, items, actions, tables = []) {
  const show = (more) => renderScreen({ skill: 'Setup', context: [context], time: screenTime(c.now, c.timeZone), items: [...items, ...more], tables, actions });
  c.showWith = show;
  return show([]);
}
const ask = (c, name, context, items, actions, tables, asks) => ({
  step: 'ask', ask: name,
  asks: asks ?? [{
    question: [...items, ...(tables ?? []).flatMap(({ rows }) => rows.map((row) => row.join(' · '))), ...actions].join('\n'),
    choices: actions,
  }],
  screen: screen(c, context, items, actions, tables),
});
const resumeNameAsk = (c) => ask(c, 'resumeName', 'Résumé', ['What was the original file name of the résumé you attached, including its extension?'],
  ['Give its original file name.', 'Say “stop” to set up later.']);
const need = (name, more = {}) => ({ step: 'need', need: name, ...more });
// What the agent already sent and sends again as it was is in `resend`. In Claude Code
// the file and its rows are asked for at once: its search has shown whose the file
// is, and the hook shows no row before the file is judged here.
function needSheet(c, name, sheetId, read = 'metadata', tabList = TAB_NAMES) {
  const rows = { sheetId, read: 'rows', tabs: [...tabList, CHECK_TAB] };
  if (!c.session) return need(name, read === 'rows' ? rows : { sheetId, read });
  const resend = [...(name === 'candidate' ? ['found'] : []), ...(read === 'rows' ? ['file'] : [])];
  return need(name, { ...rows, read: read === 'rows' ? read : 'both', resend });
}
// A Sheet that is not bound yet. The hook of Claude Code keeps the rows only of the
// one named here (claude-reads.mjs).
function needCandidate(c, sheetId, read, tabList = TAB_NAMES) {
  if (c.session && c.pendingFile.reading !== sheetId) {
    c.pendingFile = { ...c.pendingFile, reading: sheetId };
    writeJson(c.project.at('setup.json'), c.pendingFile);
  }
  return needSheet(c, 'candidate', sheetId, read, tabList);
}
const perform = (ops) => ({ step: 'do', ops });

// ---- Locks -------------------------------------------------------------------

// This run's hold on a lock of this machine, or why not. What was read before the
// lock was taken may be out of date, so a newly taken one answers with `reread`.
function localLock(c, key, deviceId, { rows, reread = null } = {}) {
  const held = othersLock(c, key, deviceId);
  if (held) {
    const paused = oldRun(c, { held, rows });
    if (paused) return paused;
  }
  return claimLocal(c, key, deviceId, held) ? reread : null;
}

function othersLock(c, key, deviceId) {
  const held = localLockState(key, c.locks);
  return held?.holder?.deviceId === deviceId && held.holder.runId === c.runId ? null : held;
}

// Takes the lock, from its dead holder if there is one. False if it was already
// this run's.
function claimLocal(c, key, deviceId, held) {
  const owner = { deviceId, runId: c.runId };
  const got = held ? takeOverLocalLock(key, held.holder, owner, { ...c.locks, step: held.step }) : acquireLocalLock(key, owner, c.locks);
  if (!got.ok && (held || got.holder?.runId !== c.runId)) stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  return got.ok;
}

const hasOpenAttempt = (rows) => {
  const [header, ...list] = rows?.Applications ?? [];
  const at = header?.indexOf('state') ?? -1;
  return at >= 0 && list.some((row) => row[at] === 'submitting');
};

// The only way past a lock another run left, on this machine, in the Sheet or
// both: that run was last active long enough ago, has no attempt open, and a
// person says it stopped. Returns their question, or null to go on.
function oldRun(c, { held, lock, rows }) {
  const attempt = () => hasOpenAttempt(rows) && stop('An application attempt is still open, so the lock its run left stays', 'Say “check my receipts” to settle that attempt.');
  // That run ended itself, and only could not clear its lock in the Sheet.
  if (!held && lock && !standingLock({ lock, writerEpoch: lock.epoch }, c.binding.sheetId, c.locks)) {
    attempt();
    return null;
  }
  if (held && !held.holder) stop('A lock on this machine cannot be read', `Ask whoever set up Tapjob to delete ${external(held.dir, 300)} after checking nothing is running.`);
  const minutes = Math.min(held?.minutes ?? Infinity, lock ? describeLock(lock, { now: c.now }).minutes : Infinity);
  if (!(minutes >= STALE_AFTER_MINUTES)) {
    stop(`Another run on this machine was active ${minutes} minutes ago and may still be going`, `Wait ${STALE_AFTER_MINUTES - minutes} minutes, and finish or close other Tapjob threads.`);
  }
  attempt();
  if (c.input.oldRunStopped === true) return null;
  return ask(c, 'oldRunStopped', 'Paused', [`An earlier run on this machine did not finish · last active ${minutes} minutes ago`, 'Nothing more will be written until you say it has stopped'],
    ['Close the earlier thread, then say “the old run has stopped”.', 'Say “stop” to leave setup for now.']);
}

const unlockLocal = (c, key, deviceId) => releaseLocalLock(key, { deviceId, runId: c.runId }, c.locks);

// ---- Sheet -------------------------------------------------------------------

// Stops over a Sheet that is not theirs alone, or that `whose` refuses by what its
// Profile says. Only then is anything not read whole read again.
function ownedSheet(c, sheetId, whose) {
  const { file, tabs } = c.input;
  const found = checkSheet({ sheetId }, file, c.mailbox);
  if (!found.ok && !found.missing) stop(found.reason.replace(/\.$/, ''), 'Ask whoever set up Tapjob to check the Sheet’s owner, sharing and trash status in Drive.');
  if (tabs?.Profile?.pages) {
    try {
      whose(profileOf(assemblePages('Profile', tabs.Profile.pages)));
    } catch (error) {
      // `readTabs` comes upon it again.
      if (!['INCOMPLETE_READ', 'CHANGED_READ'].includes(error.code)) throw error;
    }
  }
  if (found.missing) throw new TapjobError('INCOMPLETE_READ', found.reason, { missing: found.missing });
}

// Returns each tab's rows, or null when some are still to be read.
// Reads Profile first so version 1 ignores ApplicationHistory completely.
const creatingV2 = (c, sheetId) => Boolean(sheetId && c.project && tryJson(c.project.at('setup-v2.json'))?.sheetId === sheetId);

function readTabs(c) {
  const { tabNames, tabs } = c.input;
  if (!Array.isArray(tabNames)) return null;
  const rows = {};
  if (tabNames.includes('Profile')) {
    if (!tabs?.Profile?.pages) return null;
    rows.Profile = assemblePages('Profile', tabs.Profile.pages);
  }
  for (const tab of TAB_NAMES) {
    if (tab === 'Profile' || !tabNames.includes(tab)) continue;
    if (!tabs?.[tab]?.pages) return null;
    rows[tab] = assemblePages(tab, tabs[tab].pages);
  }
  const rawVer = rows.Profile ? parseSchemaVersion(profileOf(rows.Profile).schemaVersion) : undefined;
  const wantHistory = rawVer === 2 || (rawVer === undefined && creatingV2(c, c.binding?.sheetId));
  if (wantHistory && tabNames.includes(APPLICATION_HISTORY_TAB)) {
    if (!tabs?.[APPLICATION_HISTORY_TAB]?.pages) {
      // All v1 tabs were read whole; only ApplicationHistory was not asked for yet.
      c.readWhole = true;
      return null;
    }
    rows[APPLICATION_HISTORY_TAB] = assemblePages(APPLICATION_HISTORY_TAB, tabs[APPLICATION_HISTORY_TAB].pages);
  }
  c.readWhole = true;
  return rows;
}

const profileOf = (rows) => (hasData(rows) ? Object.fromEntries(parseTable('Profile', rows).records.map((r) => [r.key, r.value])) : {});

// The first answer was right. Without this it looks as if it had been refused.
const SEARCH_AGAIN = 'What you sent was read and is in the right shape. Setup has only now taken its lock on this computer, so make both searches once more and send `found` again in that shape.';
const searchDrive = (c) => need('found', { titlePrefix: TITLE_PREFIX, owner: c.mailbox, queries: queriesFor(c) });

// What the two searches for the account's Tapjob Sheets found, or what to read
// next. A list without them is only the sender's word that it is whole.
function foundSheets(c) {
  const { found } = c.input;
  const text = (v) => typeof v === 'string' && v !== '';
  if (!isObject(found)) return searchDrive(c);
  // The agent's to put right. The run goes on with its lock, so nothing begins anew.
  const fault = searchesFault(found.searches, queriesFor(c));
  if (fault && failed(c, 'searches') < SEARCH_TRIES) return { ...searchDrive(c), reason: `In \`found\`, ${fault}. Correct that and send \`found\` again in this run. Search again only for what is missing.` };
  const results = fault ? null : readSearches(found.searches);
  if (!results) stop('The two Drive searches were not the ones asked for, or were not read to the end, so no Sheet can safely be made or chosen', 'Ask for setup to search Drive again.');
  succeeded(c, 'searches');
  const hits = new Map([...results.active, ...results.trashed].filter((f) => !text(f.title) || f.title.startsWith(TITLE_PREFIX)).map((f) => [f.id, f]));
  // Claude's search says of each file what its metadata would.
  const told = c.session ? [...results.active, ...results.trashed].filter((f) => text(f.owner)) : [];
  const files = new Map([...told, ...(Array.isArray(found.files) ? found.files : [])].map((f) => [f?.id, f]));
  const unread = [...hits.keys()].filter((id) => !files.has(id));
  if (unread.length) return need('found', { read: 'metadata', sheetIds: [...hits.keys()] });
  // The metadata says what a file is called. These searches are for all of them,
  // so each file's trash status is read from them here.
  const list = [...hits.values()].map(({ id, title }) => {
    const file = files.get(id);
    if (title !== undefined && title !== file.title) stop('A Tapjob Sheet’s name changed while Drive was read', 'Ask for setup to search Drive again.');
    const status = results.status(id);
    return { ...file, trashed: typeof file.trashed === 'boolean' && file.trashed !== status ? undefined : status };
  });
  const sheets = list.map((f) => ({ id: f?.id, title: f?.title, owner: access(f).owner, trashed: trashStatus(f) }));
  if (!sheets.every((f) => text(f.id) && text(f.title) && text(f.owner))) {
    stop('Drive did not give the ID, title and owner of every Tapjob Sheet, so no Sheet can safely be made or chosen', 'Ask for setup to list the Sheets again.');
  }
  // Made by this setup, for somebody else than the person named.
  const strange = c.session && c.pendingFile && sheets.find((f) => f.owner !== c.mailbox && f.title.endsWith(markerOf(c.pendingFile)));
  if (strange) {
    stop(`Claude’s Google Drive is connected to ${external(strange.owner)}, not to ${external(c.mailbox)}, so nothing was written to the new Sheet`,
      `Delete the empty Sheet “${external(strange.title, 100)}” in that account’s Drive.`, 'Connect Gmail, Google Drive and Google Sheets in Claude to one account.', START_OVER);
  }
  const own = sheets.filter((f) => f.owner === c.mailbox && f.title.startsWith(TITLE_PREFIX));
  if (own.some((f) => f.trashed === undefined)) {
    stop('Whether one of your Tapjob Sheets is in the trash is not known, so no Sheet can safely be made or chosen', 'Ask for setup to search Drive again.');
  }
  return own;
}

const blank = (row) => !row || row.every((cell) => cell === '' || cell === null || cell === undefined);
const hasData = (values) => Boolean(values?.slice(1).some((row) => !blank(row)));
const headers = (tab, version = SCHEMA_VERSION) => Object.keys(tabsForVersion(version)[tab].columns);
const trimmedRow = (row = []) => row.slice(0, row.findLastIndex((v) => v !== '' && v !== null && v !== undefined) + 1);
const sameHeader = (a = [], b = []) => a.length === b.length && a.every((v, i) => v === b[i]);

// New tabs and header rows, only ever before any record exists.
// For a new setup that stopped before schemaVersion was written, replaces exact
// version 1 Jobs headers with version 2 headers while no record exists.
function structure(sheetId, rows, version = NEW_SCHEMA_VERSION, { replaceOldHeaders = false, ignoreProfileData = false } = {}) {
  const ops = [];
  const tabList = tabNamesForVersion(version);
  const anyData = Object.entries(rows).some(([name, values]) => (!ignoreProfileData || name !== 'Profile') && hasData(values));
  for (const tab of tabList) {
    if (rows[tab] && !rows[tab].every(blank)) {
      if (replaceOldHeaders && version === NEW_SCHEMA_VERSION && !anyData && tab === 'Jobs' && sameHeader(trimmedRow(rows.Jobs[0]), headers('Jobs', 1))) {
        ops.push({ op: 'writeHeader', sheetId, tab: 'Jobs', header: headers('Jobs', version) });
      }
      continue;
    }
    if (anyData) stop(`The Sheet’s ${tab} tab was removed or emptied`, 'Ask whoever set up Tapjob to restore it from the Sheet’s version history.');
    if (!rows[tab]) ops.push({ op: 'addTab', sheetId, tab });
    ops.push({ op: 'writeHeader', sheetId, tab, header: headers(tab, version) });
  }
  return ops;
}

// Whether the app saves text exactly as written, shown on the new Sheet by one
// append and one update read back. Only this run's rows count as proof: another
// run may have written them another way. The proof is used at once, together
// with clearing it, so nothing has to remember it.
function checkWriting(c, sheetId) {
  const { tabNames, tabs, interpretsInput } = c.input;
  const tab = CHECK_TAB;
  const write = (kind) => [`${kind} ${c.runId} ${interpretsInput}`, ...CHECKS[kind]];
  const encoded = (kind) => write(kind).map((v) => encodeCell(typeof v === 'boolean' ? 'bool' : 'text', v, { interpretsInput }));
  const append = { op: 'appendRows', sheetId, tab, rows: [encoded('append')] };
  if (!tabNames.includes(tab)) return { ops: [{ op: 'addTab', sheetId, tab }, append] };

  const update = (row, values) => values.map((value, column) => ({ tab, row, column, value }));
  const same = (got, want) => got === want || (typeof want === 'boolean' && got === String(want).toUpperCase());
  const is = (kind) => ({ row }) => write(kind).every((want, i) => same(row[i], want)) && blank(row.slice(CHECKS[kind].length + 1));
  const rows = assemblePages(tab, tabs[tab].pages).map((row, i) => ({ row, at: i + 1 })).filter(({ row }) => !blank(row));
  const older = rows.filter(({ row }) => /^'?(append|update) [0-9a-f-]{36} (true|false)$/.test(row[0]) && !String(row[0]).includes(`${c.runId} ${interpretsInput}`));
  if (!rows.every((r) => older.includes(r) || is('append')(r) || is('update')(r))) {
    stop('The Drive app did not save text exactly as it was written, so nothing else will be saved', `Ask whoever set up Tapjob to check how the app writes cells, then delete the “${tab}” tab from the Sheet.`);
  }
  const clear = (list) => ({ op: 'updateCells', sheetId, cells: list.flatMap(({ row, at }) => update(at, row.map(() => ''))) });
  if (rows.some(is('update'))) return { proven: true, ops: [clear(rows)] };
  if (older.length) return { ops: [clear(older)] };
  const [appended] = rows;
  return { ops: [appended ? { op: 'updateCells', sheetId, cells: update(appended.at, encoded('update')) } : append] };
}

function appendOp(c, sheetId, tab, rows, records) {
  const header = rows[tab][0];
  return { op: 'appendRows', sheetId, tab, header, records, rows: records.map((r) => encodeRecord(tab, r, header, { interpretsInput: c.input.interpretsInput })) };
}

const profileRecord = (c, key, value, source) => ({ key, value, scope: '', source, updatedAt: c.now });

// Collects the writes that would bring the Sheet to the wanted state.
function planner(c, rows) {
  const table = { Profile: parseTable('Profile', rows.Profile), Answers: parseTable('Answers', rows.Answers) };
  const options = { interpretsInput: c.input.interpretsInput };
  const appends = { Answers: [], Profile: [] };
  const cells = [];
  const profile = new Map(table.Profile.records.map((r) => [r.key, r.value]));
  const sources = new Map(table.Profile.records.map((r) => [r.key, r.source]));
  const set = (key, value, source) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    const current = profile.get(key);
    // What the person says themselves is noted as theirs, also when it changes nothing.
    if (current === text && (source !== 'person' || sources.get(key) === 'person')) return;
    if (current !== undefined) cells.push(...cellUpdates('Profile', table.Profile, key, { value: text, source, updatedAt: c.now }, options));
    else appends.Profile.push(profileRecord(c, key, text, source));
    profile.set(key, text);
    sources.set(key, source);
  };
  return {
    set,
    answers: table.Answers,
    appends,
    cells,
    ops(sheetId) {
      const ops = [];
      for (const tab of ['Answers', 'Profile']) if (appends[tab].length) ops.push(appendOp(c, sheetId, tab, rows, appends[tab]));
      if (cells.length) ops.push({ op: 'updateCells', sheetId, cells });
      return ops;
    },
  };
}

// Deterministic, so a repeated write finds the row it already added.
function answerId(profileId, field, jurisdiction) {
  const h = sha256(`${profileId}\u0000${field}\u0000${jurisdiction}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function planAnswers(c, plan, profileId, change) {
  const options = { interpretsInput: c.input.interpretsInput };
  // A form's demographic answer can have no choices and still belong to that form.
  const reusable = plan.answers.records.filter((a) => ofSetup(a) && (!a.scope.field.startsWith('demographics.')
    || a.source === 'setup' || a.answerId === answerId(profileId, a.scope.field, a.scope.jurisdiction)));
  const touched = new Set();
  const update = (answer, value) => {
    touched.add(answer.answerId);
    if (answer.value === value) return;
    plan.cells.push(...cellUpdates('Answers', plan.answers, answer.answerId, { value, source: 'setup', ownWording: true, answeredAt: value ? c.now : null }, options));
  };
  for (const { field, jurisdiction, question, value } of change.rows) {
    const same = reusable.filter((a) => a.scope.field === field && a.scope.jurisdiction === jurisdiction);
    for (const answer of same) update(answer, value);
    if (!same.length && value !== '') {
      plan.appends.Answers.push({
        answerId: answerId(profileId, field, jurisdiction), question, choices: [],
        scope: { field, jurisdiction, recipient: 'any', reuse: 'reusable' }, value, source: 'setup', ownWording: true, answeredAt: c.now,
      });
    }
  }
  for (const answer of reusable) {
    if (change.retire?.(answer.scope.field) && !touched.has(answer.answerId) && answer.value !== '') update(answer, '');
  }
}

const ofSetup = (a) => !a.choices.length && a.scope.reuse === 'reusable' && a.scope.recipient === 'any';
const savedCountries = (answers, field) => answers.filter((a) => a.value !== '' && ofSetup(a) && a.scope.field === field);

// The marker can be lost between two writes, so saved data counts as well. It is
// the only record of "ask me each time". Countries are never counted from rows:
// one saved row does not show that the rest were.
function savedQuestions({ profile, answers }) {
  const answered = new Set(Array.isArray(profile.facts?.setupAnswered) ? profile.facts.setupAnswered : []);
  const has = (test) => answers.some((a) => a.value !== '' && ofSetup(a) && test(String(a.scope.field)));
  const { search = {}, links } = profile;
  const saved = {
    1: search.titles?.length > 0,
    2: search.locations?.length > 0,
    3: 'payFloor' in search,
    4: has((f) => f.startsWith(`${SALARY}/`)),
    8: Array.isArray(search.skipEmployers),
    9: Array.isArray(links?.items),
    10: has((f) => f === 'demographics'),
    [CONTACT]: ['fullName', 'phone', 'location', 'country'].every((field) => has((f) => f === field)) && !lacking(contactOf({ answers }, {}), declinedIn(profile)).length,
  };
  for (const [number, is] of Object.entries(saved)) if (is) answered.add(Number(number));
  // Question 8 is open until the employers to skip are known.
  if (!Array.isArray(search.skipEmployers)) answered.delete(8);
  return answered;
}

// ---- Steps -------------------------------------------------------------------

// Which folder on this machine waits for a Sheet it asked for, one file for each
// account. Without it, another folder that cannot see that Sheet yet would make a
// second one.
const creatingFile = (c, mailbox) => join(creatingDir(c.locks.root), `${sha256(mailbox).slice(0, 32)}.json`);
const readCreating = (c, mailbox) => readJson(creatingFile(c, mailbox), 'The record of a Sheet that setup asked for',
  (r) => isUuid(r.profileId) && isFullPath(r.folder),
  (path) => `Ask whoever set up Tapjob to finish or give up that setup, look in Drive for its Sheet, then delete ${path}.`);
// Once Drive lists that Sheet, or it is given up.
const forgetCreating = (c) => {
  if (readCreating(c, c.mailbox)?.profileId === c.pendingFile.profileId) rmSync(creatingFile(c, c.mailbox));
};

// Another folder's unfinished request, once that folder is no longer there to
// finish it. While it is, setup goes on there.
function askedElsewhere(c) {
  const record = readCreating(c, c.mailbox);
  if (!record || record.profileId === c.pendingFile.profileId) return null;
  let open;
  try {
    const theirs = JSON.parse(readFileSync(join(record.folder, '.tapjob', 'setup.json'), 'utf8'));
    open = !isPending(theirs) || (theirs.profileId === record.profileId && Boolean(theirs.createRequestedBy));
  } catch (error) {
    open = !['ENOENT', 'ENOTDIR'].includes(error.code);
  }
  if (open) {
    stop('Another Tapjob folder on this machine asked Drive for your Sheet and has not finished, so no second one will be made',
      `Open ${external(record.folder, 300)} and say “set up Tapjob” there.`, 'If you no longer want that folder, say “start setup over” there, or rename it.');
  }
  return record.profileId;
}

// A person's word that a Sheet asked for is not in Drive. It counts only once
// setup has asked about that very Sheet, and only until the next one is created.
function lookInDrive(c, profileId) {
  const { lookedFor = [], ...pending } = c.pendingFile;
  if (lookedFor.includes(profileId)) {
    if (c.input.noSheetInDrive === true) return null;
  } else writeJson(c.project.at('setup.json'), { ...pending, lookedFor: [...lookedFor, profileId] });
  return ask(c, 'sheetMissing', 'Check Drive', ['An earlier run asked Drive to create your Sheet, and it was not found',
    `Look in ${c.mailbox ? external(c.mailbox) : 'your Drive'} for a file ending in (${external(profileId, 8)}), including in the trash`],
  ['Say “there is no Sheet” after looking, and setup will go on.', 'If it is there, restore it or its name, then say “set up Tapjob”.']);
}

// Forgets the account and everything else from before a Sheet exists.
function startOver(c) {
  if (c.binding) stop('Setup already has its Sheet, so it cannot start over', 'Go on with the account it started with.');
  const pending = c.pendingFile;
  c.mailbox = pending?.mailbox;
  if (c.mailbox) {
    const paused = localLock(c, `setup:${c.mailbox}`, pending.deviceId);
    if (paused) return paused;
  }
  const missing = pending?.createRequestedBy ? lookInDrive(c, pending.profileId) : null;
  if (missing) return missing;
  if (c.mailbox) forgetCreating(c);
  for (const name of ['setup.json', 'accounts-shown.json']) rmSync(c.project.at(name), { force: true });
  return ask(c, 'startedOver', 'Started over', ['Setup forgot the account it started with', 'Nothing in Gmail or Drive was changed'],
    ['Connect the account you want in both Gmail and Drive.', `${AGAIN}.`]);
}

// Which setup a Sheet was made by, at the end of its title.
const markerOf = ({ profileId }) => `(${profileId.slice(0, 8)})`;

function createOrAdopt(c) {
  const { input, mailbox } = c;
  const pending = c.pendingFile;
  if (input.useExisting === undefined && !pending.createRequestedBy) {
    const resume = input.resumeFile && readResume(input.resumeFile, c);
    if (!resume || typeof input.name !== 'string' || !input.name.trim()) {
      return ask(c, 'resume', 'Résumé', ['Setup needs the one résumé file to apply with, and your name', 'Nothing has been created yet'],
        ['Give the full path of your résumé file and your name.', 'Say “stop” to set up later.']);
    }
    if (!attachment(c, resume)) return resumeNameAsk(c);
  }
  const owned = foundSheets(c);
  if (!Array.isArray(owned)) return owned;

  const lockKey = `setup:${mailbox}`;
  const pendingPath = c.project.at('setup.json');
  const marker = markerOf(pending);
  const mine = owned.filter((f) => f.title.endsWith(marker));
  const others = owned.filter((f) => !mine.includes(f) && f.trashed !== true);

  if (input.useExisting !== undefined) return adoptExisting(c, owned.find((f) => f.id === input.useExisting));
  if (mine.length > 1) stop('More than one Sheet matches this setup', 'Ask whoever set up Tapjob to keep one and rename the other.');
  if (mine.some((f) => f.trashed === true)) stop('The Sheet this setup created is in the trash', 'Restore it from the Drive trash.');
  if (!mine.length && others.length) {
    return ask(c, 'existingSheet', 'Existing Sheet', ['You already have a Tapjob Sheet, so no second one will be made', ...others.map((f) => `Sheet · ${external(f.title, 80)} · ID ${external(f.id, 80)}`)],
      ['Say “use my existing Sheet” and which one, if it is yours.', 'Ask whoever set up Tapjob to rename it if it is not, then say “set up Tapjob”.']);
  }

  if (!mine.length) askedElsewhere(c);
  const paused = localLock(c, lockKey, pending.deviceId, { reread: { ...searchDrive(c), reason: SEARCH_AGAIN } });
  if (paused) return paused;

  if (!mine.length) {
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return ask(c, 'resume', 'Your name', ['Setup needs your name for the Sheet’s title'], ['Give your name.', 'Say “stop” to set up later.']);
    for (const profileId of [askedElsewhere(c), pending.createRequestedBy && pending.profileId]) {
      const missing = profileId && lookInDrive(c, profileId);
      if (missing) return missing;
    }
    // Recorded first, so a lost reply can never lead to a second Sheet unnoticed,
    // here or in another folder.
    writeJson(creatingFile(c, mailbox), { folder: dirname(dirname(pendingPath)), profileId: pending.profileId });
    writeJson(pendingPath, { ...pending, createRequestedBy: c.runId, lookedFor: undefined });
    return perform([{ op: 'createSheet', title: `${TITLE_PREFIX}${name} ${marker}` }]);
  }
  // Drive lists it now, for every folder.
  forgetCreating(c);

  const [file] = mine;
  if (input.file?.id !== file.id) return needCandidate(c, file.id);
  ownedSheet(c, file.id, (raw) => {
    if (Object.keys(raw).length && raw.profileId !== pending.profileId) stop('That Sheet already holds another profile’s records', 'Ask whoever set up Tapjob to look at it.');
  });
  const rows = readTabs(c);
  if (!rows) return needCandidate(c, file.id, 'rows');
  const source = input.resumeFile && readResume(input.resumeFile, c);
  if (!source) {
    return ask(c, 'resume', 'Résumé', ['Setup needs the one résumé file to apply with'], ['Give the full path of your résumé file.', 'Say “stop” to set up later.']);
  }
  const resume = attachment(c, source);
  if (!resume) return resumeNameAsk(c);
  copyAttachment(c, resume);
  writeJson(c.project.at('binding.json'), {
    bindingVersion: 1, mailbox, profileId: pending.profileId, sheetId: file.id, deviceId: pending.deviceId, writerEpoch: 1,
    active: true, resumeFile: resume.file, installedRevision: c.project.install.revision,
  });
  writeJson(c.project.at('setup-v2.json'), { sheetId: file.id });
  rmSync(pendingPath, { force: true });
  unlockLocal(c, lockKey, pending.deviceId);
  return needSheet(c, 'sheet', file.id, 'metadata', ALL_TAB_NAMES);
}

// A second machine reads the Sheet that exists. Moving the writer is separate.
function adoptExisting(c, file) {
  const { input, mailbox } = c;
  if (!file || file.trashed === true) stop('That Sheet was not found among your own Tapjob Sheets', 'Name one of the listed Sheets.');
  if (input.file?.id !== file.id) return needCandidate(c, file.id);
  let profile;
  ownedSheet(c, file.id, (raw) => {
    profile = raw;
    if (profile.mailbox !== mailbox || !isUuid(profile.profileId) || !/^[1-9]\d*$/.test(profile.writerEpoch ?? '') || !SCHEMA_VERSIONS.includes(parseSchemaVersion(profile.schemaVersion))) {
      stop('That Sheet is not a Tapjob Sheet for this account that this version can read', 'Ask whoever set up Tapjob to check it.');
    }
  });
  const rows = readTabs(c);
  if (!rows?.Profile) return needCandidate(c, file.id, 'rows', parseSchemaVersion(profile?.schemaVersion) === 2 ? ALL_TAB_NAMES : TAB_NAMES);
  const source = input.resumeFile && readResume(input.resumeFile, c);
  if (!source || source.digest !== profile.resumeDigest) stop('The résumé given here does not match the one that Sheet records', 'Copy the same résumé file to this machine.');
  const resume = attachment(c, source);
  if (!resume) return resumeNameAsk(c);
  // A Sheet this folder asked for is given up with this, and so is its lock.
  const lockKey = `setup:${mailbox}`;
  const { deviceId } = c.pendingFile;
  const paused = localLock(c, lockKey, deviceId);
  if (paused) return paused;
  copyAttachment(c, resume);
  forgetCreating(c);
  writeJson(c.project.at('binding.json'), {
    bindingVersion: 1, mailbox, profileId: profile.profileId, sheetId: file.id, deviceId,
    writerEpoch: Number(profile.writerEpoch), active: true, resumeFile: resume.file, installedRevision: c.project.install.revision,
  });
  rmSync(c.project.at('setup.json'), { force: true });
  unlockLocal(c, lockKey, deviceId);
  return needSheet(c, 'sheet', file.id);
}

function mayWrite(binding, profile) {
  const writer = checkWriter(binding, profile);
  if (!writer.ok) throw new Stop(writer.reason.replace(/\.$/, ''), ['Continue setup on the machine that is set up as the writer.', 'Ask whoever set up Tapjob if the writer should move here.']);
}

const IDENTITY = ['schemaVersion', 'profileId', 'mailbox', 'writerDevice', 'writerEpoch', 'setupComplete'];

// Setup asks for a read again only when nothing given shows a real problem. The
// accounts were judged before.
function checkBound(c, binding) {
  const real = () => {
    const found = c.built && proven({ ...c.input, accounts: undefined }, binding, { setup: false, mailbox: c.mailbox });
    if (found) throw new TapjobError(found.refusal.code, found.refusal.reason);
  };
  let result;
  try {
    result = bound(c, binding);
  } catch (error) {
    if (['INCOMPLETE_READ', 'CHANGED_READ'].includes(error.code)) real();
    throw error;
  }
  if (result.step === 'need') real();
  return result;
}

function bound(c, binding) {
  const { input, mailbox } = c;
  if (!input.file) return needSheet(c, 'sheet', binding.sheetId, 'metadata', creatingV2(c, binding.sheetId) ? ALL_TAB_NAMES : TAB_NAMES);
  if (binding.active !== true) stop('This machine has been turned off as a writer', 'Continue setup on the machine that is set up as the writer.');
  let raw = {};
  ownedSheet(c, binding.sheetId, (seen) => {
    raw = seen;
    if (raw.profileId && raw.profileId !== binding.profileId) stop('This Sheet belongs to another profile', 'Ask whoever set up Tapjob to check which Sheet this machine uses.');
    if (raw.mailbox && raw.mailbox !== mailbox) stop('The connected account is not the one set up for Tapjob', 'Connect the account used for setup.');
    // From here on the Sheet is held to what every other skill asks of it.
    c.built = IDENTITY.every((key) => raw[key] !== undefined);
    if (c.built) mayWrite(binding, { ...raw, writerEpoch: Number(raw.writerEpoch) });
  });
  const rows = readTabs(c);
  const rawVersion = raw.schemaVersion !== undefined ? parseSchemaVersion(raw.schemaVersion) : undefined;
  if (rawVersion === 1) rmSync(c.project.at('setup-v2.json'), { force: true });
  // Only a Profile row saying 2, or Setup's own local record of a new v2 Sheet it is still creating,
  // asks for ApplicationHistory. A Profile saying 1 always wins; without Profile, ask as master does.
  const needTabList = rawVersion === 1
    ? TAB_NAMES
    : (rawVersion === 2 || creatingV2(c, binding.sheetId)) ? ALL_TAB_NAMES : TAB_NAMES;
  if (!rows) return needSheet(c, 'sheet', binding.sheetId, 'rows', needTabList);

  const sheetVersion = rawVersion === 1 ? 1 : NEW_SCHEMA_VERSION;
  const reread = needSheet(c, 'sheet', binding.sheetId, 'rows', tabNamesForVersion(sheetVersion));

  // Nothing is recorded yet: build the tabs, then say who the writer is.
  // Before the first record, the app also has to show that it saves text as
  // written. Its proof is cleared in the batch that writes that record.
  let cleared = [];
  if (!hasData(rows.Profile)) {
    if (input.tabNames.includes(CHECK_TAB) && !input.tabs?.[CHECK_TAB]?.pages) return needSheet(c, 'sheet', binding.sheetId, 'rows', needTabList);
    const ops = structure(binding.sheetId, rows, NEW_SCHEMA_VERSION, { replaceOldHeaders: true });
    const paused = localLock(c, binding.sheetId, binding.deviceId, { rows, reread });
    if (paused) return paused;
    const check = checkWriting(c, binding.sheetId);
    if (ops.length || !check.proven) {
      if (!creatingV2(c, binding.sheetId)) writeJson(c.project.at('setup-v2.json'), { sheetId: binding.sheetId });
      return perform([...ops, ...(check.proven ? [] : check.ops)]);
    }
    cleared = check.ops;
  }
  const records = rows.Profile ? parseTable('Profile', rows.Profile).records : [];
  const identity = {
    schemaVersion: String(sheetVersion), profileId: binding.profileId, mailbox, writerDevice: binding.deviceId,
    writerEpoch: String(binding.writerEpoch), setupComplete: 'false',
  };
  if (Object.keys(identity).some((key) => raw[key] === undefined)) {
    const tabList = tabNamesForVersion(sheetVersion);
    const others = tabList.filter((tab) => tab !== 'Profile').some((tab) => hasData(rows[tab]));
    const agrees = records.every((r) => identity[r.key] === r.value);
    if (others || !agrees) stop('The Sheet’s identity records are incomplete', 'Ask whoever set up Tapjob to look at the Profile tab.');
    const paused = localLock(c, binding.sheetId, binding.deviceId, { rows, reread });
    if (paused) return paused;
    const prepOps = raw.schemaVersion === undefined
      ? structure(binding.sheetId, rows, NEW_SCHEMA_VERSION, { replaceOldHeaders: true, ignoreProfileData: true })
      : [];
    if (prepOps.length) return perform(prepOps);
    const missing = Object.entries(identity).filter(([key]) => raw[key] === undefined);
    return perform([...cleared, appendOp(c, binding.sheetId, 'Profile', rows, missing.map(([k, v]) => profileRecord(c, k, v, 'setup')))]);
  }
  if (!SCHEMA_VERSIONS.includes(rawVersion)) {
    throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${raw.schemaVersion}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
  }
  const unbuilt = structure(binding.sheetId, rows, rawVersion);
  if (unbuilt.length) stop('The Sheet is missing a tab or its headers', 'Ask whoever set up Tapjob to restore it.');

  const store = loadStore(input);
  const { profile } = store;
  const account = checkAccount(profile.mailbox, [mailbox]);
  if (!account.ok) stop(account.reason.replace(/\.$/, ''), 'Connect the account used for setup.');
  mayWrite(binding, profile);
  return guided(c, binding, rows, store);
}

function guided(c, binding, rows, store) {
  const { input } = c;
  const { profile } = store;
  const plan = planner(c, rows);
  const answered = savedQuestions(store);

  // Résumé: the chosen file, checked every run, never substituted.
  const chosen = input.confirmResume === true && input.resumeFile ? input.resumeFile : binding.resumeFile;
  const source = readResume(chosen, c);
  if (!source) stop('The chosen résumé file is not there, and no other file will be used instead', `Put ${external(basename(String(chosen)), 80)} back, or give the path of the résumé to use and confirm it.`);
  const resume = input.confirmResume === true ? attachment(c, source) : source;
  if (!resume) return resumeNameAsk(c);
  const changed = profile.resumeDigest !== undefined && profile.resumeDigest !== resume.digest;
  if (changed && input.confirmResume !== true) {
    return ask(c, 'resumeChanged', 'Résumé', [`Your résumé file has changed since it was saved · ${external(profile.resumeName, 80)}`, 'Nothing will be applied with it until you confirm'],
      ['Say “use the new résumé” to save it and read its facts again.', 'Put the earlier file back, then say “set up Tapjob”.']);
  }
  const facts = input.facts === undefined ? undefined : checkFacts(input.facts);
  if ((changed || !profile.facts) && !facts) return need('facts', { resumeFile: source.file });

  const kept = !changed && profile.facts ? profile.facts : facts;
  let declined = declinedIn(profile);
  const contact = contactOf(store, isObject(kept.stated) ? kept.stated : {}, answered.has(CONTACT) || declined.length > 0);

  // Parse every reply before planning any write, so a bad one saves nothing.
  const replies = Object.entries(input.answers ?? {}).map(([key, value]) => {
    const number = Number(key);
    return Number.isInteger(number) && number >= 1 && number <= QUESTIONS.length
      ? [number, reply(number, value, number === CONTACT ? contact : BY_COUNTRY[number] ? savedCountries(store.answers, BY_COUNTRY[number][0]) : [], declined)]
      : refuse('An answer without a question number');
  });
  const zone = profile.timeZone ?? input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    refuse('The time zone');
  }
  const today = dayIn(c.now, zone);
  const grants = Object.entries(input.permissions ?? {}).map(([kind, value]) => (PERMISSION_KINDS.includes(kind) ? [kind, grant(kind, value, today)] : refuse('An unknown permission')))
    .filter(([kind]) => offered(c).includes(kind) || profile[`permission/${kind}`]);
  const alerts = Object.entries(input.alerts ?? {}).map(([site, value]) => {
    if (!SITES[site] || !OUTCOMES.includes(value?.outcome)) refuse('An alert result');
    // Verified only when the agent or the person saw it listed.
    return [site, value.outcome === 'verified' && value.seenInList !== true ? 'incomplete' : value.outcome];
  });

  if (profile.setupComplete && changed) plan.set('setupComplete', 'false', 'setup');
  if (changed || !profile.resumeName || (input.confirmResume === true && profile.resumeName !== resume.name)) {
    plan.set('resumeName', resume.name, 'résumé');
    plan.set('resumeDigest', resume.digest, 'résumé');
  }
  if (!profile.timeZone) plan.set('timeZone', zone, 'machine');
  if (input.onePerEmployer !== undefined) {
    if (typeof input.onePerEmployer !== 'boolean') refuse('Whether to apply to one role at each employer');
    plan.set('onePerEmployer', String(input.onePerEmployer), 'person');
  } else if (profile.onePerEmployer === undefined) plan.set('onePerEmployer', 'true', 'default');

  const search = { ...profile.search, employerExceptions: profile.search?.employerExceptions ?? [] };
  let links;
  for (const [number, change] of replies) {
    Object.assign(search, change.search);
    links = change.links ?? links;
    declined = change.declined ?? declined;
    planAnswers(c, plan, profile.profileId, change);
    if (change.open) answered.delete(number);
    else if (number !== 8 || Array.isArray(search.skipEmployers)) answered.add(number);
  }
  if (replies.some(([, change]) => Object.keys(change.search).length)) plan.set('search', search, 'setup');
  if (links) plan.set('links', links, 'setup');
  for (const [kind, value] of grants) {
    const saved = profile[`permission/${kind}`];
    const same = saved && digestOf({ ...saved, date: value.date }) === digestOf(value);
    if (!same) plan.set(`permission/${kind}`, value, 'person');
  }
  if (alerts.length) plan.set('alerts', { ...profile.alerts, ...Object.fromEntries(alerts) }, 'person');

  // Last, so an answer is only marked saved once its rows are written.
  const marked = [...answered].sort((a, b) => a - b);
  const nextFacts = { stated: kept.stated, provisional: kept.provisional, ...(marked.length ? { setupAnswered: marked } : {}), ...(declined.length ? { setupDeclined: declined } : {}) };
  if (!profile.facts || digestOf(nextFacts) !== digestOf(profile.facts)) plan.set('facts', nextFacts, 'résumé');

  // A stop between this file and the Sheet write is safe: other bytes are asked
  // about again, and the name in the Sheet is only a label.
  const bindingNow = { ...binding, mailbox: c.mailbox, resumeFile: input.confirmResume === true ? resume.file : binding.resumeFile };
  const bound = digestOf(bindingNow) === digestOf(binding);
  // The same attachment again: its copy here may be lost or changed since.
  const uncopied = resume.original && readResume(resume.file, c)?.digest !== resume.digest;
  const rebind = !bound || uncopied ? { resume, save() {
    if (bound) return;
    writeJson(c.project.at('binding.json'), bindingNow);
    rmSync(c.project.at('accounts-shown.json'), { force: true });
  } } : null;

  const ops = plan.ops(binding.sheetId);
  if (ops.length || rebind) return locked(c, binding, rows, store, ops, rebind);
  return settled(c, binding, rows, store, answered, contact);
}

const lockCell = (c, binding, rows, value) => {
  const plan = planner(c, rows);
  plan.set('lock', value, 'setup');
  return plan;
};

// Clears a lock in the Sheet that another run of this machine left. One that is
// not proven to be this machine's own is left alone, however old.
function staleLock(c, binding, rows, store) {
  const { lock } = store.profile;
  if (lock.device !== binding.deviceId || lock.epoch !== binding.writerEpoch) {
    stop(`The lock in the Sheet belongs to another machine or an earlier writer · last active ${describeLock(lock, { now: c.now }).minutes} minutes ago`,
      'Finish or stop the run on that machine.', 'If that machine is gone, ask whoever set up Tapjob to recover the writer.');
  }
  const held = othersLock(c, binding.sheetId, binding.deviceId);
  const counts = () => Boolean(standingLock({ lock, writerEpoch: lock.epoch }, binding.sheetId, c.locks));
  const counted = counts();
  const paused = oldRun(c, { held, lock, rows });
  if (paused) return paused;
  claimLocal(c, binding.sheetId, binding.deviceId, held);
  if (!counted && counts()) {
    unlockLocal(c, binding.sheetId, binding.deviceId);
    stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  }
  return perform(lockCell(c, binding, rows, '').ops(binding.sheetId));
}

// This run holds the lock in the Sheet. Before it writes or lets go, it must also
// hold the one on this machine, and after a quiet time it first shows in both
// places that it is back. Returns what to do first, or null to go on.
function heldStill(c, binding, rows, { lock }) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const quiet = describeLock(lock, { now: c.now }).state !== 'active';
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
  if (paused || !quiet) return paused;
  if (!renewLocalLock(binding.sheetId, owner, c.locks).ok) stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  return perform(lockCell(c, binding, rows, { ...lock, heartbeat: c.now }).ops(binding.sheetId));
}

// One batch of writes: claim the Sheet lock, write, release it in the same batch.
function locked(c, binding, rows, store, ops, rebind) {
  const { profile } = store;
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  // The Sheet lock is judged first: a fresh one is never worked around.
  if (profile.lock && !holdsLock(profile, owner)) return staleLock(c, binding, rows, store);
  // Its first claim adds a row, which another run may have done since this read.
  const first = !rows.Profile.some((row) => row[0] === 'lock');
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows, reread: first ? needSheet(c, 'sheet', binding.sheetId, 'rows') : null });
  if (paused) return paused;
  if (!holdsLock(profile, owner)) {
    if (rebind) copyAttachment(c, rebind.resume);
    const claim = claimLock({ binding, profile, runId: c.runId, now: c.now });
    if (!claim.ok) stop(claim.reason.replace(/\.$/, ''), 'Wait for the other run to finish.');
    return perform(lockCell(c, binding, rows, claim.value).ops(binding.sheetId));
  }
  const back = heldStill(c, binding, rows, profile);
  if (back) return back;
  // If the copy vanished or the choice changed, release the Sheet before trying to copy again.
  const resume = rebind?.resume;
  if (resume?.original && readResume(resume.file, c)?.digest !== resume.digest) return perform(lockCell(c, binding, rows, '').ops(binding.sheetId));
  rebind?.save();
  const release = lockCell(c, binding, rows, '').cells;
  const last = ops.at(-1)?.op === 'updateCells' ? ops.pop() : { op: 'updateCells', sheetId: binding.sheetId, cells: [] };
  return perform([...ops, { ...last, cells: [...last.cells, ...release] }]);
}

// Nothing left to write from the replies: show what comes next.
function settled(c, binding, rows, store, answered, contact) {
  const { profile } = store;
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const open = QUESTIONS.map((_, i) => i + 1).filter((n) => !answered.has(n));
  const missing = offered(c).filter((kind) => !profile[`permission/${kind}`]);
  const unset = Object.keys(SITES).filter((site) => !OUTCOMES.includes(profile.alerts?.[site]));
  // Completion is the one write still ahead once nothing is left to ask.
  const finishing = !profile.setupComplete && !open.length && !missing.length && !unset.length;
  if (profile.lock && !(finishing && holdsLock(profile, owner))) {
    if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, store);
    const back = heldStill(c, binding, rows, profile);
    if (back) return back;
    return perform(lockCell(c, binding, rows, '').ops(binding.sheetId));
  }

  if (open.length) {
    const gaps = lacking(contact, declinedIn(profile));
    const { stated } = profile.facts;
    const written = stated?.contact?.email ?? stated?.email;
    const details = open.includes(CONTACT) ? [
      ...Object.entries(DETAILS).filter(([key]) => contact[key] || gaps.includes(key)).map(([key, name]) => [name, contact[key] ? external(contact[key], 100) : '! Missing']),
      ['Email', `${external(c.mailbox)}, where receipts arrive${typeof written === 'string' && written && written !== c.mailbox ? `, not ${external(written, 100)} from your résumé` : ''}`],
    ] : [];
    const savedFor = (number) => (BY_COUNTRY[number] ? savedCountries(store.answers, BY_COUNTRY[number][0])
      .map((a) => [external(a.scope.jurisdiction, 2), external(a.value, 80)]) : number === CONTACT ? details : []);
    const asks = open.map((number) => {
      const saved = savedFor(number);
      const question = [QUESTIONS[number - 1], ...saved.map(([key, value]) => `${key} · ${value}`),
        ...(BY_COUNTRY[number] && saved.length ? ['Add what is missing, change an answer, or say that is all.'] : [])].join('\n');
      const choices = number === CONTACT && gaps.length ? undefined : CHOICES[number];
      return { number, question, ...(choices && { choices }), ...(number === 10 && { topics: TOPICS }) };
    });
    const [first] = asks;
    return ask(c, 'questions', 'Questions', [
      `Saved · ${QUESTIONS.length - open.length} of ${QUESTIONS.length}`,
      `Question ${first.number} of ${QUESTIONS.length} · ${first.question.split('\n')[0]}`,
      ...(BY_COUNTRY[first.number] && savedFor(first.number).length ? ['Add what is missing, change an answer, or say that is all.'] : []),
    ], [...(first.choices?.map((choice) => `Say “${choice}”.`) ?? ['Answer the question above.']), 'Say “stop” to finish later. Saved answers are kept.'], [{
      headers: first.number === CONTACT ? ['Contact detail', 'For question 11'] : ['Country', 'Already saved'],
      rows: savedFor(first.number),
    }], asks);
  }
  if (missing.length) {
    const note = 'These stay in force until you change them. Account terms, payments and new kinds of commitment are never covered.';
    const reach = 'All countries and employers';
    const date = dayIn(c.now, profile.timeZone);
    if (c.input.permissionMode === 'oneAtATime') {
      const [kind] = missing;
      const [label, allows] = PERMISSIONS[kind];
      const question = `Allow ${label}? ${allows}. Scope · ${reach}. Date · ${date}. ${note}`;
      return ask(c, 'permissions', 'Permissions', [question],
        ['Say “allow as shown”, “do not allow”, or give the countries or employers to allow.'], [],
        [{ kind, question, choices: ['Allow as shown', 'Do not allow'] }]);
    }
    return ask(c, 'permissions', 'Permissions', [note],
      ['Say “allow all as shown” to allow these permissions.', 'Say “decide one at a time” to answer for each permission.'], [{
        headers: ['Permission', 'What it allows', 'Scope', 'Date'],
        rows: missing.map((kind) => [...PERMISSIONS[kind], reach, date]),
      }], [{
        question: [note, 'Allow all the permissions below as shown, or decide one at a time?', ...missing.map((kind) => [...PERMISSIONS[kind], reach, date].join(' · '))].join('\n'),
        choices: ['Allow all as shown', 'Decide one at a time'],
      }]);
  }
  if (unset.length) {
    const question = `How would you like to set up job alerts for ${unset.map((site) => SITES[site]).join(' and ')}?`;
    const items = [
      'Only LinkedIn and Indeed alerts are read',
      `Titles · ${profile.search.titles.map((t) => external(t, 60)).join(', ')}`,
      `Locations · ${profile.search.locations.map((t) => external(t, 60)).join(', ')}`,
    ];
    const choices = ['Create them for me', 'I’ll do it myself', 'Skip alerts'];
    return ask(c, 'alerts', 'Job alerts', [question, ...items],
      choices.map((choice) => `Say “${choice}”.`), [], [{ question: [question, ...items].join('\n'), choices }]);
  }
  if (!profile.setupComplete) {
    // Every check above ran on this run's fresh read. The flag goes last, alone.
    const complete = Array.isArray(profile.search?.titles) && profile.search.titles.length > 0
      && Array.isArray(profile.search.locations) && profile.search.locations.length > 0
      && 'payFloor' in profile.search && Array.isArray(profile.search.skipEmployers)
      && Array.isArray(profile.search.employerExceptions)
      && ['resumeName', 'resumeDigest', 'timeZone'].every((k) => profile[k]) && profile.onePerEmployer !== undefined
      && offered(c).every((k) => isDate(profile[`permission/${k}`].date) || isTime(profile[`permission/${k}`].date));
    if (!complete) stop('Some saved settings are missing or not in the expected form', 'Ask to change the answer that is missing, or ask whoever set up Tapjob to check the Profile tab.');
    const plan = planner(c, rows);
    plan.set('setupComplete', 'true', 'setup');
    return locked(c, binding, rows, store, plan.ops(binding.sheetId));
  }
  // A run lost after its last write leaves only its local lock, which would stop
  // every other skill. It is cleared here by the same rules as any other.
  return localLock(c, binding.sheetId, binding.deviceId, { rows }) ?? done(c, binding, store);
}

function done(c, binding, { profile, profileRows }) {
  rmSync(c.project.at('setup-v2.json'), { force: true });
  const own = profileRows.find((row) => row.key === 'onePerEmployer')?.source === 'person' || !profile.onePerEmployer;
  const granted = PERMISSION_KINDS.filter((k) => profile[`permission/${k}`]?.enabled)
    .map((k) => `${PERMISSIONS[k][0]}${offered(c).includes(k) ? '' : ' (no effect in Claude Code)'}`);
  const temporary = temporaryResume(binding.resumeFile) && !inResumeFolder(c, binding.resumeFile);
  const items = [
    'Setup is complete',
    `[Your private Tapjob Sheet](https://docs.google.com/spreadsheets/d/${encodeURIComponent(binding.sheetId)})`,
    `Gmail · ${external(profile.mailbox)}`,
    `Résumé · ${external(basename(binding.resumeFile), 255)}`,
    `Résumé folder · ${external(dirname(binding.resumeFile), 300)}`,
    ...(temporary ? ['Your résumé is still in a temporary folder. It may disappear when the app clears it.'] : []),
    `Time zone · ${external(profile.timeZone, 60)}`,
    `One application per employer · ${profile.onePerEmployer ? 'yes' : 'no'}${own ? '' : ` (standard, say “${MORE_PER_EMPLOYER}” to change)`}`,
    ...Object.keys(SITES).map((site) => `${SITES[site]} alerts · ${profile.alerts[site]}`),
    `Permissions on · ${granted.join(', ') || 'none'}`,
  ];
  const actions = [];
  if (temporary) actions.push('Say “keep my résumé in Tapjob” and give its original file name.');
  if (c.project.has('tapjob-find')) actions.push('Say “find jobs” to look for openings.');
  if (c.project.has('tapjob-status')) actions.push('Say “what’s my status?” to see what is recorded.');
  actions.push('Say “change a setup answer” and tell me which answer or permission to change.');
  return { step: 'done', screen: screen(c, 'Done', items, actions.slice(0, 4)) };
}

// Whether the Sheet may still show this run's lock, by the Profile read for this
// step. Unknown counts as yes.
function sheetMayShowRun({ input, runId }) {
  if (Array.isArray(input.tabNames) && !input.tabNames.includes('Profile')) return false;
  try {
    const values = assemblePages('Profile', input.tabs.Profile.pages);
    const lock = hasData(values) && parseTable('Profile', values).records.find((r) => r.key === 'lock')?.value;
    return Boolean(lock) && JSON.parse(lock).run === runId;
  } catch {
    return true;
  }
}

// A run that pauses or stops writes nothing more, so it keeps no local lock,
// except beside a lock in the Sheet. The two go together, or the one in the Sheet
// would look like that of a run which lost this machine. Returns the result, which
// says so if a lock was kept.
//
// A run may stop before its account is settled, or because the record of it is
// damaged, so the lock from before a Sheet exists is looked for under every
// address this step knows.
function letGo(c, result) {
  const unsure = () => {
    const note = 'This run’s lock could not be checked or released here · go on from the original data folder';
    return result.screen ? { ...result, screen: c.showWith([note]) } : { ...result, reason: `${result.reason} ${note}.` };
  };
  if (!c.locks.root) return c.hadRunId ? unsure() : result;
  try {
    const { accounts } = c.input ?? {};
    const known = [c.mailbox, c.pendingFile?.mailbox, c.binding?.mailbox, accounts?.gmail, accounts?.drive].flat().filter(isAddress);
    const keys = new Set(known.map((address) => `setup:${address}`));
    if (c.binding && !sheetMayShowRun(c)) keys.add(c.binding.sheetId);
    for (const key of keys) {
      const holder = localLockState(key, c.locks)?.holder;
      if (holder?.runId === c.runId) unlockLocal(c, key, holder.deviceId);
    }
    if (!holdsLocalLock(c.runId, c.locks)) return result;
  } catch {
    return c.hadRunId ? unsure() : result;
  }
  const held = `This run still holds its lock · go on in this thread, or in a new one after ${STALE_AFTER_MINUTES} minutes`;
  return result.screen ? { ...result, screen: c.showWith([held]) } : { ...result, reason: `${result.reason} ${held}.` };
}

// Reads of tabs, and searches of Drive, that failed one after the other in this run.
// Counted here, so that no run repeats them forever.
const READ_TRIES = 3;
const SEARCH_TRIES = 6;
const failures = (c) => {
  const saved = tryJson(c.project.at('setup-reads.json'));
  return saved?.runId === c.runId ? saved : { runId: c.runId };
};
function failed(c, what) {
  const saved = failures(c);
  const times = 1 + (Number.isInteger(saved[what]) && saved[what] > 0 ? saved[what] : 0);
  if (times < (what === 'tries' ? READ_TRIES : SEARCH_TRIES)) writeJson(c.project.at('setup-reads.json'), { ...saved, [what]: times });
  else rmSync(c.project.at('setup-reads.json'), { force: true });
  return times;
}
function succeeded(c, what) {
  const { [what]: times, ...rest } = failures(c);
  if (rest.tries) writeJson(c.project.at('setup-reads.json'), rest);
  else if (times) rmSync(c.project.at('setup-reads.json'), { force: true });
}

// onRead: told which Sheet and tabs a read in Claude Code was of, and what Drive said of it.
export function planSetup(given, { lockRoot, session, now = new Date().toISOString(), onRead = () => {} } = {}) {
  const earlyCopy = copyFolderFault({ project: given?.project, root: given?.root, binding: given?.binding });
  if (earlyCopy) {
    const cleanNow = now.replace(/\.\d+Z$/, 'Z');
    const cEarly = { now: cleanNow, timeZone: savedZone(given?.tabs) ?? given?.timeZone };
    return {
      step: 'blocked',
      runId: isUuid(given?.runId) ? given.runId : randomUUID(),
      screen: screen(cEarly, 'Stopped', ['! Setup stopped here', earlyCopy.replace(/\.$/, '')], ['Use the Sheet update command in this folder, or open your main Tapjob project folder.']),
    };
  }
  const resolved = resolveLockRoot(given?.project, { explicit: lockRoot });
  retirePendingSave(resolved.project, session);
  const locksRoot = resolved.ok ? resolved.lockRoot : undefined;
  const hadRunId = isUuid(given?.runId);
  const c = { input: isObject(given) ? { ...given, tabs: undefined, tabNames: undefined } : {}, session, now: now.replace(/\.\d+Z$/, 'Z'), runId: hadRunId ? given.runId : randomUUID(), hadRunId };
  c.locks = { root: locksRoot, now: c.now };
  c.timeZone = savedZone(given?.tabs) ?? given?.timeZone;
  try {
    if (!isObject(given)) throw Object.assign(new Stop('Setup was given no readable input'), { misused: true });
    if (isLockBlock(resolved)) throw new LockError(resolved.code, resolved.reason);
    c.project = checkProject(given);
    if (!resolved.ok) throw new LockError(resolved.code, resolved.reason);
    const { input, refusal, taken, drive } = takeRead(given, { session, now, lockRoot: locksRoot }, { project: resolved.project ?? given.project, partial: true });
    onRead(taken, drive);
    c.input = input ?? c.input;
    c.timeZone = savedZone(c.input?.tabs) ?? given?.timeZone;
    if (refusal && !refusal.missing) stop(refusal.reason.replace(/\.$/, ''));
    if (refusal) throw new TapjobError('INCOMPLETE_READ', refusal.reason, { missing: refusal.missing });
    const binding = readJson(c.project.at('binding.json'), 'The binding', isBinding);
    if (!binding) {
      c.pendingFile = readJson(c.project.at('setup.json'), 'The unfinished setup record', isPending,
        (path) => `Ask whoever set up Tapjob to repair ${path}, or to delete it after looking in Drive for a Sheet that setup asked for.`);
    }
    c.binding = binding;
    checkTools(c, c.input);
    let result = c.input.startOver === true ? startOver(c) : (session ? namedAccount : chooseAccount)(c, (binding ?? c.pendingFile)?.mailbox);
    if (typeof result === 'string') {
      c.mailbox = result;
      if (!binding) saveAccount(c);
      result = binding ? checkBound(c, binding) : createOrAdopt(c);
    }
    const goesOn = ['do', 'need'].includes(result.step);
    // Only a read that was used ends the count. Tabs that nobody looked at yet do not.
    if (c.readWhole) rmSync(c.project.at('setup-reads.json'), { force: true });
    return goesOn ? { ...result, account: c.mailbox, runId: c.runId } : letGo(c, { ...result, runId: c.runId });
  } catch (error) {
    let reason;
    let actions;
    const unread = { CHANGED_READ: 'again', INCOMPLETE_READ: 'proof' }[error.code];
    // Nothing is wrong with the Sheet, and the run goes on with its locks: the
    // agent reads again, as the reason says, before the person hears of it.
    const told = session && error.missing ? forClaude({ reason: error.message, missing: error.missing }, c.input).reason : error.message;
    if (unread && failed(c, 'tries') < READ_TRIES) return { ...need(unread, { reason: told }), account: c.mailbox, runId: c.runId };
    if (error.misused) return letGo(c, { step: 'blocked', runId: c.runId, reason: `${error.message}.`, actions: ['Say “set up Tapjob” and give the corrected answer.'] });
    if (error instanceof Stop) [reason, actions] = [error.message, error.fix];
    else if (lockErrorReason(error)) {
      [reason, actions] = [lockErrorReason(error).replace(/\.$/, ''), error.code === 'PROJECT_LINKED'
        ? ['Ask whoever set up Tapjob to put a real .tapjob folder in the data folder, then say “set up Tapjob”.']
        : error.code === 'LOCK_LINKED'
          ? ['Ask whoever set up Tapjob to put a real folder beside the data folder, then say “set up Tapjob”.']
          : ['Check that this account can write to the folder that holds the data folder, then say “set up Tapjob”.']];
    } else if (error instanceof LockError) {
      [reason, actions] = [error.message.replace(/\.$/, ''), ['Open your own Tapjob project folder, then say “set up Tapjob”.']];
    } else if (error instanceof TapjobError) {
      reason = external(told.replace(/\.$/, ''));
      actions = {
        again: ['Stop editing the Sheet for a moment.', `${AGAIN} after that.`],
        proof: [`${AGAIN} to read the Sheet from the start.`, 'If it repeats, ask whoever set up Tapjob to check how the Drive app reads the Sheet.'],
      }[unread] ?? ['Ask whoever set up Tapjob to look at the Sheet while nothing is running.', `${AGAIN} once it is fixed.`];
    } else throw error;
    return letGo(c, { step: 'blocked', runId: c.runId, screen: screen(c, 'Stopped', ['! Setup stopped here', reason], actions) });
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const session = claudeSession();
  const earlyCopy = copyFolderFault(input);
  let taken;
  let drive;
  const result = planSetup(input, { session, onRead: (...read) => { [taken, drive] = read; } });
  let shown = result;
  if (!earlyCopy) {
    const resolved = resolveLockRoot(input?.project);
    const lockRoot = resolved.ok ? resolved.lockRoot : undefined;
    const project = resolved.project ?? input?.project;
    if (drive?.length && result.resend?.includes('file')) giveBack(project, drive, { lockRoot });
    const { ops, ...answer } = result;
    shown = taken && ops && !ops.some(({ op }) => op === 'createSheet') ? keepSave(answer, { ops }, { session, project, taken, step: 'setup', lockRoot }) : result;
  }
  process.stdout.write(`${JSON.stringify(shown)}\n`);
  process.exitCode = result.step === 'blocked' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

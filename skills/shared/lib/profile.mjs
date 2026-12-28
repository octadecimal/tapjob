// Typed Profile values, one per unique key.
import { SCHEMA_VERSIONS, TapjobError, PERMISSION_KINDS } from './schema.mjs';
import { isUuid, isTime, isDate, isObject, parseJson, malformed } from './values.mjs';

const text = (s) => (s.trim() ? s : undefined);
const uuid = (s) => (isUuid(s) ? s : undefined);
const int = (min) => (s) => (/^\d+$/.test(s) && Number(s) >= min ? Number(s) : undefined);
const bool = (s) => ({ true: true, TRUE: true, false: false, FALSE: false })[s];
const object = (check = () => true) => (s, where) => {
  const value = parseJson(s, where);
  return isObject(value) && check(value) ? value : undefined;
};
const timeZone = (s) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s });
    return s;
  } catch {
    return undefined;
  }
};
const reach = (v) => v === 'any' || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

const permission = object((v) => typeof v.enabled === 'boolean' && isObject(v.scope)
  && reach(v.scope.jurisdictions) && reach(v.scope.recipients) && (isDate(v.date) || isTime(v.date))
  && (v.expiresAt === undefined || isTime(v.expiresAt)));

export function parseSchemaVersion(raw) {
  if (raw === '2-to-1') return '2-to-1';
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1 ? raw : undefined;
  if (typeof raw === 'string') return int(1)(raw);
  return undefined;
}

const scalars = {
  schemaVersion: parseSchemaVersion, profileId: uuid, mailbox: text, resumeName: text,
  resumeDigest: (s) => (/^[0-9a-f]{64}$/.test(s) ? s : undefined),
  timeZone, onePerEmployer: bool, writerDevice: uuid, writerEpoch: int(1), setupComplete: bool,
  facts: object(), search: object(), links: object(), alerts: object(), historyCoverage: object(),
  lock: object((v) => isUuid(v.device) && isUuid(v.run) && Number.isInteger(v.epoch) && isTime(v.start) && isTime(v.heartbeat) && [undefined, true].includes(v.ending)),
};

const families = [
  [new RegExp(`^permission/(${PERMISSION_KINDS.join('|')})$`), permission],
  // coverage/<runId>/<source>/<pass>, in plain characters only.
  [/^coverage\/[0-9a-f-]{36}\/[A-Za-z0-9 ._-]{1,80}\/[A-Za-z0-9._-]{1,40}$/i, object()],
  [/^batch\/[0-9a-f-]{36}$/i, object((v) => isUuid(v.listId) && ['away', 'here'].includes(v.mode)
    && isTime(v.approvedAt) && Number.isInteger(v.count) && typeof v.ready === 'boolean'
    && (v.cancelledAt === undefined || isTime(v.cancelledAt)))],
  [/^offer\/[0-9a-f-]{36}$/i, object((v) => isTime(v.at) && Array.isArray(v.jobs) && v.jobs.every(Array.isArray))],
  [/^run\/[0-9a-f-]{36}$/i, object((v) => v.blockedSites === undefined || Array.isArray(v.blockedSites))],
];

export const profileType = (key) => (Object.hasOwn(scalars, key) ? scalars[key] : families.find(([p]) => p.test(key))?.[1]);

const REQUIRED_WHEN_COMPLETE = ['schemaVersion', 'profileId', 'mailbox', 'resumeName', 'resumeDigest', 'timeZone', 'onePerEmployer', 'writerDevice', 'writerEpoch'];

// A blank value means the key is not set, as for a released lock.
export function parseProfile(rows, { versions = SCHEMA_VERSIONS } = {}) {
  const profile = {};
  for (const { key, value } of rows) {
    const parse = profileType(key);
    if (!parse) malformed('the Profile tab: unknown key');
    if (value === '') continue;
    const where = `Profile, ${key}`;
    const parsed = parse(value, where);
    if (parsed === undefined) malformed(where);
    profile[key] = parsed;
  }
  if (profile.schemaVersion !== undefined && !versions.includes(profile.schemaVersion)) {
    throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${profile.schemaVersion}; this install reads ${versions.join(', ')}.`);
  }
  profile.setupComplete ??= false;
  if (profile.setupComplete) {
    for (const key of REQUIRED_WHEN_COMPLETE) if (profile[key] === undefined) malformed(`Profile: ${key} is missing`);
  }
  return profile;
}

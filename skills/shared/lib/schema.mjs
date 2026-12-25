// The seven tabs, their exact headers and the type of every cell.
// A type ending in "?" may be blank. An array type lists the allowed values.
export const SCHEMA_VERSION = 1;

export class TapjobError extends Error {
  constructor(code, message, more = {}) {
    super(message);
    this.code = code;
    Object.assign(this, more);
  }
}

// The refusal that names the inputs a step was not given, or not whole. Only the
// caller can add them, so it is never shown to the person: no screen goes with it.
export const missingInput = (missing, hint = '') => ({
  ok: false, reason: `Missing input: ${missing.map((name) => `\`${name}\``).join(', ')}. Add it and run this step again.${hint && ` ${hint}`}`, missing,
});

export const STATES = ['queued', 'prepared', 'parked', 'skipped', 'submitting', 'uncertain', 'emailed', 'delivered', 'submitted', 'confirmed', 'aborted', 'rejected', 'failed'];
export const BLOCKERS = ['question', 'signIn', 'registration', 'captcha', 'terms', 'history', 'consent', 'siteBlock', 'mailLimit', 'capability', 'historyRule', 'historyCoverage'];
// Why a job was stopped for its history. No other step writes over the reason.
// `history`: the employer's site or the person says they applied. Older rows do not
// say which it was, and count as this. The other two only scripts set and lift:
// `historyRule` is our own rule, and `historyCoverage` history nobody confirmed.
export const OWN_STOPS = ['historyRule', 'historyCoverage'];
export const HISTORY_STOPS = ['history', ...OWN_STOPS];
export const PARKED_BY_AGENT = BLOCKERS.filter((b) => !OWN_STOPS.includes(b));
export const PERMISSION_KINDS = ['standardConsent', 'emailVerification', 'emailApplication', 'coverLetter'];

const tab = (id, columns) => ({ id, columns });

export const TABS = {
  Profile: tab('key', { key: 'name', value: 'text', scope: 'text', source: 'text', updatedAt: 'time?' }),
  Answers: tab('answerId', {
    answerId: 'uuid', question: 'name', choices: 'list', scope: 'object', value: 'text', source: 'text',
    ownWording: 'bool', answeredAt: 'time?',
  }),
  Jobs: tab('jobId', {
    jobId: 'uuid', employer: 'name', employerKey: 'name', title: 'text', location: 'text', postingId: 'text',
    url: 'url?', aliases: 'list', source: 'text', checkedAt: 'time?',
    verification: ['', 'verified', 'unverified', 'closed'], payMin: 'number?', payMax: 'number?', currency: 'text',
    period: 'text', basis: 'text', fit: ['', 'strong', 'fair', 'stretch'], reason: 'text', history: 'objects',
    listId: 'uuid?', number: 'int?', selected: 'bool', dismissed: 'bool',
  }),
  Applications: tab('applicationId', {
    applicationId: 'uuid', jobId: 'uuid', batchId: 'uuid', runId: 'uuid?', attemptId: 'uuid?',
    channel: ['', 'web', 'email'], destination: 'text', state: STATES, blockers: 'blockers', answerIds: 'uuids',
    nextAction: 'text', referencesUsed: 'list', proofDevice: 'uuid?', proofPath: 'proofPath', letterPath: 'proofPath',
    attemptedAt: 'time?', mailDay: 'date?', evidence: 'objects',
    replyState: ['', 'received', 'rejected', 'withdrawn', 'closed', 'other'], updatedAt: 'time',
  }),
  Replies: tab('replyId', {
    replyId: 'uuid', applicationId: 'uuid?', messageId: 'name',
    kind: ['receipt', 'delivery', 'bounce', 'rejection', 'interview', 'other'], receivedAt: 'time',
    match: ['matched', 'ambiguous', 'unmatched'], evidence: 'objects',
  }),
  Outreach: tab('outreachId', {
    outreachId: 'uuid', applicationId: 'uuid?', contact: 'text', channel: 'text', state: 'text',
    occurredAt: 'time?', evidence: 'objects',
  }),
  Certifications: tab('certificationId', {
    certificationId: 'uuid', jurisdiction: 'text', weekEnding: 'date?', applicationIds: 'uuids',
    outreachIds: 'uuids', state: 'text', evidence: 'objects',
  }),
};

export const TAB_NAMES = Object.keys(TABS);
// What applying and tracking read. Nothing uses the other two yet.
export const WORK_TABS = TAB_NAMES.filter((tab) => !['Outreach', 'Certifications'].includes(tab));

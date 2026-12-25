// Saved answers and standing permissions.
import { digestOf } from './digest.mjs';

export const LEAVE_BLANK = '(leave blank)';
export const DECLINE = '(decline to answer)';

export const normal = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const choiceSet = (list) => [...new Set(list.map(normal))].sort().join('\u0000');

// Whether an answer's country, recipient and reuse limits cover this use.
export function scopeApplies(scope, { jurisdiction, employerKey, applicationId }) {
  const reaches = scope.recipient === 'any' || (Array.isArray(scope.recipient) && scope.recipient.includes(employerKey));
  const reusable = scope.reuse === 'reusable'
    || (scope.reuse === 'application' && Boolean(scope.applicationId) && scope.applicationId === applicationId);
  const country = scope.jurisdiction === 'any' || (Boolean(scope.jurisdiction) && scope.jurisdiction === jurisdiction);
  return country && reaches && reusable;
}

const fits = ({ scope, choices }, need) => scope.field === need.field && scopeApplies(scope, need)
  && choiceSet(choices) === choiceSet(need.choices ?? []);

// Whether a row holds an answer that counts: not blank, and one of its choices.
export const usable = (a) => a.value !== '' && (!a.choices.length || [LEAVE_BLANK, DECLINE, ...a.choices].map(normal).includes(normal(a.value)));

// need: { field, choices, jurisdiction, employerKey, applicationId }
export function matchAnswer(answers, need) {
  const matches = answers.filter((a) => fits(a, need));
  const given = matches.filter(usable);
  if (given.length) {
    return new Set(given.map((a) => normal(a.value))).size === 1
      ? { status: 'answered', answer: given[0] }
      : { status: 'ambiguous', answers: given };
  }
  const waiting = matches.find((a) => a.value === '');
  return waiting ? { status: 'waiting', answer: waiting } : { status: 'none' };
}

// profile is the parsed Profile. Ask with the jurisdiction and recipient of the
// action; a limited permission denies when either is unknown.
export function checkPermission(profile, kind, { now, jurisdiction, recipient }) {
  const grant = profile[`permission/${kind}`];
  const deny = (reason) => ({ allowed: false, reason });
  if (!grant) return deny('not given');
  if (!grant.enabled) return deny('turned off');
  if (grant.expiresAt && !(Date.parse(now) < Date.parse(grant.expiresAt))) return deny('expired');
  const covers = (limit, value) => limit === 'any' || limit.includes(value);
  if (!covers(grant.scope.jurisdictions, jurisdiction)) return deny('not given for this country');
  if (!covers(grant.scope.recipients, recipient)) return deny('not given for this recipient');
  return { allowed: true, version: digestOf(grant) };
}

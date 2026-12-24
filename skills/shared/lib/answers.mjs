// Saved answers and standing permissions.
import { digestOf } from './digest.mjs';

export const LEAVE_BLANK = '(leave blank)';
export const DECLINE = '(decline to answer)';

const normal = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const choiceSet = (list) => [...new Set(list.map(normal))].sort().join('\u0000');

function fits({ scope, choices }, need) {
  const reaches = scope.recipient === 'any' || (Array.isArray(scope.recipient) && scope.recipient.includes(need.employerKey));
  const reusable = scope.reuse === 'reusable' || (scope.reuse === 'application' && scope.applicationId === need.applicationId);
  return scope.field === need.field
    && (scope.jurisdiction === 'any' || scope.jurisdiction === need.jurisdiction)
    && reaches && reusable && choiceSet(choices) === choiceSet(need.choices ?? []);
}

// need: { field, choices, jurisdiction, employerKey, applicationId }
export function matchAnswer(answers, need) {
  const matches = answers.filter((a) => fits(a, need));
  const usable = matches.filter((a) => a.value !== ''
    && (!a.choices.length || [LEAVE_BLANK, DECLINE].includes(a.value) || a.choices.map(normal).includes(normal(a.value))));
  if (usable.length) {
    return new Set(usable.map((a) => normal(a.value))).size === 1
      ? { status: 'answered', answer: usable[0] }
      : { status: 'ambiguous' };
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
  if (grant.expiresAt && Date.parse(grant.expiresAt) <= Date.parse(now)) return deny('expired');
  const covers = (limit, value) => limit === 'any' || limit.includes(value);
  if (!covers(grant.scope.jurisdictions, jurisdiction)) return deny('not given for this country');
  if (!covers(grant.scope.recipients, recipient)) return deny('not given for this recipient');
  return { allowed: true, version: digestOf(grant) };
}

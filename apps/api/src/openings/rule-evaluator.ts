import {
  openingRuleCheckSchema,
  type ControlledCatalogPosting,
  type FreshnessStatus,
  type MatchingProfileSnapshot,
  type OpeningRuleCheck,
  type OpeningWorkplaceType,
} from '@tapjob/shared';

export type OpeningEligibility = 'ready' | 'check_first' | 'mismatch';
export type RoleMatchSource = 'desired' | 'inferred' | 'none';

export interface OpeningEvaluationResult {
  readonly freshness: FreshnessStatus;
  readonly isFresh: boolean;
  readonly isVerifiedOpening: boolean;
  readonly eligibility: OpeningEligibility;
  readonly fitSummary: string;
  readonly fitReasons: readonly string[];
  readonly ruleChecks: readonly OpeningRuleCheck[];
  readonly mismatchReasons: readonly string[];
  readonly checkFirstReasons: readonly string[];
}

const WORKPLACE_LABELS: Record<OpeningWorkplaceType, string> = {
  in_person: 'In person',
  hybrid: 'Part at home',
  remote: 'Work from home',
};

const MAX_RULE_LABEL_LENGTH = 120;

export function clampRuleLabel(ruleText: string): string {
  const trimmed = ruleText.trim();
  if (trimmed.length <= MAX_RULE_LABEL_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, MAX_RULE_LABEL_LENGTH - 3).trimEnd()}...`;
}

function formatDollars(amount: number): string {
  return Number.isInteger(amount) ? `$${String(amount)}` : `$${amount.toFixed(2)}`;
}

/**
 * Matches ONLY whole-string simple minimum hourly pay rules.
 * Compound rules, unrelated dollar amounts, annual salaries, and daily/weekly rates
 * deliberately return null so they remain unrecognized (check_first).
 */
export function parseMinimumHourlyPay(ruleText: string): number | null {
  const normalized = ruleText.trim().replace(/\s+/g, ' ').toLowerCase();

  const patterns: readonly RegExp[] = [
    /^(?:at least|min(?:imum)?(?: pay(?: of)?)?|>=|pay(?: of)?(?: at least| >=)?)\s*\$\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:an|per) hour|\/\s*h(?:ou)?r|hr)(?: minimum)?\.?$/,
    /^\$\s*(\d+(?:\.\d{1,2})?)\s*(?:(?:an|per) hour|\/\s*h(?:ou)?r|hr)\s*(?:minimum|min|or more|\+)\.?$/,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(normalized);
    if (match?.[1] !== undefined) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1000) {
        return parsed;
      }
    }
  }

  return null;
}

/**
 * Matches ONLY explicit whole-string no-overnight / no-night-shift / no-graveyard rules.
 * Rules like "Day shifts only" also exclude evening/swing shifts and stay unrecognized (check_first).
 */
export function isNoOvernightRule(ruleText: string): boolean {
  const normalized = ruleText.trim().replace(/\s+/g, ' ').toLowerCase();
  return /^no (?:overnight|night|graveyard)(?: shifts?)?\.?$/.test(normalized);
}

export function isNoSundaysRule(ruleText: string): boolean {
  const normalized = ruleText.trim().replace(/\s+/g, ' ').toLowerCase();
  return (
    /^no sundays?(?: shifts?)?\.?$/.test(normalized) ||
    /^(?:sundays? off|off (?:on )?sundays?)\.?$/.test(normalized)
  );
}

function buildValidatedRuleCheck(candidate: OpeningRuleCheck): OpeningRuleCheck {
  return openingRuleCheckSchema.parse(candidate);
}

function evaluateMustHaveRule(
  ruleText: string,
  posting: ControlledCatalogPosting,
  checkedAtIso: string,
): OpeningRuleCheck {
  const minPay = parseMinimumHourlyPay(ruleText);
  if (minPay !== null) {
    const { hourlyPayMin, hourlyPayMax } = posting.facts;
    if (hourlyPayMin === null && hourlyPayMax === null) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'missing_evidence',
        detail: `The posting doesn't list pay. You asked for at least ${formatDollars(minPay)} an hour.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }

    const effectiveMax = hourlyPayMax ?? hourlyPayMin ?? 0;
    const effectiveMin = hourlyPayMin ?? hourlyPayMax ?? 0;

    if (effectiveMax < minPay) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'mismatch',
        detail: `${posting.paySummary} is below your ${formatDollars(minPay)} an hour must-have.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }

    if (effectiveMin < minPay) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'missing_evidence',
        detail: `${posting.paySummary} starts below ${formatDollars(minPay)} an hour. Confirm pay before applying.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }

    return buildValidatedRuleCheck({
      ruleText,
      ruleKind: 'min_hourly_pay',
      label: 'Pay',
      verdict: 'confirmed',
      detail: `${posting.paySummary}. You asked for at least ${formatDollars(minPay)}.`,
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    });
  }

  if (isNoOvernightRule(ruleText)) {
    const overnight = posting.facts.overnightShifts;
    if (overnight === null) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'no_overnight_shifts',
        label: 'No overnight shifts',
        verdict: 'missing_evidence',
        detail: "The posting doesn't confirm shift hours. Check before applying.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
    if (overnight) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'no_overnight_shifts',
        label: 'No overnight shifts',
        verdict: 'mismatch',
        detail: `The posting includes overnight shifts (${posting.facts.schedule}).`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
    return buildValidatedRuleCheck({
      ruleText,
      ruleKind: 'no_overnight_shifts',
      label: 'No overnight shifts',
      verdict: 'confirmed',
      detail: `No overnight shifts (${posting.facts.schedule}).`,
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    });
  }

  if (isNoSundaysRule(ruleText)) {
    const sundays = posting.facts.sundayShifts;
    if (sundays === null) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'no_sundays',
        label: 'No Sundays',
        verdict: 'missing_evidence',
        detail: "The posting doesn't say which days. Ask before you apply, or check the posting.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
    if (sundays) {
      return buildValidatedRuleCheck({
        ruleText,
        ruleKind: 'no_sundays',
        label: 'No Sundays',
        verdict: 'mismatch',
        detail: 'The posting requires Sunday shifts.',
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
    return buildValidatedRuleCheck({
      ruleText,
      ruleKind: 'no_sundays',
      label: 'No Sundays',
      verdict: 'confirmed',
      detail: 'No Sunday shifts required.',
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    });
  }

  return buildValidatedRuleCheck({
    ruleText,
    ruleKind: 'unrecognized',
    label: clampRuleLabel(ruleText),
    verdict: 'unrecognized_rule',
    detail:
      "Tapjob can't verify this free-text must-have automatically from structured posting facts. Check the posting yourself before applying.",
    evidenceSource: posting.source,
    checkedAt: checkedAtIso,
  });
}

function evaluateProfileConstraints(
  posting: ControlledCatalogPosting,
  profile: MatchingProfileSnapshot,
  checkedAtIso: string,
): OpeningRuleCheck[] {
  const checks: OpeningRuleCheck[] = [];

  if (profile.workplaceTypes.length > 0) {
    const allowedLabels = profile.workplaceTypes.map((t) => WORKPLACE_LABELS[t]).join(', ');
    if (posting.facts.workplaceType === null) {
      checks.push(
        buildValidatedRuleCheck({
          ruleText: `Workplace: ${allowedLabels}`,
          ruleKind: 'workplace_type',
          label: 'Workplace',
          verdict: 'missing_evidence',
          detail: "The posting doesn't confirm whether work is in person, hybrid, or remote.",
          evidenceSource: posting.source,
          checkedAt: checkedAtIso,
        }),
      );
    } else if (!profile.workplaceTypes.includes(posting.facts.workplaceType)) {
      checks.push(
        buildValidatedRuleCheck({
          ruleText: `Workplace: ${allowedLabels}`,
          ruleKind: 'workplace_type',
          label: 'Workplace',
          verdict: 'mismatch',
          detail: `The posting is ${WORKPLACE_LABELS[posting.facts.workplaceType].toLowerCase()}, outside your workplace preference (${allowedLabels}).`,
          evidenceSource: posting.source,
          checkedAt: checkedAtIso,
        }),
      );
    }
  }

  if (profile.relocation === 'no') {
    if (posting.facts.relocationRequired === true) {
      checks.push(
        buildValidatedRuleCheck({
          ruleText: 'No relocation',
          ruleKind: 'location_relocation',
          label: 'Location',
          verdict: 'mismatch',
          detail: `Requires relocation to ${posting.location}. You chose not to relocate.`,
          evidenceSource: posting.source,
          checkedAt: checkedAtIso,
        }),
      );
    } else if (posting.facts.relocationRequired === null) {
      checks.push(
        buildValidatedRuleCheck({
          ruleText: 'No relocation',
          ruleKind: 'location_relocation',
          label: 'Location',
          verdict: 'missing_evidence',
          detail: "The posting doesn't confirm whether relocation is required.",
          evidenceSource: posting.source,
          checkedAt: checkedAtIso,
        }),
      );
    }
  }

  return checks;
}

function isConciseRolePhrase(text: string): boolean {
  const normalized = text.trim().replace(/\s+/g, ' ');
  return (
    normalized.length > 0 &&
    normalized.length <= 80 &&
    !/[.!?]/.test(normalized) &&
    normalized.split(/\s+/).length <= 6
  );
}

export function buildFitReasons(
  posting: ControlledCatalogPosting,
  profile: MatchingProfileSnapshot,
  effectiveRoles: readonly string[],
  roleSource: RoleMatchSource = profile.desiredRoles.length > 0 ? 'desired' : 'none',
): { readonly fitSummary: string; readonly fitReasons: readonly string[] } {
  const reasons: string[] = [];
  const lowerTitle = posting.title.toLowerCase();
  const lowerTags = posting.roleTags.map((t) => t.toLowerCase());

  if (roleSource !== 'none' && effectiveRoles.length > 0) {
    const matchedRoles = effectiveRoles.filter((role) => {
      if (!isConciseRolePhrase(role)) {
        return false;
      }
      const token = role.trim().toLowerCase();
      return (
        lowerTitle.includes(token) ||
        lowerTags.some((tag) => tag.includes(token) || token.includes(tag))
      );
    });

    if (matchedRoles.length > 0) {
      const primaryMatch = (matchedRoles[0] ?? posting.title).slice(0, 80);
      if (roleSource === 'desired') {
        reasons.push(`Matches "${primaryMatch}" from your preferred roles.`);
      } else {
        reasons.push(`Matches "${primaryMatch}" inferred by ChatGPT from your experience.`);
      }
    }
  }

  if (reasons.length === 0 && profile.workExperience.trim().length > 0) {
    reasons.push('Close to the work history in your profile.');
  }

  const profileCity = profile.location.split(',')[0]?.trim().toLowerCase() ?? '';
  if (profileCity.length > 0 && posting.location.toLowerCase().includes(profileCity)) {
    reasons.push(`Located near ${profile.location} (${posting.location}).`);
  }

  if (
    posting.facts.workplaceType !== null &&
    profile.workplaceTypes.includes(posting.facts.workplaceType)
  ) {
    reasons.push(`${WORKPLACE_LABELS[posting.facts.workplaceType]} work matches your preference.`);
  }

  const fitSummary =
    reasons[0] ?? `Fits your ${profile.location} search profile from the controlled catalog.`;
  return {
    fitSummary,
    fitReasons: reasons.length > 0 ? reasons : [fitSummary],
  };
}

export function matchesEffectiveRoles(
  posting: ControlledCatalogPosting,
  effectiveRoles: readonly string[],
): boolean {
  if (effectiveRoles.length === 0) {
    return false;
  }
  const haystack = [posting.title, ...posting.roleTags].map((s) => s.toLowerCase());
  return effectiveRoles.some((role) => {
    if (!isConciseRolePhrase(role)) {
      return false;
    }
    const normalized = role.trim().toLowerCase();
    const words = normalized.split(/\s+/).filter((w) => w.length >= 3);
    return haystack.some(
      (entry) =>
        entry.includes(normalized) ||
        normalized.includes(entry) ||
        (words.length > 0 && words.every((w) => entry.includes(w))),
    );
  });
}

export function buildRoleInferencePrompt(profile: MatchingProfileSnapshot): string {
  const rawNote = profile.desiredRolesText?.trim() ?? '';
  if (rawNote.length > 0 && profile.desiredRoles.length === 0) {
    const contextParts: string[] = [`your preferred-jobs note (${rawNote})`];
    if (profile.resumeFilename !== null) {
      contextParts.push(`your saved résumé (${profile.resumeFilename})`);
    }
    if (profile.workExperience.trim().length > 0) {
      contextParts.push(`your work experience (${profile.workExperience.trim()})`);
    }
    return `Your preferred-jobs note is free-form text rather than specific job titles. Ask ChatGPT to infer specific job roles near ${profile.location} from ${contextParts.join(' and ')}, then search the controlled catalog with those roles.`;
  }

  const mode =
    profile.roleInferenceMode ??
    (profile.resumeFilename !== null && profile.workExperience.trim().length > 0
      ? 'infer_from_resume_and_experience'
      : profile.resumeFilename !== null
        ? 'infer_from_resume'
        : profile.workExperience.trim().length > 0
          ? 'infer_from_experience'
          : 'insufficient_profile_context');

  switch (mode) {
    case 'infer_from_resume_and_experience':
      return `Your preferred jobs are blank. Ask ChatGPT to infer suitable job roles near ${profile.location} from your saved résumé (${profile.resumeFilename ?? 'résumé'}) and work experience (${profile.workExperience.trim()}), then search the controlled catalog with those roles.`;
    case 'infer_from_resume':
      return `Your preferred jobs are blank. Ask ChatGPT to infer suitable job roles near ${profile.location} from your saved résumé (${profile.resumeFilename ?? 'résumé'}), then search the controlled catalog with those roles.`;
    case 'infer_from_experience':
      return `Your preferred jobs are blank. Ask ChatGPT to infer suitable job roles near ${profile.location} from your experience (${profile.workExperience.trim()}), then search the controlled catalog with those roles.`;
    case 'insufficient_profile_context':
      return `Your preferred jobs, résumé, and work history are blank. Add jobs you would like, a résumé, or work history in Profile so ChatGPT can infer suitable roles near ${profile.location}.`;
    case 'explicit_roles':
      return `Search the controlled catalog near ${profile.location} using your saved preferred roles.`;
  }
}

export function evaluateOpeningAgainstProfile(
  posting: ControlledCatalogPosting,
  profile: MatchingProfileSnapshot,
  effectiveRoles: readonly string[],
  now: Date,
  maxFreshnessWindowMs: number,
  roleSource: RoleMatchSource = profile.desiredRoles.length > 0 ? 'desired' : 'none',
): OpeningEvaluationResult {
  const checkedAtIso = now.toISOString();
  const verifiedMs = Date.parse(posting.lastVerifiedAt);
  const ageMs = Number.isNaN(verifiedMs) ? Number.POSITIVE_INFINITY : now.getTime() - verifiedMs;
  const isFresh = ageMs <= maxFreshnessWindowMs && ageMs >= -60_000;
  const freshness: FreshnessStatus = isFresh ? 'fresh' : 'stale';

  const mustHaveChecks = profile.mustHaves.map((rule) =>
    evaluateMustHaveRule(rule, posting, checkedAtIso),
  );
  const profileConstraintChecks = evaluateProfileConstraints(posting, profile, checkedAtIso);
  const ruleChecks = [...mustHaveChecks, ...profileConstraintChecks];

  const mismatchReasons: string[] = [];
  const checkFirstReasons: string[] = [];

  if (posting.state === 'closed') {
    mismatchReasons.push('This opening is closed in the controlled catalog.');
  } else if (posting.state === 'changed') {
    checkFirstReasons.push(
      'The posting changed since it was last verified. Check the updated posting before applying.',
    );
  }

  if (!isFresh) {
    checkFirstReasons.push(
      'Posting evidence is stale. Run a fresh check against the current fixture before applying.',
    );
  }

  for (const check of ruleChecks) {
    if (check.verdict === 'mismatch') {
      mismatchReasons.push(`${check.label}: ${check.detail}`);
    } else if (check.verdict === 'missing_evidence' || check.verdict === 'unrecognized_rule') {
      checkFirstReasons.push(`${check.label}: ${check.detail}`);
    }
  }

  const { fitSummary, fitReasons } = buildFitReasons(posting, profile, effectiveRoles, roleSource);

  let eligibility: OpeningEligibility;
  if (mismatchReasons.length > 0) {
    eligibility = 'mismatch';
  } else if (checkFirstReasons.length > 0) {
    eligibility = 'check_first';
  } else {
    eligibility = 'ready';
  }

  const isVerifiedOpening = isFresh && posting.state === 'open';

  return {
    freshness,
    isFresh,
    isVerifiedOpening,
    eligibility,
    fitSummary,
    fitReasons,
    ruleChecks,
    mismatchReasons,
    checkFirstReasons,
  };
}

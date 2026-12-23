import type {
  ControlledCatalogPosting,
  FreshnessStatus,
  MatchingProfileSnapshot,
  OpeningRuleCheck,
  OpeningWorkplaceType,
} from '@tapjob/shared';

export type OpeningEligibility = 'ready' | 'check_first' | 'mismatch';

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

function formatDollars(amount: number): string {
  return Number.isInteger(amount) ? `$${String(amount)}` : `$${amount.toFixed(2)}`;
}

function parseMinimumHourlyPay(ruleText: string): number | null {
  const normalized = ruleText.trim().toLowerCase();
  const hasPayIntent =
    /(at least|min(?:imum)?|>=|or more|starting at|pay|hour|\/hr|per hour|\$)/i.test(normalized);
  if (!hasPayIntent) {
    return null;
  }
  const match = /\$\s*(\d+(?:\.\d{1,2})?)(?:\s*(?:an|per|\/)\s*h(?:ou)?r|\s*hr|\b)/i.exec(
    normalized,
  );
  if (match?.[1] === undefined) {
    return null;
  }
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1000) {
    return null;
  }
  return parsed;
}

function isNoOvernightRule(ruleText: string): boolean {
  const normalized = ruleText.trim().toLowerCase();
  return (
    /^no\s+(?:overnight|night|graveyard)(?:\s+shifts?)?\.?$/.test(normalized) ||
    /^(?:day|daytime)\s+shifts?\s+only\.?$/.test(normalized)
  );
}

function isNoSundaysRule(ruleText: string): boolean {
  const normalized = ruleText.trim().toLowerCase();
  return (
    /^no\s+sundays?(?:\s+shifts?)?\.?$/.test(normalized) ||
    /^(?:sundays?\s+off|off\s+(?:on\s+)?sundays?)\.?$/.test(normalized)
  );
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
      return {
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'missing_evidence',
        detail: `The posting doesn't list pay. You asked for at least ${formatDollars(minPay)} an hour.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }

    const effectiveMax = hourlyPayMax ?? hourlyPayMin ?? 0;
    const effectiveMin = hourlyPayMin ?? hourlyPayMax ?? 0;

    if (effectiveMax < minPay) {
      return {
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'mismatch',
        detail: `${posting.paySummary} is below your ${formatDollars(minPay)} an hour must-have.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }

    if (effectiveMin < minPay) {
      return {
        ruleText,
        ruleKind: 'min_hourly_pay',
        label: 'Pay',
        verdict: 'missing_evidence',
        detail: `${posting.paySummary} starts below ${formatDollars(minPay)} an hour. Confirm pay before applying.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }

    return {
      ruleText,
      ruleKind: 'min_hourly_pay',
      label: 'Pay',
      verdict: 'confirmed',
      detail: `${posting.paySummary}. You asked for at least ${formatDollars(minPay)}.`,
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    };
  }

  if (isNoOvernightRule(ruleText)) {
    const overnight = posting.facts.overnightShifts;
    if (overnight === null) {
      return {
        ruleText,
        ruleKind: 'no_overnight_shifts',
        label: ruleText,
        verdict: 'missing_evidence',
        detail: "The posting doesn't confirm shift hours. Check before applying.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }
    if (overnight) {
      return {
        ruleText,
        ruleKind: 'no_overnight_shifts',
        label: ruleText,
        verdict: 'mismatch',
        detail: `The posting includes overnight shifts (${posting.facts.schedule}).`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }
    return {
      ruleText,
      ruleKind: 'no_overnight_shifts',
      label: ruleText,
      verdict: 'confirmed',
      detail: `Daytime schedule (${posting.facts.schedule}).`,
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    };
  }

  if (isNoSundaysRule(ruleText)) {
    const sundays = posting.facts.sundayShifts;
    if (sundays === null) {
      return {
        ruleText,
        ruleKind: 'no_sundays',
        label: ruleText,
        verdict: 'missing_evidence',
        detail: "The posting doesn't say which days. Ask before you apply, or check the posting.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }
    if (sundays) {
      return {
        ruleText,
        ruleKind: 'no_sundays',
        label: ruleText,
        verdict: 'mismatch',
        detail: 'The posting requires Sunday shifts.',
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      };
    }
    return {
      ruleText,
      ruleKind: 'no_sundays',
      label: ruleText,
      verdict: 'confirmed',
      detail: 'No Sunday shifts required.',
      evidenceSource: posting.source,
      checkedAt: checkedAtIso,
    };
  }

  return {
    ruleText,
    ruleKind: 'unrecognized',
    label: ruleText,
    verdict: 'unrecognized_rule',
    detail:
      "Tapjob can't verify this free-text must-have automatically from structured posting facts. Check the posting yourself before applying.",
    evidenceSource: posting.source,
    checkedAt: checkedAtIso,
  };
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
      checks.push({
        ruleText: `Workplace: ${allowedLabels}`,
        ruleKind: 'workplace_type',
        label: 'Workplace',
        verdict: 'missing_evidence',
        detail: "The posting doesn't confirm whether work is in person, hybrid, or remote.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    } else if (!profile.workplaceTypes.includes(posting.facts.workplaceType)) {
      checks.push({
        ruleText: `Workplace: ${allowedLabels}`,
        ruleKind: 'workplace_type',
        label: 'Workplace',
        verdict: 'mismatch',
        detail: `The posting is ${WORKPLACE_LABELS[posting.facts.workplaceType].toLowerCase()}, outside your workplace preference (${allowedLabels}).`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
  }

  if (profile.relocation === 'no') {
    if (posting.facts.relocationRequired === true) {
      checks.push({
        ruleText: 'No relocation',
        ruleKind: 'location_relocation',
        label: 'Location',
        verdict: 'mismatch',
        detail: `Requires relocation to ${posting.location}. You chose not to relocate.`,
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    } else if (posting.facts.relocationRequired === null) {
      checks.push({
        ruleText: 'No relocation',
        ruleKind: 'location_relocation',
        label: 'Location',
        verdict: 'missing_evidence',
        detail: "The posting doesn't confirm whether relocation is required.",
        evidenceSource: posting.source,
        checkedAt: checkedAtIso,
      });
    }
  }

  return checks;
}

export function buildFitReasons(
  posting: ControlledCatalogPosting,
  profile: MatchingProfileSnapshot,
  effectiveRoles: readonly string[],
): { readonly fitSummary: string; readonly fitReasons: readonly string[] } {
  const reasons: string[] = [];
  const lowerTitle = posting.title.toLowerCase();
  const lowerTags = posting.roleTags.map((t) => t.toLowerCase());

  const matchedRoles = effectiveRoles.filter((role) => {
    const token = role.trim().toLowerCase();
    if (token.length === 0) {
      return false;
    }
    return (
      lowerTitle.includes(token) ||
      lowerTags.some((tag) => tag.includes(token) || token.includes(tag))
    );
  });

  if (matchedRoles.length > 0) {
    const primaryMatch = matchedRoles[0] ?? posting.title;
    if (profile.desiredRoles.length > 0) {
      reasons.push(`Matches "${primaryMatch}" from your preferred roles.`);
    } else {
      reasons.push(`Matches "${primaryMatch}" inferred from your work experience.`);
    }
  } else if (profile.workExperience.trim().length > 0) {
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
    const normalized = role.trim().toLowerCase();
    if (normalized.length === 0) {
      return false;
    }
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
  const experienceSnippet =
    profile.workExperience.trim().length > 0
      ? profile.workExperience.trim()
      : profile.resumeFilename !== null
        ? `the participant's saved resume (${profile.resumeFilename})`
        : 'the participant profile';
  return `Your preferred jobs are blank. Ask ChatGPT to infer suitable job roles near ${profile.location} from your experience (${experienceSnippet}), then search the controlled catalog with those roles.`;
}

export function evaluateOpeningAgainstProfile(
  posting: ControlledCatalogPosting,
  profile: MatchingProfileSnapshot,
  effectiveRoles: readonly string[],
  now: Date,
  maxFreshnessWindowMs: number,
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

  const { fitSummary, fitReasons } = buildFitReasons(posting, profile, effectiveRoles);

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

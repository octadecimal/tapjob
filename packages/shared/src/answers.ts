import { z } from 'zod';
import { operationKeySchema, recordIdSchema } from './identity.js';
import { canonicalUtcTimestampSchema, isoTimestampInputSchema } from './records.js';

export const ANSWER_MEANING_KEYS = [
  'saturday_availability',
  'start_date',
  'reliable_transportation',
  'referral_source',
  'lifting_50_lbs',
] as const;

export type AnswerMeaningKey = (typeof ANSWER_MEANING_KEYS)[number];
export const answerMeaningKeySchema = z.enum(ANSWER_MEANING_KEYS);

export interface OrdinaryAnswerMeaningDefinition {
  readonly meaningKey: AnswerMeaningKey;
  readonly canonicalQuestion: string;
  readonly shortLabel: string;
}

export const ORDINARY_ANSWER_MEANINGS: Readonly<
  Record<AnswerMeaningKey, OrdinaryAnswerMeaningDefinition>
> = {
  saturday_availability: {
    meaningKey: 'saturday_availability',
    canonicalQuestion: 'Are you available to work Saturdays?',
    shortLabel: 'Saturdays',
  },
  start_date: {
    meaningKey: 'start_date',
    canonicalQuestion: 'When can you start?',
    shortLabel: 'Start date',
  },
  reliable_transportation: {
    meaningKey: 'reliable_transportation',
    canonicalQuestion: 'Do you have a reliable way to get to work?',
    shortLabel: 'Transportation',
  },
  referral_source: {
    meaningKey: 'referral_source',
    canonicalQuestion: 'How did you hear about this job?',
    shortLabel: 'How you heard',
  },
  lifting_50_lbs: {
    meaningKey: 'lifting_50_lbs',
    canonicalQuestion: 'Can you lift 50 pounds repeatedly?',
    shortLabel: 'Lifting',
  },
};

export const MAX_ANSWER_VALUE_LENGTH = 500;

export const AUTO_SAVE_EXPLANATION =
  "Tapjob saves ordinary answers so you aren't asked the same question twice. Choose “Don't save” to use an answer once without keeping it.";

export const SENSITIVE_ANSWER_CATEGORIES = [
  'government_id',
  'financial',
  'credentials',
  'protected_demographic',
  'health_medical',
  'criminal_background',
  'immigration_citizenship',
  'compensation_history',
] as const;

export type SensitiveAnswerCategory = (typeof SENSITIVE_ANSWER_CATEGORIES)[number];
export const sensitiveAnswerCategorySchema = z.enum(SENSITIVE_ANSWER_CATEGORIES);

export const ASK_USER_REASONS = [
  'not_saved',
  'ambiguous',
  'changed_condition',
  'missing_context',
  'unmapped_question',
] as const;

export type AskUserReason = (typeof ASK_USER_REASONS)[number];
export const askUserReasonSchema = z.enum(ASK_USER_REASONS);

export const ANSWER_ERROR_CODES = [
  'UNAUTHORIZED',
  'NOT_FOUND',
  'STALE_REVISION',
  'STALE_REPLAY',
  'IDEMPOTENCY_CONFLICT',
  'SENSITIVE_REJECTED',
  'QUESTION_REQUIRES_CLARIFICATION',
  'CONFIRMATION_REQUIRED',
  'VALIDATION_ERROR',
] as const;

export type AnswerErrorCode = (typeof ANSWER_ERROR_CODES)[number];

export const ANSWER_SCOPES = ['answers:read', 'answers:write'] as const;
export type AnswerScope = (typeof ANSWER_SCOPES)[number];
export const answerScopeSchema = z.enum(ANSWER_SCOPES);

export const answerQuestionContextSchema = z
  .object({
    missingContext: z.boolean().optional(),
    shiftCondition: z
      .enum([
        'standard_day',
        'overnight',
        'sunday_or_weekend',
        'holiday',
        'every_saturday',
        'other',
      ])
      .optional(),
    requiresImmediateStart: z.boolean().optional(),
    requiresPersonalVehicle: z.boolean().optional(),
    weightLbs: z.number().positive().optional(),
    extraPhysicalCondition: z.boolean().optional(),
    asksEmployeeReferrerName: z.boolean().optional(),
  })
  .strict();

export type AnswerQuestionContext = z.infer<typeof answerQuestionContextSchema>;

const answerValueSchema = z
  .string()
  .trim()
  .min(1, 'Enter your answer.')
  .max(MAX_ANSWER_VALUE_LENGTH, 'Keep your answer to 500 characters or fewer.');

export const savedAnswerSchema = z.object({
  meaningKey: answerMeaningKeySchema,
  canonicalQuestion: z.string().min(1),
  shortLabel: z.string().min(1),
  value: answerValueSchema,
  revision: z.number().int().positive(),
  usedCount: z.number().int().nonnegative(),
  lastConfirmedAt: canonicalUtcTimestampSchema,
  createdAt: canonicalUtcTimestampSchema,
  updatedAt: canonicalUtcTimestampSchema,
});

export type SavedAnswer = z.infer<typeof savedAnswerSchema>;

export const questionClassificationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('matched'),
    meaningKey: answerMeaningKeySchema,
    canonicalQuestion: z.string().min(1),
    shortLabel: z.string().min(1),
  }),
  z.object({
    kind: z.literal('ask_user'),
    reason: z.enum(['ambiguous', 'changed_condition', 'missing_context', 'unmapped_question']),
    message: z.string().min(1),
    candidateMeaningKey: answerMeaningKeySchema.optional(),
  }),
  z.object({
    kind: z.literal('rejected_sensitive'),
    category: sensitiveAnswerCategorySchema,
    message: z.string().min(1),
  }),
]);

export type QuestionClassification = z.infer<typeof questionClassificationSchema>;

export const resolveAnswerInputSchema = z
  .object({
    question: z.string().trim().min(1, 'Question is required.').max(500),
    context: answerQuestionContextSchema.optional(),
  })
  .strict();

export type ResolveAnswerInput = z.infer<typeof resolveAnswerInputSchema>;

export const resolveAnswerResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('reused'),
    meaningKey: answerMeaningKeySchema,
    canonicalQuestion: z.string().min(1),
    shortLabel: z.string().min(1),
    answer: savedAnswerSchema,
    savingNotice: z.string().min(1),
  }),
  z.object({
    outcome: z.literal('ask_user'),
    reason: askUserReasonSchema,
    meaningKey: answerMeaningKeySchema.optional(),
    canonicalQuestion: z.string().min(1).optional(),
    shortLabel: z.string().min(1).optional(),
    currentRevision: z.number().int().nonnegative().optional(),
    savingNotice: z.string().min(1),
    message: z.string().min(1),
  }),
  z.object({
    outcome: z.literal('rejected_sensitive'),
    category: sensitiveAnswerCategorySchema,
    message: z.string().min(1),
  }),
]);

export type ResolveAnswerResponse = z.infer<typeof resolveAnswerResponseSchema>;

export const submitAnswerInputSchema = z
  .object({
    question: z.string().trim().min(1, 'Question is required.').max(500),
    meaningKey: answerMeaningKeySchema.optional(),
    context: answerQuestionContextSchema.optional(),
    value: answerValueSchema,
    save: z.boolean().default(true),
    operationKey: operationKeySchema,
    expectedRevision: z.number().int().nonnegative().optional(),
    observedAt: isoTimestampInputSchema.optional(),
  })
  .strict();

export type SubmitAnswerInput = z.input<typeof submitAnswerInputSchema>;
export type NormalizedSubmitAnswerInput = z.output<typeof submitAnswerInputSchema>;

export const submitAnswerResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('saved'),
    persisted: z.literal(true),
    answer: savedAnswerSchema,
    replayed: z.boolean(),
    invalidatedRecordIds: z.array(recordIdSchema),
  }),
  z.object({
    outcome: z.literal('accepted_once'),
    persisted: z.literal(false),
    meaningKey: answerMeaningKeySchema.nullable(),
    canonicalQuestion: z.string().min(1).nullable(),
    shortLabel: z.string().min(1).nullable(),
    question: z.string().min(1),
    value: z.string().min(1),
    replayed: z.literal(false),
    invalidatedRecordIds: z.array(recordIdSchema),
  }),
]);

export type SubmitAnswerResponse = z.infer<typeof submitAnswerResponseSchema>;

export const editSavedAnswerInputSchema = z
  .object({
    value: answerValueSchema,
    expectedRevision: z.number().int().positive(),
    operationKey: operationKeySchema,
  })
  .strict();

export type EditSavedAnswerInput = z.infer<typeof editSavedAnswerInputSchema>;

export const editSavedAnswerResponseSchema = z.object({
  answer: savedAnswerSchema,
  replayed: z.boolean(),
  invalidatedRecordIds: z.array(recordIdSchema),
});

export type EditSavedAnswerResponse = z.infer<typeof editSavedAnswerResponseSchema>;

export const deleteSavedAnswerInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    confirmed: z.literal(true),
    operationKey: operationKeySchema,
  })
  .strict();

export type DeleteSavedAnswerInput = z.infer<typeof deleteSavedAnswerInputSchema>;

export const deleteSavedAnswerResponseSchema = z.object({
  meaningKey: answerMeaningKeySchema,
  deletedAt: canonicalUtcTimestampSchema,
  revision: z.number().int().positive(),
  replayed: z.boolean(),
  invalidatedRecordIds: z.array(recordIdSchema),
});

export type DeleteSavedAnswerResponse = z.infer<typeof deleteSavedAnswerResponseSchema>;

export const listSavedAnswersResponseSchema = z.object({
  answers: z.array(savedAnswerSchema),
  savingNotice: z.string().min(1),
});

export type ListSavedAnswersResponse = z.infer<typeof listSavedAnswersResponseSchema>;

export const answerOperationStatusResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('not_found'),
  }),
  z.object({
    status: z.literal('committed'),
    operationKind: z.enum(['save', 'edit', 'delete', 'usage']),
    meaningKey: answerMeaningKeySchema,
    revision: z.number().int().positive(),
    answer: savedAnswerSchema.nullable(),
    invalidatedRecordIds: z.array(recordIdSchema),
  }),
  z.object({
    status: z.literal('superseded'),
    operationKind: z.enum(['save', 'edit', 'delete', 'usage']),
    meaningKey: answerMeaningKeySchema,
    currentStatus: z.enum(['active', 'deleted']),
    currentRevision: z.number().int().positive(),
  }),
]);

export type AnswerOperationStatusResponse = z.infer<typeof answerOperationStatusResponseSchema>;

export const recordAnswerUsageInputSchema = z
  .object({
    meaningKey: answerMeaningKeySchema,
    expectedRevision: z.number().int().positive(),
    operationKey: operationKeySchema,
  })
  .strict();

export type RecordAnswerUsageInput = z.infer<typeof recordAnswerUsageInputSchema>;

export const answerRevisionPinSchema = z
  .object({
    meaningKey: answerMeaningKeySchema,
    revision: z.number().int().positive(),
  })
  .strict();

export type AnswerRevisionPin = z.infer<typeof answerRevisionPinSchema>;

interface SensitiveRule {
  readonly category: SensitiveAnswerCategory;
  readonly pattern: RegExp;
}

const SENSITIVE_QUESTION_RULES: readonly SensitiveRule[] = [
  {
    category: 'government_id',
    pattern:
      /\b(social\s+security|ssns?|itins?|tax\s*ids?|tins?|eins?|passports?(\s*(numbers?|#|nos?\b))?|driver'?s?\s*licen[sc]es?\s*(numbers?|#|nos?\b|copy|photo|upload|id|ids|or\s+state\s+ids?)|dl\s*(numbers?|#)|state\s*ids?|national\s*ids?|government\s*ids?|w-?4s?|i-?9s?|tax\s*withholding)\b/i,
  },
  {
    category: 'financial',
    pattern:
      /\b(bank\s*accounts?|routing\s*numbers?|direct\s*deposit|credit\s*cards?|debit\s*cards?|cvv|cvc|iban|swift\s*code|account\s*numbers?)\b/i,
  },
  {
    category: 'credentials',
    pattern:
      /\b(passwords?|passcodes?|pins?\s*(number|code)?|security\s*questions?|one[- ]time\s*codes?|verification\s*codes?|otps?|mfa|2fa|api\s*keys?|access\s*tokens?|refresh\s*tokens?|secret\s*keys?|private\s*keys?|login\s*credentials?)\b/i,
  },
  {
    category: 'protected_demographic',
    pattern:
      /\b(date\s*of\s*birth|birth\s*dates?|birthdays?|dob\b|your\s*age|how\s*old\s*are\s*you|races?|ethnicit(y|ies)|hispanic|latino|genders?|pronouns?|sexual\s*orientation|religions?|religious|creed|marital\s*status|married|pregnant|pregnancy|veterans?(\s*status)?|military\s*status|national\s*origin|ancestry|genetic)\b/i,
  },
  {
    category: 'health_medical',
    pattern:
      /\b(disabilit(y|ies)|disabled|medical\s*(conditions?|histor(y|ies)|accommodations?|records?)|health\s*(conditions?|histor(y|ies))|medications?|prescriptions?|drug\s*(tests?|screens?)|mental\s*health|accommodations?|ada\b|vaccinations?|vaccines?|immunizations?|workers?\s*comp)\b/i,
  },
  {
    category: 'criminal_background',
    pattern:
      /\b(felon(y|ies)|misdemeanors?|convicted|convictions?|criminal(\s*(history|records?|background))?|arrests?|arrested|background\s*checks?|incarcerated|probation|parole)\b/i,
  },
  {
    category: 'immigration_citizenship',
    pattern:
      /\b(citizenship|citizens?|visas?(\s*status)?|immigration|green\s*cards?|sponsorship|work\s*authorizations?|authorized\s*to\s*work|eligible\s*to\s*work\s*in\s*the\s*u\.?s\.?|work\s*permits?)\b/i,
  },
  {
    category: 'compensation_history',
    pattern:
      /\b(previous\s*salar(y|ies)|prior\s*salar(y|ies)|current\s*salar(y|ies)|salary\s*history|pay\s*history|past\s*wages?|current\s*(pay|wages?)|hourly\s*rate\s*at\s*your\s*(last|previous|current)\s*job|compensation\s*history)\b/i,
  },
];

function normalizeQuestionText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForAllowlist(normalized: string): string {
  return normalized
    .toLowerCase()
    .replace(/[?.!:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectSensitiveAnswerValue(rawValue: string): SensitiveAnswerCategory | null {
  const value = normalizeQuestionText(rawValue);

  // SSN with separators (dashes, spaces, dots) anywhere in value
  if (/\b\d{3}[-\s.]\d{2}[-\s.]\d{4}\b/.test(value)) {
    return 'government_id';
  }
  // Labeled 9-digit government ID / SSN
  if (/\b(ssn|social\s*security|tin|itin|ein)\b[^0-9]{0,6}\d{9}\b/i.test(value)) {
    return 'government_id';
  }
  // Embedded payment card numbers (13-19 digits, optionally grouped with spaces/dashes)
  if (/(?:^|[^\d])(?:\d[ -]?){13,19}(?:$|[^\d])/.test(value)) {
    const candidateGroups = value.match(/(?:\d[ -]?){13,19}/g) ?? [];
    for (const candidate of candidateGroups) {
      const digits = candidate.replace(/[\s-]/g, '');
      if (digits.length >= 13 && digits.length <= 19) {
        return 'financial';
      }
    }
  }
  // Embedded JWTs, Bearer tokens, or common API secret prefixes
  if (
    /\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/i.test(value) ||
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{3,}\b/.test(value) ||
    /\b(?:sk|pk|rk)-(?:live|test|proj)?-?[A-Za-z0-9_-]{12,}\b/.test(value) ||
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/.test(value) ||
    /\bAKIA[0-9A-Z]{16}\b/.test(value)
  ) {
    return 'credentials';
  }

  return null;
}

const DEICTIC_OR_MISSING_CONTEXT_PATTERNS: readonly RegExp[] = [
  /^(can you|are you able to|will you)\s+(work|meet|do|handle)\s+(these|those|this|the)\s+(hours|schedule|requirements?|shift|shifts|location|tasks?)$/i,
  /^(are you available|can you work)\s+(for\s+)?(this|these|the\s+above)\b/i,
];

const VAGUE_AMBIGUOUS_PATTERNS: readonly RegExp[] = [
  /^(availability|schedule|hours|shifts?|start|transportation|lifting|referral|yes or no|please explain|when|where|how)$/i,
  /^(are you available|can you work|can you work shifts)$/i,
];

interface AllowlistRule {
  readonly meaningKey: AnswerMeaningKey;
  readonly exactPatterns: readonly RegExp[];
  readonly topicHintPattern: RegExp;
  readonly contextConflictCheck: (context: AnswerQuestionContext) => boolean;
}

const WHOLE_QUESTION_ALLOWLIST: readonly AllowlistRule[] = [
  {
    meaningKey: 'saturday_availability',
    exactPatterns: [
      /^are you (?:available|able) to work (?:on )?saturdays?$/,
      /^can you work (?:on )?saturdays?$/,
      /^are you (?:available|able) to work saturday shifts?$/,
      /^can you work saturday shifts?$/,
      /^available (?:to work )?(?:on )?saturdays?$/,
      /^saturday availability$/,
    ],
    topicHintPattern: /\b(saturdays?|weekends?|sundays?)\b/i,
    contextConflictCheck: (ctx) =>
      ctx.shiftCondition !== undefined && ctx.shiftCondition !== 'standard_day',
  },
  {
    meaningKey: 'start_date',
    exactPatterns: [
      /^when can you (?:start|begin)(?: work)?$/,
      /^when are you available to (?:start|begin)(?: work)?$/,
      /^what is your (?:earliest )?(?:available )?start date$/,
      /^earliest date you can (?:start|begin)(?: work)?$/,
      /^earliest start date$/,
      /^available start date$/,
      /^start date$/,
    ],
    topicHintPattern: /\b(start|begin|notice)\b/i,
    contextConflictCheck: (ctx) => ctx.requiresImmediateStart === true,
  },
  {
    meaningKey: 'reliable_transportation',
    exactPatterns: [
      /^do you have (?:a )?reliable way to get to work$/,
      /^do you have reliable transportation(?: to work)?$/,
      /^do you have (?:a )?reliable commute(?: to work)?$/,
      /^can you reliably (?:commute|get) to work$/,
      /^reliable transportation(?: to work)?$/,
    ],
    topicHintPattern: /\b(transportation|commute|get to work|own a? car|personal vehicle|driver'?s? licen[sc]e)\b/i,
    contextConflictCheck: (ctx) => ctx.requiresPersonalVehicle === true,
  },
  {
    meaningKey: 'referral_source',
    exactPatterns: [
      /^how did you (?:hear|learn|find out) about (?:this|the) (?:job(?: opening| posting)?|position|role|opening)$/,
      /^where did you (?:find|see|hear about) (?:this|the) (?:job(?: opening| posting)?|position|role|opening)$/,
      /^referral source$/,
    ],
    topicHintPattern: /\b(hear about|learn about|find out about|referred|referrer|referral)\b/i,
    contextConflictCheck: (ctx) => ctx.asksEmployeeReferrerName === true,
  },
  {
    meaningKey: 'lifting_50_lbs',
    exactPatterns: [
      /^(?:can you|are you able to|able to) lift (?:up to )?50(?:\s|-)?(?:pounds?|lbs?|pound boxes|lb boxes) (?:repeatedly|on a regular basis|regularly)$/,
    ],
    topicHintPattern: /\blift(?:ing)?\b/i,
    contextConflictCheck: (ctx) =>
      (ctx.weightLbs !== undefined && ctx.weightLbs !== 50) || ctx.extraPhysicalCondition === true,
  },
];

export function classifyAnswerQuestion(
  rawQuestion: string,
  context?: AnswerQuestionContext,
): QuestionClassification {
  const normalized = normalizeQuestionText(rawQuestion);
  const allowlistKey = normalizeForAllowlist(normalized);

  if (allowlistKey.length === 0) {
    return {
      kind: 'ask_user',
      reason: 'missing_context',
      message: 'The question text is missing. Ask the participant directly.',
    };
  }

  // 1. Sensitive checks ALWAYS win (including embedded identifiers), never echoing raw input.
  for (const rule of SENSITIVE_QUESTION_RULES) {
    if (rule.pattern.test(normalized)) {
      return {
        kind: 'rejected_sensitive',
        category: rule.category,
        message: "Tapjob doesn't save or fill sensitive questions during this trial.",
      };
    }
  }

  const embeddedSensitive = detectSensitiveAnswerValue(normalized);
  if (embeddedSensitive !== null) {
    return {
      kind: 'rejected_sensitive',
      category: embeddedSensitive,
      message: "Tapjob doesn't save or fill sensitive questions during this trial.",
    };
  }

  // 2. Explicit missing context or deictic/vague questions cannot reuse a saved answer.
  if (context?.missingContext === true) {
    return {
      kind: 'ask_user',
      reason: 'missing_context',
      message: 'This question is missing required context. Ask the participant directly.',
    };
  }

  for (const pattern of DEICTIC_OR_MISSING_CONTEXT_PATTERNS) {
    if (pattern.test(allowlistKey)) {
      return {
        kind: 'ask_user',
        reason: 'missing_context',
        message: 'This question depends on surrounding posting details. Ask the participant directly.',
      };
    }
  }

  for (const pattern of VAGUE_AMBIGUOUS_PATTERNS) {
    if (pattern.test(allowlistKey)) {
      return {
        kind: 'ask_user',
        reason: 'ambiguous',
        message: 'This question is too vague to match a saved answer safely. Ask the participant directly.',
      };
    }
  }

  // 3. Conservative whole-question allowlist check.
  //    Anything with unknown qualifiers, negations, extra clauses, or altered conditions fails to match.
  const exactMatches: AllowlistRule[] = [];
  for (const rule of WHOLE_QUESTION_ALLOWLIST) {
    if (rule.exactPatterns.some((pattern) => pattern.test(allowlistKey))) {
      exactMatches.push(rule);
    }
  }

  if (exactMatches.length === 1) {
    const matchedRule = exactMatches[0];
    if (matchedRule !== undefined) {
      if (context !== undefined && matchedRule.contextConflictCheck(context)) {
        return {
          kind: 'ask_user',
          reason: 'changed_condition',
          candidateMeaningKey: matchedRule.meaningKey,
          message:
            'This question changes the condition of a saved answer. Ask the participant directly.',
        };
      }
      const def = ORDINARY_ANSWER_MEANINGS[matchedRule.meaningKey];
      return {
        kind: 'matched',
        meaningKey: def.meaningKey,
        canonicalQuestion: def.canonicalQuestion,
        shortLabel: def.shortLabel,
      };
    }
  }

  // 4. Not allowlisted -> determine clearest ask_user reason without ever reusing a saved answer.
  const topicHints = WHOLE_QUESTION_ALLOWLIST.filter((rule) =>
    rule.topicHintPattern.test(allowlistKey),
  );

  if (topicHints.length > 1) {
    return {
      kind: 'ask_user',
      reason: 'ambiguous',
      message:
        'This question combines multiple topics and cannot reuse one saved answer. Ask the participant directly.',
    };
  }

  const singleHint = topicHints[0];
  if (singleHint !== undefined) {
    return {
      kind: 'ask_user',
      reason: 'changed_condition',
      candidateMeaningKey: singleHint.meaningKey,
      message:
        'This question adds a qualifier, negation, or changed condition. Ask the participant directly.',
    };
  }

  return {
    kind: 'ask_user',
    reason: 'unmapped_question',
    message:
      'This question is outside the trial’s saved ordinary meanings. Ask the participant directly.',
  };
}

export function parseResolveAnswerResponse(value: unknown): ResolveAnswerResponse {
  return resolveAnswerResponseSchema.parse(value);
}

export function parseSubmitAnswerResponse(value: unknown): SubmitAnswerResponse {
  return submitAnswerResponseSchema.parse(value);
}

export function parseEditSavedAnswerResponse(value: unknown): EditSavedAnswerResponse {
  return editSavedAnswerResponseSchema.parse(value);
}

export function parseDeleteSavedAnswerResponse(value: unknown): DeleteSavedAnswerResponse {
  return deleteSavedAnswerResponseSchema.parse(value);
}

export function parseListSavedAnswersResponse(value: unknown): ListSavedAnswersResponse {
  return listSavedAnswersResponseSchema.parse(value);
}

export function parseAnswerOperationStatusResponse(value: unknown): AnswerOperationStatusResponse {
  return answerOperationStatusResponseSchema.parse(value);
}

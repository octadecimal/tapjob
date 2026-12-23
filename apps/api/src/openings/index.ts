export {
  createDefaultControlledCatalogPostings,
  createDefaultFixtureProfile,
  DEFAULT_FIXTURE_PARTICIPANT,
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  FixedFixtureIdentityResolver,
  InMemoryControlledCatalog,
  InMemoryProfileReader,
  normalizeCatalogDestinationUrl,
  SystemOpeningsClock,
} from './fixtures.js';
export { OpeningsController } from './openings.controller.js';
export { OpeningsModule } from './openings.module.js';
export { OpeningsService, type OpeningsPublicInterface } from './openings.service.js';
export {
  DEFAULT_FRESHNESS_WINDOW_MS,
  FailClosedOpeningsIdentityResolver,
  isDisposableDatabasePath,
  isSyntheticFixtureModeAllowed,
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_IDENTITY_RESOLVER,
  OPENINGS_PROFILE_READER,
  OpeningsError,
  type ControlledCatalogPort,
  type OpeningsClockPort,
  type OpeningsIdentityPort,
  type ProfileReaderPort,
} from './ports.js';
export {
  buildFitReasons,
  buildRoleInferencePrompt,
  clampRuleLabel,
  evaluateOpeningAgainstProfile,
  isNoOvernightRule,
  isNoSundaysRule,
  matchesEffectiveRoles,
  parseMinimumHourlyPay,
  type OpeningEligibility,
  type OpeningEvaluationResult,
  type RoleMatchSource,
} from './rule-evaluator.js';

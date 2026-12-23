export {
  createDefaultControlledCatalogPostings,
  createDefaultFixtureProfile,
  DEFAULT_FIXTURE_PARTICIPANT,
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  DEFAULT_STATIC_FIXTURE_UPDATED_AT,
  InMemoryControlledCatalog,
  InMemoryProfileReader,
  normalizeCatalogDestinationUrl,
  SystemOpeningsClock,
  type InMemoryControlledCatalogOptions,
} from './fixtures.js';
export { OpeningsController } from './openings.controller.js';
export { OpeningsModule } from './openings.module.js';
export {
  OpeningsService,
  type OpeningsDismissHook,
  type OpeningsPublicInterface,
} from './openings.service.js';
export {
  DEFAULT_FRESHNESS_WINDOW_MS,
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_PROFILE_READER,
  OpeningsError,
  type ControlledCatalogPort,
  type OpeningsClockPort,
  type ProfileReaderPort,
} from './ports.js';
export { parseDesiredRolesText, ProfileServiceProfileReader } from './profile-adapter.js';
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

export { DASHBOARD_MODULE_OPTIONS, DashboardAuthGuard } from './dashboard-auth.guard.js';
export { DashboardController } from './dashboard.controller.js';
export { DashboardModule, type DashboardModuleOptions } from './dashboard.module.js';
export { DashboardService } from './dashboard.service.js';
export {
  DEFAULT_FIXTURE_PARTICIPANT,
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  FailClosedParticipantResolver,
  NEEDS_YOU_ANSWER_HANDLER,
  PARTICIPANT_CONTEXT_RESOLVER,
  SyntheticFixtureParticipantResolver,
  isDisposableFixtureDbPath,
  isSyntheticFixtureModeEnabled,
  isSyntheticFixtureSeedRequested,
  type DashboardFormAttemptCoordinator,
  type DashboardFormAttemptInspection,
  type NeedsYouAnswerHandler,
  type NeedsYouAnswerResult,
  type NeedsYouAnswerSubmission,
  type NeedsYouQuestionInspection,
  type NeedsYouTransactionalAnswerResolution,
  type ParticipantContextResolver,
  type SyntheticFixtureOptions,
} from './participant-context.js';
export { seedSyntheticFixtureRecords } from './synthetic-fixtures.js';

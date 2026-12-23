export {
  CSRF_HEADER_NAME,
  INVITE_RESUME_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  REQUESTED_WITH_HEADER_NAME,
  SESSION_COOKIE_NAME,
  assertLoopbackHostIfFakeMode,
  clearHttpOnlyCookie,
  extractHostnameFromHostHeader,
  getRequestOrigin,
  isLoopbackHostname,
  isRequestSecure,
  isSameOriginRequest,
  parseCookies,
  setHttpOnlyCookie,
  timingSafeTokenEqual,
  validatePublicOrigin,
  type RequestOriginOptions,
  type ValidatedPublicOrigin,
} from './cookies-and-csrf.js';
export {
  FakeGoogleIdentityProvider,
  GOOGLE_OIDC_ISSUER,
  OidcGoogleIdentityProvider,
  type FakeGoogleAccountInput,
  type GoogleAuthorizationRequest,
  type GoogleCallbackExchangeInput,
  type GoogleIdentityProvider,
  type PkcePair,
  type VerifiedGoogleIdentity,
} from './google-identity-provider.js';
export { hashSecretToken, SqliteIdentityStore, type SqliteIdentityStoreOptions } from './identity-store.js';
export { IdentityModule } from './identity.module.js';
export {
  IDENTITY_MODULE_OPTIONS,
  IdentityService,
  resolveIdentityOptionsFromEnv,
  type CompletedOAuthCallback,
  type StartedOAuthFlow,
} from './identity.service.js';
export {
  IdentityError,
  type AccountDisabledInTxHook,
  type CreatedInvitationResult,
  type CreatedSessionResult,
  type GoogleOidcConfig,
  type IdentityErrorCode,
  type IdentityModuleOptions,
  type IdentityPublicInterface,
  type OperatorBootstrapConfig,
  type StoredOAuthTransaction,
  type VerifiedWebSession,
} from './identity.types.js';
export {
  CurrentParticipant,
  CurrentWebSession,
  OperatorGuard,
  WebSessionGuard,
  type AuthenticatedRequest,
} from './web-session.guard.js';

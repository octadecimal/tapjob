import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import {
  parseCookies,
  SESSION_COOKIE_NAME,
  WebSessionGuard,
  type AuthenticatedRequest,
} from '../identity/index.js';
import {
  DEFAULT_FIXTURE_PARTICIPANT,
  isDisposableFixtureDbPath,
  isSyntheticFixtureModeEnabled,
  type SyntheticFixtureOptions,
} from './participant-context.js';

export const DASHBOARD_MODULE_OPTIONS = Symbol('DASHBOARD_MODULE_OPTIONS');

export interface DashboardAuthOptions {
  readonly syntheticFixture?: SyntheticFixtureOptions;
}

/**
 * Enforces Slice 3's WebSessionGuard (HttpOnly session cookie, loopback fake-auth
 * guard, same-origin + CSRF header on mutations) by default.
 * Only when an explicit non-production synthetic fixture preview/test opt-in is
 * active against a disposable SQLite database AND no session cookie is present
 * does it supply the synthetic fixture participant.
 */
@Injectable()
export class DashboardAuthGuard implements CanActivate {
  public constructor(
    private readonly webSessionGuard: WebSessionGuard,
    @Inject(DATABASE_CONNECTION)
    private readonly connection: DatabaseConnection,
    @Inject(DASHBOARD_MODULE_OPTIONS)
    private readonly options: DashboardAuthOptions,
  ) {}

  public canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookies = parseCookies(req.headers.cookie);
    const hasSessionCookie =
      cookies[SESSION_COOKIE_NAME] !== undefined && cookies[SESSION_COOKIE_NAME].length > 0;

    if (
      !hasSessionCookie &&
      isSyntheticFixtureModeEnabled(this.options.syntheticFixture) &&
      isDisposableFixtureDbPath(this.connection.path)
    ) {
      req.tapjobParticipant = DEFAULT_FIXTURE_PARTICIPANT;
      return true;
    }

    return this.webSessionGuard.canActivate(context);
  }
}

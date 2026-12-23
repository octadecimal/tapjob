import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedParticipant } from '@tapjob/shared';
import type { Request } from 'express';
import {
  assertLoopbackHostIfFakeMode,
  CSRF_HEADER_NAME,
  isSameOriginRequest,
  parseCookies,
  SESSION_COOKIE_NAME,
} from './cookies-and-csrf.js';
import { IdentityService } from './identity.service.js';
import type { VerifiedWebSession } from './identity.types.js';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthenticatedRequest extends Request {
  tapjobSession?: VerifiedWebSession;
  tapjobParticipant?: AuthenticatedParticipant;
}

@Injectable()
export class WebSessionGuard implements CanActivate {
  public constructor(
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
  ) {}

  public canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    try {
      assertLoopbackHostIfFakeMode(req, this.identityService.providerMode);
    } catch (error) {
      throw new ForbiddenException(
        error instanceof Error ? error.message : 'Fake authentication requires a loopback host.',
      );
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawSessionToken = cookies[SESSION_COOKIE_NAME];
    if (rawSessionToken === undefined || rawSessionToken.length === 0) {
      throw new UnauthorizedException('Sign-in is required.');
    }

    const session = this.identityService.verifyWebSession(rawSessionToken);
    if (session === null) {
      throw new UnauthorizedException('Your session is no longer valid. Please sign in again.');
    }

    if (!SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
      const originOptions = {
        providerMode: this.identityService.providerMode,
        ...(this.identityService.publicOrigin !== undefined
          ? { configuredOrigin: this.identityService.publicOrigin }
          : {}),
      };
      if (!isSameOriginRequest(req, originOptions)) {
        throw new ForbiddenException('Cross-site requests are not allowed.');
      }
      const csrfHeader = req.get(CSRF_HEADER_NAME);
      if (!this.identityService.verifyCsrfToken(session, csrfHeader)) {
        throw new ForbiddenException('Invalid or missing CSRF token.');
      }
    }

    req.tapjobSession = session;
    req.tapjobParticipant = session.participant;
    return true;
  }
}

@Injectable()
export class OperatorGuard implements CanActivate {
  public canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.tapjobParticipant === undefined) {
      throw new UnauthorizedException('Sign-in is required.');
    }
    if (req.tapjobParticipant.role !== 'operator') {
      throw new ForbiddenException('Operator access is required.');
    }
    return true;
  }
}

export const CurrentParticipant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedParticipant => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.tapjobParticipant === undefined) {
      throw new UnauthorizedException('Sign-in is required.');
    }
    return req.tapjobParticipant;
  },
);

export const CurrentWebSession = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): VerifiedWebSession => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.tapjobSession === undefined) {
      throw new UnauthorizedException('Sign-in is required.');
    }
    return req.tapjobSession;
  },
);

import { timingSafeEqual } from 'node:crypto';
import type { AuthProviderMode } from '@tapjob/shared';
import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'tapjob_session';
export const OAUTH_TX_COOKIE_NAME = 'tapjob_oauth_tx';
export const INVITE_RESUME_COOKIE_NAME = 'tapjob_invite_resume';
export const CSRF_HEADER_NAME = 'x-tapjob-csrf';
export const REQUESTED_WITH_HEADER_NAME = 'x-tapjob-requested-with';

const SAFE_HOST_PATTERN = /^[A-Za-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

export function extractHostnameFromHostHeader(hostHeader: string): string | null {
  const trimmed = hostHeader.trim();
  if (trimmed.length === 0 || !SAFE_HOST_PATTERN.test(trimmed)) {
    return null;
  }
  try {
    return new URL(`http://${trimmed}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export interface ValidatedPublicOrigin {
  readonly origin: string;
  readonly secure: boolean;
}

export function validatePublicOrigin(
  rawOrigin: string,
  options: { readonly providerMode: AuthProviderMode; readonly cookieSecure?: boolean },
): ValidatedPublicOrigin {
  const trimmed = rawOrigin.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid TAPJOB_PUBLIC_ORIGIN: "${rawOrigin}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`TAPJOB_PUBLIC_ORIGIN must use http or https: "${rawOrigin}"`);
  }
  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.pathname !== '/' ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new Error(
      `TAPJOB_PUBLIC_ORIGIN must be a bare origin with no path, query, fragment, or credentials: "${rawOrigin}"`,
    );
  }

  const loopback = isLoopbackHostname(parsed.hostname);
  if (options.providerMode === 'fake' && !loopback) {
    throw new Error(
      `Fake authentication provider requires a loopback TAPJOB_PUBLIC_ORIGIN; got "${parsed.origin}".`,
    );
  }
  if (options.providerMode === 'google' && !loopback && parsed.protocol !== 'https:') {
    throw new Error(
      `Google authentication mode requires an HTTPS TAPJOB_PUBLIC_ORIGIN outside loopback; got "${parsed.origin}".`,
    );
  }

  const derivedSecure = parsed.protocol === 'https:';
  if (options.cookieSecure !== undefined && options.cookieSecure !== derivedSecure) {
    throw new Error(
      `Contradictory cookie security configuration: TAPJOB_COOKIE_SECURE=${String(options.cookieSecure)} conflicts with TAPJOB_PUBLIC_ORIGIN=${parsed.origin}.`,
    );
  }

  return {
    origin: parsed.origin,
    secure: derivedSecure,
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (cookieHeader === undefined || cookieHeader.trim().length === 0) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eqIndex).trim();
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    if (name.length === 0) {
      continue;
    }
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export interface RequestOriginOptions {
  readonly providerMode: AuthProviderMode;
  readonly configuredOrigin?: string;
}

export function assertLoopbackHostIfFakeMode(req: Request, providerMode: AuthProviderMode): void {
  if (providerMode !== 'fake') {
    return;
  }
  const host = req.get('host')?.trim() ?? '';
  const hostname = extractHostnameFromHostHeader(host);
  if (hostname === null || !isLoopbackHostname(hostname)) {
    throw new Error('Fake authentication provider only accepts loopback Host headers.');
  }
}

export function isRequestSecure(req: Request, forceSecure?: boolean): boolean {
  if (forceSecure !== undefined) {
    return forceSecure;
  }
  return req.secure;
}

export function getRequestOrigin(req: Request, options: RequestOriginOptions): string {
  if (options.providerMode === 'google') {
    if (options.configuredOrigin === undefined || options.configuredOrigin.trim().length === 0) {
      throw new Error(
        'TAPJOB_PUBLIC_ORIGIN must be explicitly configured when running in google auth mode.',
      );
    }
    return new URL(options.configuredOrigin.trim()).origin;
  }

  // Fake mode: strictly loopback-only!
  assertLoopbackHostIfFakeMode(req, 'fake');
  if (options.configuredOrigin !== undefined && options.configuredOrigin.trim().length > 0) {
    const parsed = new URL(options.configuredOrigin.trim());
    if (!isLoopbackHostname(parsed.hostname)) {
      throw new Error('Fake authentication provider requires a loopback origin.');
    }
    return parsed.origin;
  }

  const host = req.get('host')?.trim() ?? '';
  if (host.length === 0 || !SAFE_HOST_PATTERN.test(host)) {
    throw new Error('Request has a missing or invalid Host header');
  }
  const proto = req.secure ? 'https' : 'http';
  return `${proto}://${host}`;
}

export function setHttpOnlyCookie(
  res: Response,
  name: string,
  value: string,
  options: { readonly maxAgeSeconds: number; readonly secure: boolean; readonly path?: string },
): void {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${String(Math.max(0, Math.trunc(options.maxAgeSeconds)))}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearHttpOnlyCookie(
  res: Response,
  name: string,
  options: { readonly secure: boolean; readonly path?: string },
): void {
  const parts = [
    `${name}=`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function isSameOriginRequest(req: Request, options: RequestOriginOptions): boolean {
  const secFetchSite = req.get('sec-fetch-site')?.trim().toLowerCase();
  if (
    secFetchSite !== undefined &&
    secFetchSite.length > 0 &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }

  let expectedOrigin: string;
  try {
    expectedOrigin = getRequestOrigin(req, options);
  } catch {
    return false;
  }

  const originHeader = req.get('origin')?.trim();
  if (originHeader !== undefined && originHeader.length > 0) {
    return originHeader === expectedOrigin;
  }

  const refererHeader = req.get('referer')?.trim();
  if (refererHeader !== undefined && refererHeader.length > 0) {
    try {
      return new URL(refererHeader).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return false;
}

export function timingSafeTokenEqual(expected: string, actual: string | undefined): boolean {
  if (actual === undefined || actual.length === 0) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

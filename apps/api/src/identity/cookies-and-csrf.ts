import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'tapjob_session';
export const OAUTH_TX_COOKIE_NAME = 'tapjob_oauth_tx';
export const CSRF_HEADER_NAME = 'x-tapjob-csrf';
export const REQUESTED_WITH_HEADER_NAME = 'x-tapjob-requested-with';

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

const SAFE_HOST_PATTERN = /^[A-Za-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;

function hasTrustedProxy(req: Request): boolean {
  const trustProxy: unknown = req.app.get('trust proxy');
  return Boolean(trustProxy);
}

export function isRequestSecure(req: Request, forceSecure?: boolean): boolean {
  if (forceSecure === true) {
    return true;
  }
  if (req.secure) {
    return true;
  }
  if (hasTrustedProxy(req)) {
    const forwardedProto = req.get('x-forwarded-proto');
    if (forwardedProto !== undefined) {
      const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
      if (first === 'https') {
        return true;
      }
    }
  }
  return false;
}

export function getRequestOrigin(req: Request, configuredOrigin?: string): string {
  if (configuredOrigin !== undefined && configuredOrigin.trim().length > 0) {
    return new URL(configuredOrigin.trim()).origin;
  }
  const proto = isRequestSecure(req) ? 'https' : 'http';
  const forwardedHost = hasTrustedProxy(req)
    ? req.get('x-forwarded-host')?.split(',')[0]?.trim()
    : undefined;
  const host =
    forwardedHost !== undefined && forwardedHost.length > 0
      ? forwardedHost
      : (req.get('host')?.trim() ?? '');
  if (host.length === 0 || !SAFE_HOST_PATTERN.test(host)) {
    throw new Error('Request has a missing or invalid Host header');
  }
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

export function isSameOriginRequest(req: Request, configuredOrigin?: string): boolean {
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
    expectedOrigin = getRequestOrigin(req, configuredOrigin);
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

  // Require an explicit Origin or Referer on cross-site-sensitive mutations.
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

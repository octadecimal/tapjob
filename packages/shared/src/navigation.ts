import { z } from 'zod';

export const APPLICATION_GROUPS = ['all', 'needs_you', 'in_progress', 'simulated', 'closed'] as const;
export type ApplicationGroup = (typeof APPLICATION_GROUPS)[number];
export const applicationGroupSchema = z.enum(APPLICATION_GROUPS);

export const OPENINGS_FILTERS = ['all', 'ready', 'check_first'] as const;
export type OpeningsFilter = (typeof OPENINGS_FILTERS)[number];
export const openingsFilterValueSchema = z.enum(OPENINGS_FILTERS);

export const applicationsFilterSchema = z.object({
  group: z
    .unknown()
    .optional()
    .transform((value): ApplicationGroup => {
      const parsed = applicationGroupSchema.safeParse(value);
      return parsed.success ? parsed.data : 'all';
    }),
});

export type ApplicationsSearchParams = z.output<typeof applicationsFilterSchema>;

export const openingsFilterSchema = z.object({
  filter: z
    .unknown()
    .optional()
    .transform((value): OpeningsFilter => {
      const parsed = openingsFilterValueSchema.safeParse(value);
      return parsed.success ? parsed.data : 'all';
    }),
});

export type OpeningsSearchParams = z.output<typeof openingsFilterSchema>;

export const signInSearchSchema = z.object({
  returnTo: z
    .unknown()
    .optional()
    .transform((value): string => sanitizeReturnPath(value, '/')),
});

export type SignInSearchParams = z.output<typeof signInSearchSchema>;

const SENSITIVE_PARAM_EXACT = new Set([
  'code',
  'state',
  'invite',
  'invitation',
  'token',
  'secret',
  'session',
  'nonce',
  'oauth',
  'key',
  'password',
]);

const SENSITIVE_PARAM_PATTERN = /(token|secret|password|invite|invitation|oauth|session|nonce)/i;

const REDIRECT_PARAM_NAMES = new Set([
  'returnto',
  'next',
  'redirect',
  'redirect_uri',
  'continue',
  'callback',
]);

const INVITE_PATH_SEGMENT_PATTERN = /^(\/(?:invite|invitations?)\/)([^/?#]+)(.*)$/i;

const ALLOWED_INTERNAL_PREFIXES = [
  '/',
  '/admin',
  '/answers',
  '/connect',
  '/needs-you',
  '/applications',
  '/openings',
  '/profile',
  '/start',
  '/status',
] as const;

const ALLOWED_START_PATHS = new Set<string>([
  '/start',
  '/start/name',
  '/start/resume',
  '/start/experience',
  '/start/roles',
  '/start/location',
  '/start/musts',
]);

export function isSensitiveParamName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return SENSITIVE_PARAM_EXACT.has(lower) || SENSITIVE_PARAM_PATTERN.test(lower);
}

export function isRedirectParamName(name: string): boolean {
  return REDIRECT_PARAM_NAMES.has(name.trim().toLowerCase());
}

export function isInviteConsumptionPath(pathname: string): boolean {
  const normalized = pathname.trim().toLowerCase();
  return (
    normalized === '/invite' ||
    normalized.startsWith('/invite/') ||
    normalized === '/invitations' ||
    normalized.startsWith('/invitations/')
  );
}

export function hasSensitiveFragment(hash: string): boolean {
  if (hash.length <= 1) {
    return false;
  }
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (SENSITIVE_PARAM_PATTERN.test(raw)) {
    return true;
  }
  const params = new URLSearchParams(raw);
  for (const key of params.keys()) {
    if (isSensitiveParamName(key) || isRedirectParamName(key)) {
      return true;
    }
  }
  return false;
}

function redactInvitePathname(pathname: string): string {
  const match = INVITE_PATH_SEGMENT_PATTERN.exec(pathname);
  if (match === null) {
    return pathname;
  }
  return `${match[1] ?? '/invite/'}[redacted]${match[3] ?? ''}`;
}

function isAllowedInternalPathname(pathname: string): boolean {
  if (pathname === '/') {
    return true;
  }
  if (pathname === '/start' || pathname.startsWith('/start/')) {
    return ALLOWED_START_PATHS.has(pathname);
  }
  for (const prefix of ALLOWED_INTERNAL_PREFIXES) {
    if (prefix === '/' || prefix === '/start') {
      continue;
    }
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function stripSensitiveSearchParams(
  params: URLSearchParams,
  options: { readonly stripRedirectParams: boolean },
): URLSearchParams {
  const cleaned = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (isSensitiveParamName(key)) {
      continue;
    }
    if (isRedirectParamName(key)) {
      if (options.stripRedirectParams) {
        continue;
      }
      cleaned.append(key, sanitizeReturnPath(value, '/'));
      continue;
    }
    cleaned.append(key, value);
  }
  return cleaned;
}

export function stripSensitiveParams(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return '/';
  }

  try {
    const parsed = new URL(trimmed, 'https://tapjob.local');
    if (parsed.origin !== 'https://tapjob.local') {
      return '/';
    }
    const cleaned = stripSensitiveSearchParams(parsed.searchParams, {
      stripRedirectParams: false,
    });
    const search = cleaned.toString();
    const safePath = redactInvitePathname(parsed.pathname);
    return `${safePath}${search.length > 0 ? `?${search}` : ''}`;
  } catch {
    return '/';
  }
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function sanitizeReturnPath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string') {
    return fallback;
  }

  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    hasControlCharacters(trimmed)
  ) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://tapjob.local');
  } catch {
    return fallback;
  }

  if (parsed.origin !== 'https://tapjob.local') {
    return fallback;
  }

  if (!isAllowedInternalPathname(parsed.pathname)) {
    return fallback;
  }

  // Strip sensitive params, nested redirect params, and fragments from return paths.
  const cleaned = stripSensitiveSearchParams(parsed.searchParams, {
    stripRedirectParams: true,
  });

  if (parsed.pathname === '/applications' && cleaned.has('group')) {
    const normalized = applicationsFilterSchema.parse({ group: cleaned.get('group') });
    if (normalized.group === 'all') {
      cleaned.delete('group');
    } else {
      cleaned.set('group', normalized.group);
    }
  }

  if (parsed.pathname === '/openings' && cleaned.has('filter')) {
    const normalized = openingsFilterSchema.parse({ filter: cleaned.get('filter') });
    if (normalized.filter === 'all') {
      cleaned.delete('filter');
    } else {
      cleaned.set('filter', normalized.filter);
    }
  }

  if (parsed.pathname.startsWith('/start/') && cleaned.has('mode')) {
    if (cleaned.get('mode') === 'edit') {
      cleaned.set('mode', 'edit');
    } else {
      cleaned.delete('mode');
    }
  }

  const search = cleaned.toString();
  return `${parsed.pathname}${search.length > 0 ? `?${search}` : ''}`;
}

export function sanitizeUrlForLogging(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return '';
  }

  try {
    const hasOrigin = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed);
    const parsed = new URL(trimmed, 'https://tapjob.local');
    const safePath = redactInvitePathname(parsed.pathname);
    const cleaned = stripSensitiveSearchParams(parsed.searchParams, {
      stripRedirectParams: false,
    });
    const search = cleaned.toString();
    if (hasOrigin) {
      return `${parsed.origin}${safePath}${search.length > 0 ? `?${search}` : ''}`;
    }
    return `${safePath}${search.length > 0 ? `?${search}` : ''}`;
  } catch {
    return '[invalid-url]';
  }
}

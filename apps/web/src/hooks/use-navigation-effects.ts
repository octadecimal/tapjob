import { useRouterState } from '@tanstack/react-router';
import {
  hasSensitiveFragment,
  isInviteConsumptionPath,
  isRedirectParamName,
  isSensitiveParamName,
  sanitizeReturnPath,
} from '@tapjob/shared';
import { useEffect } from 'react';
import { dismissToast } from '../state/ui-store';

/**
 * Strips sensitive query parameters, nested unsafe redirect targets, and
 * sensitive hash fragments from the current browser history entry.
 * Slice 3's invite route can call this explicitly right after consuming
 * a one-time invitation token.
 */
export function clearConsumedAuthSecrets(targetPathname?: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  const currentUrl = new URL(window.location.href);
  let mutated = false;

  for (const key of [...currentUrl.searchParams.keys()]) {
    if (isSensitiveParamName(key)) {
      currentUrl.searchParams.delete(key);
      mutated = true;
    } else if (isRedirectParamName(key)) {
      const original = currentUrl.searchParams.get(key) ?? '';
      const sanitized = sanitizeReturnPath(original, '/');
      if (sanitized !== original) {
        currentUrl.searchParams.set(key, sanitized);
        mutated = true;
      }
    }
  }

  let nextHash = currentUrl.hash;
  if (hasSensitiveFragment(currentUrl.hash)) {
    nextHash = '';
    mutated = true;
  }

  const nextPathname = targetPathname ?? currentUrl.pathname;
  if (nextPathname !== currentUrl.pathname) {
    mutated = true;
  }

  if (mutated) {
    const nextSearch = currentUrl.searchParams.toString();
    const cleaned = `${nextPathname}${nextSearch.length > 0 ? `?${nextSearch}` : ''}${nextHash}`;
    window.history.replaceState(window.history.state, '', cleaned);
  }
}

export function useSanitizeLocationSecrets(): void {
  const href = useRouterState({ select: (state) => state.location.href });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const currentUrl = new URL(window.location.href);
    // Defer clearing invite tokens until Slice 3's invite handler consumes them.
    if (isInviteConsumptionPath(currentUrl.pathname)) {
      return;
    }
    clearConsumedAuthSecrets();
  }, [href]);
}

export function useFocusPageHeading(): void {
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    dismissToast({ navigation: true });
    if (typeof document === 'undefined') {
      return;
    }
    const heading = document.querySelector<HTMLElement>('main h1[tabindex="-1"]');
    heading?.focus({ preventScroll: true });
  }, [pathname]);
}

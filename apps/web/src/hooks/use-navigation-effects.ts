import { useRouterState } from '@tanstack/react-router';
import { isSensitiveParamName } from '@tapjob/shared';
import { useEffect } from 'react';

export function useSanitizeLocationSecrets(): void {
  const href = useRouterState({ select: (state) => state.location.href });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const currentUrl = new URL(window.location.href);
    let mutated = false;
    for (const key of [...currentUrl.searchParams.keys()]) {
      if (isSensitiveParamName(key)) {
        currentUrl.searchParams.delete(key);
        mutated = true;
      }
    }
    if (mutated) {
      const nextSearch = currentUrl.searchParams.toString();
      const cleaned = `${currentUrl.pathname}${nextSearch.length > 0 ? `?${nextSearch}` : ''}${currentUrl.hash}`;
      window.history.replaceState(window.history.state, '', cleaned);
    }
  }, [href]);
}

export function useFocusPageHeading(): void {
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const heading = document.querySelector<HTMLElement>('main h1[tabindex="-1"]');
    heading?.focus({ preventScroll: true });
  }, [pathname]);
}

import { hookstate, useHookstate } from '@hookstate/core';

interface ShellBadgeState {
  readonly needsYouCount: number;
}

const shellBadgeState = hookstate<ShellBadgeState>({
  needsYouCount: 0,
});

export function setNeedsYouBadgeCount(count: number): void {
  shellBadgeState.needsYouCount.set(Math.max(0, Math.trunc(count)));
}

export function useNeedsYouBadgeCount(): number {
  const state = useHookstate(shellBadgeState);
  return state.needsYouCount.get();
}

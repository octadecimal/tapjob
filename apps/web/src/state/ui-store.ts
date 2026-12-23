import { hookstate, useHookstate } from '@hookstate/core';

export interface ToastState {
  readonly message: string | null;
  readonly id: number;
}

export interface ShowToastOptions {
  readonly preserveNextNavigation?: boolean;
}

export interface DismissToastOptions {
  readonly navigation?: boolean;
}

const toastState = hookstate<ToastState>({
  message: null,
  id: 0,
});

let clearTimer: ReturnType<typeof setTimeout> | undefined;
let preserveAcrossNextNav = false;

export function showToast(
  message: string,
  durationMs = 3000,
  options?: ShowToastOptions,
): void {
  if (clearTimer !== undefined) {
    clearTimeout(clearTimer);
  }
  preserveAcrossNextNav = options?.preserveNextNavigation === true;
  const nextId = toastState.id.get() + 1;
  toastState.set({ message, id: nextId });
  clearTimer = setTimeout(() => {
    if (toastState.id.get() === nextId) {
      preserveAcrossNextNav = false;
      toastState.set({ message: null, id: nextId });
    }
  }, durationMs);
}

export function dismissToast(options?: DismissToastOptions): void {
  if (options?.navigation === true && preserveAcrossNextNav) {
    preserveAcrossNextNav = false;
    return;
  }
  preserveAcrossNextNav = false;
  if (clearTimer !== undefined) {
    clearTimeout(clearTimer);
    clearTimer = undefined;
  }
  toastState.message.set(null);
}

export function useToastMessage(): string | null {
  const state = useHookstate(toastState);
  return state.message.get();
}

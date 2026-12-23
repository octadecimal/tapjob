import { hookstate, useHookstate } from '@hookstate/core';

export interface ToastState {
  readonly message: string | null;
  readonly id: number;
}

const toastState = hookstate<ToastState>({
  message: null,
  id: 0,
});

let clearTimer: ReturnType<typeof setTimeout> | undefined;

export function showToast(message: string, durationMs = 3000): void {
  if (clearTimer !== undefined) {
    clearTimeout(clearTimer);
  }
  const nextId = toastState.id.get() + 1;
  toastState.set({ message, id: nextId });
  clearTimer = setTimeout(() => {
    if (toastState.id.get() === nextId) {
      toastState.set({ message: null, id: nextId });
    }
  }, durationMs);
}

export function dismissToast(): void {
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

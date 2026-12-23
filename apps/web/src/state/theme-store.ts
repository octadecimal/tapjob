import { hookstate, useHookstate } from '@hookstate/core';

export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'tapjob.theme';

export const THEME_COLORS = {
  light: '#F6F3FF',
  dark: '#1B1533',
} as const;

export interface ThemeDocumentTarget {
  readonly documentElement: {
    setAttribute(name: string, value: string): void;
  };
  querySelector(selector: string): { setAttribute(name: string, value: string): void } | null;
}

const themeState = hookstate<ThemeMode>('light');

let boundWindow: Window | null = null;

export function parseThemeMode(raw: unknown): ThemeMode {
  return raw === 'dark' ? 'dark' : 'light';
}

function readStoredTheme(): ThemeMode {
  try {
    if (typeof localStorage === 'undefined') {
      return 'light';
    }
    return parseThemeMode(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

function persistTheme(theme: ThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage failures (e.g. private browsing restrictions).
  }
}

export function applyThemeToDocument(theme: ThemeMode, doc?: ThemeDocumentTarget): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (targetDoc === undefined) {
    return;
  }
  targetDoc.documentElement.setAttribute('data-theme', theme);
  const colorSchemeMeta = targetDoc.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta !== null) {
    colorSchemeMeta.setAttribute('content', theme);
  }
  const themeColorMeta = targetDoc.querySelector('meta[name="theme-color"]');
  if (themeColorMeta !== null) {
    themeColorMeta.setAttribute('content', THEME_COLORS[theme]);
  }
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== THEME_STORAGE_KEY) {
    return;
  }
  const next = parseThemeMode(event.key === null ? null : event.newValue);
  themeState.set(next);
  applyThemeToDocument(next);
}

export function initializeTheme(): ThemeMode {
  const theme = readStoredTheme();
  themeState.set(theme);
  applyThemeToDocument(theme);

  if (typeof window !== 'undefined' && boundWindow !== window) {
    window.addEventListener('storage', handleStorageEvent);
    boundWindow = window;
  }

  return theme;
}

export function getTheme(): ThemeMode {
  return themeState.get();
}

export function setTheme(theme: ThemeMode): void {
  const next = parseThemeMode(theme);
  themeState.set(next);
  persistTheme(next);
  applyThemeToDocument(next);
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = themeState.get() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

export function useTheme(): ThemeMode {
  const state = useHookstate(themeState);
  return state.get();
}

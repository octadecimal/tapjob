import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  THEME_COLORS,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getTheme,
  initializeTheme,
  parseThemeMode,
  setTheme,
  toggleTheme,
  type ThemeDocumentTarget,
} from './theme-store';

function createMockStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
  };
}

function createMockDocument(): ThemeDocumentTarget & {
  readonly attributes: Map<string, string>;
  readonly metaAttributes: Map<string, string>;
  readonly themeColorAttributes: Map<string, string>;
} {
  const attributes = new Map<string, string>();
  const metaAttributes = new Map<string, string>([['content', 'light']]);
  const themeColorAttributes = new Map<string, string>([['content', THEME_COLORS.light]]);
  const metaEl = {
    setAttribute: vi.fn((name: string, value: string) => {
      metaAttributes.set(name, value);
    }),
  };
  const themeColorEl = {
    setAttribute: vi.fn((name: string, value: string) => {
      themeColorAttributes.set(name, value);
    }),
  };
  return {
    documentElement: {
      setAttribute: vi.fn((name: string, value: string) => {
        attributes.set(name, value);
      }),
    },
    querySelector: vi.fn((selector: string) => {
      if (selector === 'meta[name="color-scheme"]') {
        return metaEl;
      }
      if (selector === 'meta[name="theme-color"]') {
        return themeColorEl;
      }
      return null;
    }),
    attributes,
    metaAttributes,
    themeColorAttributes,
  };
}

function createMockWindow() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  return {
    addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      let set = listeners.get(type);
      if (set === undefined) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener);
    }),
    dispatchStorage(key: string | null, newValue: string | null) {
      for (const listener of listeners.get('storage') ?? []) {
        listener({ key, newValue });
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe('theme-store', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses valid theme modes and defaults invalid values to light', () => {
    expect(THEME_STORAGE_KEY).toBe('tapjob.theme');
    expect(parseThemeMode('dark')).toBe('dark');
    expect(parseThemeMode('light')).toBe('light');
    expect(parseThemeMode(null)).toBe('light');
    expect(parseThemeMode(undefined)).toBe('light');
    expect(parseThemeMode('')).toBe('light');
    expect(parseThemeMode('system')).toBe('light');
    expect(parseThemeMode('DARK')).toBe('light');
    expect(parseThemeMode(42)).toBe('light');
    expect(parseThemeMode({})).toBe('light');
  });

  it('applies data-theme, meta color-scheme, and meta theme-color to document', () => {
    const doc = createMockDocument();
    applyThemeToDocument('dark', doc);
    expect(doc.attributes.get('data-theme')).toBe('dark');
    expect(doc.metaAttributes.get('content')).toBe('dark');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.dark);

    applyThemeToDocument('light', doc);
    expect(doc.attributes.get('data-theme')).toBe('light');
    expect(doc.metaAttributes.get('content')).toBe('light');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.light);
  });

  it('defaults to light when storage is empty or throws, even in Node SSR', () => {
    expect(initializeTheme()).toBe('light');
    expect(getTheme()).toBe('light');

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    const doc = createMockDocument();
    const win = createMockWindow();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('localStorage', throwingStorage);

    expect(initializeTheme()).toBe('light');
    expect(getTheme()).toBe('light');
    expect(doc.attributes.get('data-theme')).toBe('light');
  });

  it('initializes from localStorage, syncs storage events without duplicate listeners, and toggles', () => {
    const storage = createMockStorage({ [THEME_STORAGE_KEY]: 'dark' });
    const doc = createMockDocument();
    const win = createMockWindow();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('localStorage', storage);

    expect(initializeTheme()).toBe('dark');
    expect(getTheme()).toBe('dark');
    expect(doc.attributes.get('data-theme')).toBe('dark');
    expect(doc.metaAttributes.get('content')).toBe('dark');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.dark);

    // Calling initializeTheme again should not add duplicate storage listeners
    initializeTheme();
    expect(win.listenerCount('storage')).toBe(1);

    // Storage event for unrelated key is ignored
    win.dispatchStorage('other.key', 'light');
    expect(getTheme()).toBe('dark');

    // Storage event for tapjob.theme updates state and document
    win.dispatchStorage(THEME_STORAGE_KEY, 'light');
    expect(getTheme()).toBe('light');
    expect(doc.attributes.get('data-theme')).toBe('light');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.light);

    // Storage event with key === null (localStorage.clear()) resets dark back to light
    setTheme('dark');
    expect(getTheme()).toBe('dark');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.dark);
    win.dispatchStorage(null, null);
    expect(getTheme()).toBe('light');
    expect(doc.attributes.get('data-theme')).toBe('light');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.light);

    // setTheme and toggleTheme persist and update document
    expect(toggleTheme()).toBe('dark');
    expect(getTheme()).toBe('dark');
    expect(storage.setItem).toHaveBeenCalledWith(THEME_STORAGE_KEY, 'dark');
    expect(doc.attributes.get('data-theme')).toBe('dark');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.dark);

    setTheme('light');
    expect(getTheme()).toBe('light');
    expect(storage.setItem).toHaveBeenCalledWith(THEME_STORAGE_KEY, 'light');
    expect(doc.attributes.get('data-theme')).toBe('light');
    expect(doc.themeColorAttributes.get('content')).toBe(THEME_COLORS.light);
  });
});

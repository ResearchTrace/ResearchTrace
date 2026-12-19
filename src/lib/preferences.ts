export type Theme = 'pine' | 'blue-gray' | 'gray-white' | 'dark-blue-gray';

export interface Preferences {
  theme: Theme;
}

export const PREFERENCES_KEY = 'researchtrace.preferences.v1';
export const DEFAULT_THEME: Theme = 'blue-gray';

// Keep these browser chrome colors in sync with the first-paint initializer in index.html.
const THEME_COLORS: Record<Theme, string> = {
  pine: '#17231f',
  'blue-gray': '#f3f6f9',
  'gray-white': '#f4f5f7',
  'dark-blue-gray': '#111923',
};

export function isTheme(value: unknown): value is Theme {
  return value === 'pine' || value === 'blue-gray' || value === 'gray-white' || value === 'dark-blue-gray';
}

function browserStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

export function loadPreferences(storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = browserStorage()): Preferences {
  try {
    const raw = storage?.getItem(PREFERENCES_KEY);
    const value: unknown = raw ? JSON.parse(raw) : undefined;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const theme = (value as Record<string, unknown>).theme;
      if (isTheme(theme)) {
        // 旧默认 pine 统一迁移为新默认 blue-gray，并写回本地存储。
        const normalized = theme === 'pine' ? 'blue-gray' : theme;
        if (normalized !== theme && storage) {
          try { storage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, theme: normalized })); } catch { /* ignore */ }
        }
        return { theme: normalized };
      }
    }
  } catch { /* A restricted browser still supports a theme for the current page. */ }
  return { theme: DEFAULT_THEME };
}

export function savePreferences(preferences: Preferences, storage: Pick<Storage, 'setItem'> | null | undefined = browserStorage()): boolean {
  if (!storage || !isTheme(preferences.theme)) return false;
  try {
    storage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, theme: preferences.theme }));
    return true;
  } catch { return false; }
}

export function applyTheme(theme: Theme, root: HTMLElement | undefined = typeof document === 'undefined' ? undefined : document.documentElement): void {
  if (!root) return;
  const nextTheme = isTheme(theme) ? theme : DEFAULT_THEME;
  root.dataset.theme = nextTheme;
  root.style.colorScheme = nextTheme === 'dark-blue-gray' ? 'dark' : 'light';
  root.ownerDocument?.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[nextTheme]);
}

export function initializePreferences(): Preferences {
  const preferences = loadPreferences();
  applyTheme(preferences.theme);
  return preferences;
}

export type Theme = 'pine' | 'blue-gray';

export interface Preferences {
  theme: Theme;
}

export const PREFERENCES_KEY = 'researchtrace.preferences.v1';
export const DEFAULT_THEME: Theme = 'pine';

export function isTheme(value: unknown): value is Theme {
  return value === 'pine' || value === 'blue-gray';
}

function browserStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage; }
  catch { return undefined; }
}

export function loadPreferences(storage: Pick<Storage, 'getItem'> | null | undefined = browserStorage()): Preferences {
  try {
    const raw = storage?.getItem(PREFERENCES_KEY);
    const value: unknown = raw ? JSON.parse(raw) : undefined;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const theme = (value as Record<string, unknown>).theme;
      if (isTheme(theme)) return { theme };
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
  root.dataset.theme = isTheme(theme) ? theme : DEFAULT_THEME;
}

export function initializePreferences(): Preferences {
  const preferences = loadPreferences();
  applyTheme(preferences.theme);
  return preferences;
}

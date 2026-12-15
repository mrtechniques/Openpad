import { DEFAULT_EDITOR_PREFERENCES, type EditorPreferences, type ThemePreference } from '../../shared/types.ts';

const PREFS_STORAGE_KEY = 'openpad-preferences';
const THEME_STORAGE_KEY = 'openpad-theme';

export function loadEditorPreferences(): EditorPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EDITOR_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<EditorPreferences>;
    return {
      ...DEFAULT_EDITOR_PREFERENCES,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_EDITOR_PREFERENCES };
  }
}

export function saveEditorPreferences(prefs: EditorPreferences): void {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    applyThemePreference(prefs.theme);
  } catch {
    // ignore storage errors
  }
}

export function applyThemePreference(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  try {
    if (theme === 'system') {
      localStorage.removeItem(THEME_STORAGE_KEY);
      const prefersDark =
        window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.classList.toggle('dark', prefersDark);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }
  } catch {
    // ignore
  }
}

/**
 * frontend/src/hooks/useTheme.ts
 * 系统 / 浅色 / 深色三态主题，同步到 WebUI 的 /admin/theme。
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ThemePreference } from '../components/ThemeIcon';

const STORAGE_KEY = 'scp_theme';
const VALID_PREFERENCES: ThemePreference[] = ['auto', 'light', 'dark'];

/** 获取 Gin HTTP 服务的 base URL（由 app.tsx 在 loadAppInfo 后注入）。 */
function getBaseURL(): string {
  return (window as any).__CORE_BASE_URL || 'http://127.0.0.1:8199';
}

function normalizePreference(value: unknown): ThemePreference {
  return VALID_PREFERENCES.indexOf(value as ThemePreference) >= 0 ? value as ThemePreference : 'auto';
}

function getStoredPreference(): ThemePreference {
  try {
    return normalizePreference(localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

function resolveTheme(preference: ThemePreference): 'dark' | 'light' {
  if (preference !== 'auto') return preference;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch { }
  return 'light';
}

async function fetchThemeFromServer(): Promise<ThemePreference> {
  try {
    const response = await fetch(`${getBaseURL()}/admin/theme`);
    if (!response.ok) throw new Error('theme endpoint unavailable');
    const data = await response.json();
    if (data && typeof data.theme === 'string') return normalizePreference(data.theme);
  } catch { }
  return getStoredPreference();
}

function saveThemeToServer(preference: ThemePreference): void {
  fetch(`${getBaseURL()}/admin/theme`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: preference }),
  }).catch(() => { });
}

export function useTheme() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => getStoredPreference());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => resolveTheme(getStoredPreference()));
  const preferenceRef = useRef<ThemePreference>(themePreference);
  const userChangedRef = useRef(false);
  preferenceRef.current = themePreference;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-theme-preference', themePreference);
  }, [theme, themePreference]);

  useEffect(() => {
    let active = true;
    const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

    const applyExternalPreference = (value: unknown) => {
      const next = normalizePreference(value);
      preferenceRef.current = next;
      setThemePreference(next);
      setTheme(resolveTheme(next));
      try { localStorage.setItem(STORAGE_KEY, next); } catch { }
    };

    fetchThemeFromServer().then((preference) => {
      if (!active || userChangedRef.current) return;
      applyExternalPreference(preference);
    });

    const handleSystemChange = () => {
      if (preferenceRef.current === 'auto') setTheme(resolveTheme('auto'));
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      applyExternalPreference(event.newValue || 'auto');
    };
    const handlePreferenceEvent = (event: Event) => {
      const customEvent = event as CustomEvent;
      if (!customEvent.detail) return;
      applyExternalPreference(customEvent.detail);
    };

    if (media && media.addListener) media.addListener(handleSystemChange);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('scp-theme-preference-change', handlePreferenceEvent as EventListener);

    return () => {
      active = false;
      if (media && media.removeListener) media.removeListener(handleSystemChange);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('scp-theme-preference-change', handlePreferenceEvent as EventListener);
    };
  }, []);

  const setPreference = (value: ThemePreference, persist: boolean) => {
    const next = normalizePreference(value);
    userChangedRef.current = persist;
    preferenceRef.current = next;
    setThemePreference(next);
    setTheme(resolveTheme(next));

    try { localStorage.setItem(STORAGE_KEY, next); } catch { }
    if (persist) saveThemeToServer(next);

    try {
      window.dispatchEvent(new CustomEvent('scp-theme-preference-change', { detail: next }));
    } catch { }
  };

  /** 点击循环：系统 → 浅色 → 深色 → 系统。 */
  const toggleTheme = () => {
    const order: ThemePreference[] = ['auto', 'light', 'dark'];
    const index = order.indexOf(preferenceRef.current);
    setPreference(order[(index + 1) % order.length], true);
  };

  const resetTheme = () => setPreference('auto', true);

  /** 供主窗口在确认服务端端口后再次同步；用户已经手动操作时不覆盖选择。 */
  const syncFromServer = () => {
    fetchThemeFromServer().then((preference) => {
      if (!userChangedRef.current) setPreference(preference, false);
    });
  };

  return { theme, themePreference, toggleTheme, resetTheme, syncFromServer };
}

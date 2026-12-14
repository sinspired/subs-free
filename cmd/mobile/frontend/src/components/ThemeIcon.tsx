import { JSX } from 'preact';

export type ThemePreference = 'auto' | 'light' | 'dark';

interface ThemeIconProps {
  preference: ThemePreference | string;
  size?: number;
}

export function normalizeThemePreference(value: any): ThemePreference {
  if (value === 'light' || value === 'dark' || value === 'auto') return value;
  return 'auto';
}

export function resolveTheme(preference: ThemePreference): 'light' | 'dark' {
  if (preference === 'dark' || preference === 'light') return preference;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch (e) { }
  return 'light';
}

export function getThemeTitle(preference: ThemePreference | string, effectiveTheme: string): string {
  const label = preference === 'light' ? '浅色' : preference === 'dark' ? '深色' : '系统';
  const effective = effectiveTheme === 'dark' ? '深色' : '浅色';
  return `当前：${label}主题（${effective}），点击切换`;
}

export function ThemeIcon({ preference, size = 20 }: ThemeIconProps): JSX.Element {
  if (preference === 'light') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="5" />
        <line x1="12" y1="1" x2="12" y2="3" />
        <line x1="12" y1="21" x2="12" y2="23" />
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
        <line x1="1" y1="12" x2="3" y2="12" />
        <line x1="21" y1="12" x2="23" y2="12" />
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
      </svg>
    );
  }

  if (preference === 'dark') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4M8 9h8M8 12h5" />
    </svg>
  );
}

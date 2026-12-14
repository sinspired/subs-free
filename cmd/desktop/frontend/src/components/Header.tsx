import { JSX } from 'preact';
import { Window } from '@wailsio/runtime';
import { getThemeTitle, ThemeIcon } from './ThemeIcon';

interface Props {
  theme: string;
  themePreference: string;
  toggleTheme: () => void;
  onRequestClose: () => void;
}

export function Header({ theme, themePreference, toggleTheme, onRequestClose }: Props): JSX.Element {
  const themeTitle = getThemeTitle(themePreference, theme);

  return (
    <div class="hdr">
      {/* 窗口控制按钮（无边框模式）*/}
      <div class="win-controls">
        <button
          class="wc-btn wc-close"
          onClick={onRequestClose}
          title="关闭"
          aria-label="关闭"
        />
        <button
          class="wc-btn wc-minimize"
          onClick={() => Window.Minimise()}
          title="最小化"
          aria-label="最小化"
        />
        <button
          class="wc-btn wc-maximize"
          onClick={() => Window.ToggleMaximise()}
          title="最大化"
          aria-label="最大化"
        />
      </div>

      {/* Logo */}
      <svg class="logo-icon" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="18" cy="18" r="18" fill="var(--accent)" />
        <path d="M10 18h16M18 10v16" stroke="#fff" stroke-width="2.5" stroke-linecap="round" />
        <circle cx="18" cy="18" r="6" stroke="#fff" stroke-width="2" />
      </svg>

      {/* 文本 */}
      <div class="hdr-text">
        <div class="name">
          Subs Check <span class="pro">Pro⁺</span>
        </div>
        <div class="sub">桌面版</div>
      </div>

      {/* 系统 / 浅色 / 深色主题 */}
      <button class="icon-btn theme-btn" onClick={toggleTheme} title={themeTitle} aria-label={themeTitle}>
        <ThemeIcon preference={themePreference} size={17} />
      </button>
    </div>
  );
}

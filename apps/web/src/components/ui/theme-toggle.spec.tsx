import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setTheme } from '../../state/theme-store';
import { ThemeModeSelector, ThemeToggleButton } from './theme-toggle';

describe('theme-toggle', () => {
  afterEach(() => {
    setTheme('light');
  });

  it('renders ThemeToggleButton for light and dark modes in compact and nav variants', () => {
    setTheme('light');
    const compactLight = renderToStaticMarkup(<ThemeToggleButton />);
    expect(compactLight).toContain('data-testid="theme-toggle"');
    expect(compactLight).toContain('aria-label="Switch to dark mode"');
    expect(compactLight).toContain('Dark mode');
    expect(compactLight).toContain('min-h-[44px]');

    const navLight = renderToStaticMarkup(<ThemeToggleButton variant="nav" />);
    expect(navLight).toContain('min-h-[48px]');
    expect(navLight).toContain('w-full');

    setTheme('dark');
    const compactDark = renderToStaticMarkup(<ThemeToggleButton />);
    expect(compactDark).toContain('aria-label="Switch to light mode"');
    expect(compactDark).toContain('Light mode');
  });

  it('renders ThemeModeSelector with Light and Dark options and aria-pressed state', () => {
    setTheme('light');
    const lightHtml = renderToStaticMarkup(<ThemeModeSelector />);
    expect(lightHtml).toContain('role="group"');
    expect(lightHtml).toContain('aria-label="Color mode"');
    expect(lightHtml).toContain('data-testid="theme-mode-selector"');
    expect(lightHtml).toContain('data-testid="theme-option-light"');
    expect(lightHtml).toContain('data-testid="theme-option-dark"');
    expect(lightHtml).toMatch(/data-testid="theme-option-light"[^>]*aria-pressed="true"/);
    expect(lightHtml).toMatch(/data-testid="theme-option-dark"[^>]*aria-pressed="false"/);

    setTheme('dark');
    const darkHtml = renderToStaticMarkup(<ThemeModeSelector />);
    expect(darkHtml).toMatch(/data-testid="theme-option-light"[^>]*aria-pressed="false"/);
    expect(darkHtml).toMatch(/data-testid="theme-option-dark"[^>]*aria-pressed="true"/);
  });
});

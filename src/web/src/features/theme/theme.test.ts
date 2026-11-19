import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resolveTheme, getStoredTheme, setStoredTheme, type ThemePreference } from './theme';

describe('theme utilities', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(),
      setItem: vi.fn()
    });
  });

  it('resolves explicit light and dark themes regardless of system mode', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('resolves system theme matching prefers-color-scheme', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('persists and loads theme preference from localStorage', () => {
    setStoredTheme('dark');
    expect(localStorage.setItem).toHaveBeenCalledWith('peerdrop-theme', 'dark');

    vi.mocked(localStorage.getItem).mockReturnValue('light');
    expect(getStoredTheme()).toBe('light');
  });

  it('defaults to system when localStorage has no entry or invalid value', () => {
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    expect(getStoredTheme()).toBe('system');

    vi.mocked(localStorage.getItem).mockReturnValue('invalid-val');
    expect(getStoredTheme()).toBe('system');
  });
});

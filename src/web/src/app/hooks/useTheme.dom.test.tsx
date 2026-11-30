import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY } from '../../features/theme/theme';
import { useTheme } from './useTheme';

describe('useTheme (DOM)', () => {
  let darkMatches = false;
  let changeListeners: Array<(e: MediaQueryListEvent) => void> = [];

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.head.innerHTML = '<meta name="theme-color" content="#f8fafc" />';
    darkMatches = false;
    changeListeners = [];

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: darkMatches,
        media: query,
        addEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
          changeListeners.push(listener);
        },
        removeEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
          changeListeners = changeListeners.filter(l => l !== listener);
        }
      }))
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('data-theme');
    localStorage.clear();
  });

  it('cycles theme preference, updates data-theme attribute, meta tag, and persists to localStorage', () => {
    const { result } = renderHook(() => useTheme());

    expect(result.current.themePref).toBe('system');
    expect(result.current.activeTheme).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      '#f8fafc'
    );

    act(() => {
      result.current.cycleTheme();
    });
    expect(result.current.themePref).toBe('dark');
    expect(result.current.activeTheme).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      '#0b1120'
    );
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    act(() => {
      result.current.cycleTheme();
    });
    expect(result.current.themePref).toBe('light');
    expect(result.current.activeTheme).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    act(() => {
      result.current.cycleTheme();
    });
    expect(result.current.themePref).toBe('system');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });

  it('restores stored theme preference and reacts to system color scheme changes', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const stored = renderHook(() => useTheme());
    expect(stored.result.current.themePref).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    stored.unmount();

    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    const system = renderHook(() => useTheme());
    expect(system.result.current.activeTheme).toBe('light');

    act(() => {
      darkMatches = true;
      for (const listener of changeListeners) {
        listener({ matches: true } as MediaQueryListEvent);
      }
    });
    expect(system.result.current.activeTheme).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });
});

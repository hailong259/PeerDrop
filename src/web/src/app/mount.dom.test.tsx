import { act, screen } from '@testing-library/react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useI18n } from '../i18n/I18nContext';
import { LOCALE_LOAD_TIMEOUT_MS, mountApp } from './mount';

const ensureLocaleMock = vi.hoisted(() => vi.fn());
const localeListeners = vi.hoisted(() => new Set<(locale: 'en' | 'vi') => void>());
const activeLocaleState = vi.hoisted(() => ({ current: 'vi' as 'en' | 'vi' }));

vi.mock('./App', () => ({
  default: function MockApp() {
    const { locale, t } = useI18n();
    return (
      <div data-testid="mounted-app" data-locale={locale}>
        {t.pairing.createSession}
      </div>
    );
  }
}));

vi.mock('../i18n', async importOriginal => {
  const actual = await importOriginal<typeof import('../i18n')>();
  return {
    ...actual,
    getLocale: () => activeLocaleState.current,
    ensureLocale: (locale: 'en' | 'vi') => ensureLocaleMock(locale),
    fallbackToDefaultLocale: () => {
      activeLocaleState.current = 'en';
      for (const listener of localeListeners) {
        listener('en');
      }
    },
    setLocale: (next: 'en' | 'vi') => {
      activeLocaleState.current = next;
      for (const listener of localeListeners) {
        listener(next);
      }
    },
    getDictionary: (locale: 'en' | 'vi' = activeLocaleState.current) =>
      actual.getDictionary(locale),
    subscribeLocale: (listener: (locale: 'en' | 'vi') => void) => {
      localeListeners.add(listener);
      return () => {
        localeListeners.delete(listener);
      };
    }
  };
});

describe('mountApp locale bootstrap resilience (DOM)', () => {
  let root: Root | null = null;
  let container: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    localeListeners.clear();
    activeLocaleState.current = 'vi';
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('mounts in English and warns when ensureLocale rejects', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    ensureLocaleMock.mockRejectedValueOnce(new Error('Failed to fetch vi chunk'));

    await act(async () => {
      root = await mountApp(container);
    });

    const mounted = screen.getByTestId('mounted-app');
    expect(mounted).toHaveAttribute('data-locale', 'en');
    expect(mounted).toHaveTextContent('Create Session');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('mounts in English fallback when ensureLocale is slow, then updates once loaded', async () => {
    vi.useFakeTimers();
    let resolveLocale!: () => void;
    ensureLocaleMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveLocale = resolve;
        })
    );

    let mountPromise!: Promise<Root>;
    act(() => {
      mountPromise = mountApp(container);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOCALE_LOAD_TIMEOUT_MS);
      root = await mountPromise;
    });

    const mounted = screen.getByTestId('mounted-app');
    expect(mounted).toHaveAttribute('data-locale', 'en');
    expect(mounted).toHaveTextContent('Create Session');

    await act(async () => {
      resolveLocale();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('mounted-app')).toHaveAttribute('data-locale', 'vi');
    expect(screen.getByTestId('mounted-app')).toHaveTextContent('Tạo phiên');
  });
});

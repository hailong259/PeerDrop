import { Suspense } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nContext';
import { SectionErrorBoundary, SuspenseFallback } from './ErrorBoundary';
import { lazyWithRetry } from './lazyWithRetry';

describe('lazyWithRetry (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('re-invokes the import factory after reset instead of reusing a rejected promise', async () => {
    const user = userEvent.setup();
    let shouldFail = true;
    const factory = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('chunk load failed');
      }
      return { default: () => <div data-testid="loaded-widget">Loaded</div> };
    });

    const LazyWidget = lazyWithRetry(factory);

    render(
      <I18nProvider locale="en">
        <SectionErrorBoundary sectionName="widget">
          <Suspense fallback={<SuspenseFallback />}>
            <LazyWidget />
          </Suspense>
        </SectionErrorBoundary>
      </I18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    const attemptsBeforeReset = factory.mock.calls.length;
    expect(attemptsBeforeReset).toBeGreaterThanOrEqual(1);

    shouldFail = false;
    await user.click(screen.getByRole('button', { name: 'Reload section' }));

    expect(await screen.findByTestId('loaded-widget')).toHaveTextContent('Loaded');
    expect(factory.mock.calls.length).toBeGreaterThan(attemptsBeforeReset);
  });
});

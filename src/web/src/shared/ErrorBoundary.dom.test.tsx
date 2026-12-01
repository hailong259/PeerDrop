import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18nContext';
import { ErrorBoundary, SectionErrorBoundary } from './ErrorBoundary';

function FaultyWidget({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('boom');
  }
  return <div data-testid="recovered-child">Section online</div>;
}

describe('ErrorBoundary (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('isolates section crash without unmounting siblings and recovers on reload', async () => {
    const user = userEvent.setup();

    function Harness() {
      const [broken, setBroken] = useState(true);
      const [siblingCount, setSiblingCount] = useState(0);

      return (
        <div>
          <SectionErrorBoundary sectionName="transfer-workspace" onReset={() => setBroken(false)}>
            <FaultyWidget shouldThrow={broken} />
          </SectionErrorBoundary>
          <section data-testid="sibling-section">
            <span>Sibling active: {siblingCount}</span>
            <button type="button" onClick={() => setSiblingCount(c => c + 1)}>
              Keep alive
            </button>
          </section>
        </div>
      );
    }

    render(
      <I18nProvider locale="en">
        <Harness />
      </I18nProvider>
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('This section could not be displayed')).toBeInTheDocument();
    expect(screen.queryByTestId('recovered-child')).not.toBeInTheDocument();

    // Sibling section remains interactive and preserves its state
    await user.click(screen.getByRole('button', { name: 'Keep alive' }));
    expect(screen.getByText('Sibling active: 1')).toBeInTheDocument();

    // Reload section clears error state and re-mounts the child
    await user.click(screen.getByRole('button', { name: 'Reload section' }));
    expect(screen.getByTestId('recovered-child')).toHaveTextContent('Section online');
    expect(screen.getByText('Sibling active: 1')).toBeInTheDocument();
  });

  it('supports Vietnamese i18n copy and inline variant', () => {
    render(
      <I18nProvider locale="vi">
        <SectionErrorBoundary sectionName="footer-diagnostics" variant="inline">
          <FaultyWidget shouldThrow={true} />
        </SectionErrorBoundary>
      </I18nProvider>
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('error-boundary-inline');
    expect(screen.getByText('Không thể hiển thị phần này')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tải lại phần này' })).toBeInTheDocument();
  });

  it('renders standalone ErrorBoundary fallback even outside I18nProvider', () => {
    render(
      <ErrorBoundary sectionName="app" variant="root">
        <FaultyWidget shouldThrow={true} />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toHaveClass('error-boundary-root');
    expect(screen.getByRole('button', { name: 'Reload section' })).toBeInTheDocument();
  });

  it('throws in dev mode when SectionErrorBoundary uses useI18n outside I18nProvider', async () => {
    const { SectionErrorBoundary } = await import('./ErrorBoundary');
    expect(() =>
      render(
        <SectionErrorBoundary sectionName="missing-provider">
          <span>ok</span>
        </SectionErrorBoundary>
      )
    ).toThrow('useI18n must be used within an I18nProvider.');
  });
});

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18nContext';

export type ErrorBoundaryVariant = 'section' | 'inline' | 'root';

export interface ErrorBoundaryProps {
  children: ReactNode;
  sectionName?: string;
  title?: string;
  description?: string;
  actionLabel?: string;
  reloadPageHint?: string;
  reloadPageLabel?: string;
  variant?: ErrorBoundaryVariant;
  onReset?: () => void;
  onReloadPage?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
  retryCount: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, retryCount: 0 };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', this.props.sectionName ?? 'root', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.props.onReset?.();
    this.setState(prev => ({ error: null, retryCount: prev.retryCount + 1 }));
  };

  private handleReloadPage = (): void => {
    if (this.props.onReloadPage) {
      this.props.onReloadPage();
    } else {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    const variant = this.props.variant ?? 'section';
    const className =
      variant === 'root'
        ? 'error-boundary-fallback error-boundary-root'
        : variant === 'inline'
          ? 'error-boundary-fallback error-boundary-inline'
          : 'error-boundary-fallback';

    const title = this.props.title ?? 'This section could not be displayed';
    const description =
      this.props.description ??
      'An unexpected interface error occurred. Active transfers keep running.';
    const actionLabel = this.props.actionLabel ?? 'Reload section';
    const showReloadPageHint = variant !== 'root' && this.state.retryCount > 0;
    const reloadPageHint =
      this.props.reloadPageHint ?? 'Still could not load this section. Try reloading the page.';
    const reloadPageLabel = this.props.reloadPageLabel ?? 'Reload app';

    return (
      <section className={className} role="alert" data-error-boundary={this.props.sectionName}>
        <h3 className="error-boundary-title">{title}</h3>
        {variant !== 'inline' && <p className="error-boundary-description">{description}</p>}
        {showReloadPageHint && <p className="error-boundary-description">{reloadPageHint}</p>}
        <div className="error-boundary-actions">
          <button type="button" className="btn-secondary" onClick={this.handleReset}>
            {actionLabel}
          </button>
          {showReloadPageHint && (
            <button type="button" className="btn-secondary" onClick={this.handleReloadPage}>
              {reloadPageLabel}
            </button>
          )}
        </div>
      </section>
    );
  }
}

export function SectionErrorBoundary({
  children,
  sectionName,
  variant = 'section',
  onReset
}: {
  children: ReactNode;
  sectionName: string;
  variant?: ErrorBoundaryVariant;
  onReset?: () => void;
}) {
  const { t } = useI18n();
  const isRoot = variant === 'root';

  return (
    <ErrorBoundary
      sectionName={sectionName}
      variant={variant}
      title={isRoot ? t.errorBoundary.rootTitle : t.errorBoundary.sectionTitle}
      description={isRoot ? t.errorBoundary.rootDescription : t.errorBoundary.sectionDescription}
      actionLabel={isRoot ? t.errorBoundary.reloadApp : t.errorBoundary.reloadSection}
      reloadPageHint={t.errorBoundary.reloadPageHint}
      reloadPageLabel={t.errorBoundary.reloadApp}
      onReset={onReset}
    >
      {children}
    </ErrorBoundary>
  );
}

export function SuspenseFallback({ inline = false }: { inline?: boolean }) {
  const { t } = useI18n();
  return (
    <output
      aria-busy="true"
      className={inline ? 'suspense-fallback suspense-fallback-inline' : 'suspense-fallback'}
    >
      {t.common.loading}
    </output>
  );
}

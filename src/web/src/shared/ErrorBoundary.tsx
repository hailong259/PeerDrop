import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18nContext';

export type ErrorBoundaryVariant = 'section' | 'inline' | 'root';

export interface ErrorBoundaryProps {
  children: ReactNode;
  sectionName?: string;
  title?: string;
  description?: string;
  actionLabel?: string;
  variant?: ErrorBoundaryVariant;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', this.props.sectionName ?? 'root', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.props.onReset?.();
    this.setState({ error: null });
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

    return (
      <section className={className} role="alert" data-error-boundary={this.props.sectionName}>
        <h3 className="error-boundary-title">{title}</h3>
        {variant !== 'inline' && <p className="error-boundary-description">{description}</p>}
        <button type="button" className="btn-secondary" onClick={this.handleReset}>
          {actionLabel}
        </button>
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
      onReset={onReset}
    >
      {children}
    </ErrorBoundary>
  );
}

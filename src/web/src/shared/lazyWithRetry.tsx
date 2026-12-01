import { lazy, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';

type PropsOf<T> = T extends (props: infer P extends object) => ReactNode
  ? P
  : Record<string, never>;

type LazyLoader = <T extends (props: never) => ReactNode>(
  factory: () => Promise<{ default: T }>
) => LazyExoticComponent<ComponentType<PropsOf<T>>>;

const typedLazy = lazy as unknown as LazyLoader;

/**
 * Wraps React.lazy so a failed chunk import clears the cached lazy wrapper,
 * allowing ErrorBoundary reset to re-invoke the import factory.
 */
export function lazyWithRetry<T extends (props: never) => ReactNode>(
  factory: () => Promise<{ default: T }>
): (props: PropsOf<T>) => ReactNode {
  let currentLazy: LazyExoticComponent<ComponentType<PropsOf<T>>> | null = null;

  const createLazy = (): LazyExoticComponent<ComponentType<PropsOf<T>>> =>
    typedLazy(() =>
      factory().catch((error: unknown) => {
        currentLazy = null;
        throw error;
      })
    );

  return function RetryableLazy(props: PropsOf<T>) {
    currentLazy ??= createLazy();
    const Component = currentLazy;
    return <Component {...props} />;
  };
}

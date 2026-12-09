import { Suspense, lazy, type ComponentType } from 'react'

/**
 * Code-split a heavy client-only pane (CodeMirror, TipTap, the AI docks).
 * Stands in for `next/dynamic(..., { ssr: false })`: nothing renders until the
 * chunk arrives, then the real component takes over.
 */
export function lazyClient<P extends object>(loader: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const Lazy = lazy(loader) as ComponentType<P>
  return function LazyClient(props: P) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    )
  }
}

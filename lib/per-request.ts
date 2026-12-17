import * as React from 'react'

/**
 * React's per-request memo (`React.cache`) where it exists — the Next server runtime, scoped to ONE server request, so a value can
 * never be shared between two requests (or two people, or two companies). Elsewhere (node jest, where React 18 has no `cache`) it
 * is a plain call with no memo. The one copy of this guard: import it, never re-write it.
 *
 * Memoized functions are keyed on their arguments by identity (primitives by value), so pass ids, not freshly built objects.
 */
export const perRequest: <F extends (...args: never[]) => unknown>(fn: F) => F =
  typeof (React as { cache?: unknown }).cache === 'function' ? (React as unknown as { cache: <F>(fn: F) => F }).cache : (fn) => fn

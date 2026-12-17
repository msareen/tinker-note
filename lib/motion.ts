'use client'

import { useEffect, useRef, type RefObject } from 'react'

/**
 * Motion helpers for animations started from script. The CSS classes in `src/index.css` (`anim-*`)
 * cover elements that animate as they mount; these cover the rest: content that changes in place
 * (a different note in the same editor) and the theme cross-fade. Timings match the CSS tokens.
 */

export const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)'

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Plays a short fade-and-rise on `ref`'s element whenever `key` changes, without remounting it, so
 * an editor keeps its state while the note it shows is swapped. It also plays when the element is
 * replaced by a new one (the view came back after a loading spinner). Skips the first element ever
 * seen: a view that is there when the page loads has nothing to transition from.
 */
export function useSwapAnimation(ref: RefObject<HTMLElement | null>, key: unknown) {
  const previous = useRef<{ key: unknown; el: HTMLElement | null; seen: boolean }>({ key, el: null, seen: false })
  // No dependency list: whether the element was replaced is only known after each commit.
  useEffect(() => {
    const el = ref.current
    const prev = previous.current
    const changed = !Object.is(prev.key, key) || (el !== null && el !== prev.el)
    const firstSight = el !== null && !prev.seen
    previous.current = { key, el, seen: prev.seen || el !== null }
    if (!changed || firstSight || !el) return
    if (typeof el.animate !== 'function' || prefersReducedMotion()) return
    // No fill: the element is left with no transform once the animation ends.
    el.animate(
      [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 180, easing: EASE_OUT },
    )
  })
}

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown }

/**
 * Runs `update` (which must change the DOM synchronously) inside a View Transition, so the page
 * cross-fades from the old look to the new one. Falls back to a plain update where the API is
 * missing or motion is reduced.
 */
export function withViewTransition(update: () => void) {
  const doc = typeof document !== 'undefined' ? (document as ViewTransitionDocument) : null
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    update()
    return
  }
  try {
    doc.startViewTransition(update)
  } catch {
    update()
  }
}

'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { prefersReducedMotion } from '@/lib/motion'

/**
 * Exit animations. React removes an element the moment its condition turns false, so there is
 * nothing left to animate; these keep it a little longer, marked `data-closing`, which the
 * `anim-*` exit rules in `src/index.css` key off. While closing it is also `inert`: it can't take
 * focus or clicks, so a dismissed dialog never swallows the next click or keystroke.
 *
 * Every exit animation in the CSS finishes within EXIT_MS.
 */
export const EXIT_MS = 160

/**
 * `mounted` stays true for EXIT_MS after `show` turns false, with `closing` set meanwhile.
 * Turning `show` back on during that time cancels the exit and bumps `generation`, so a caller
 * that keys on it gets a fresh instance (a dialog reopened mid-exit starts over, autofocus and
 * all, rather than coming back half-closed). With reduced motion there is no exit.
 */
export function usePresence(show: boolean, ms = EXIT_MS): { mounted: boolean; closing: boolean; generation: number } {
  const [mounted, setMounted] = useState(show)
  const [closing, setClosing] = useState(false)
  const [generation, setGeneration] = useState(0)

  // Adjusting state during render (React's documented pattern for state derived from props),
  // so the frame where `show` flips already renders the closing state.
  if (show && (!mounted || closing)) {
    if (closing) setGeneration((g) => g + 1)
    setMounted(true)
    setClosing(false)
  } else if (!show && mounted && !closing) {
    if (prefersReducedMotion()) setMounted(false)
    else setClosing(true)
  }

  useEffect(() => {
    if (!closing) return
    const t = setTimeout(() => {
      setMounted(false)
      setClosing(false)
    }, ms)
    return () => clearTimeout(t)
  }, [closing, ms])

  return { mounted, closing, generation }
}

/** Props that mark an element as closing: spread them on an element that stays in the tree. */
export function closingProps(closing: boolean) {
  return closing ? { 'data-closing': '', inert: true } : {}
}

/**
 * Renders `children` while `show` is true and for EXIT_MS after, inside a `display: contents`
 * wrapper (so layout is unchanged) that carries `data-closing` while it goes. The exit CSS applies
 * to the wrapper's direct `anim-*` children (and a dialog's `anim-pop` panel), not to anything
 * deeper, so an open folder inside a closing sidebar doesn't animate too.
 *
 * Content that can't be built while hidden goes in a function, called only while showing (the last
 * result is shown while closing). With `value` instead of `show`, it shows while `value` is set and
 * the function receives it narrowed: `<Presence value={menu}>{(menu) => <Menu x={menu.x} />}</Presence>`.
 */
export function Presence<T>(
  props:
    | { show: boolean; value?: never; children: ReactNode | (() => ReactNode); ms?: number }
    | { value: T | null | undefined | false; show?: never; children: (value: T) => ReactNode; ms?: number },
) {
  const show = 'value' in props && props.show === undefined ? !!props.value : !!props.show
  const { mounted, closing, generation } = usePresence(show, props.ms)
  const last = useRef<ReactNode>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  if (show) {
    const c = props.children
    last.current = typeof c === 'function' ? (c as (v: T | undefined) => ReactNode)(props.value as T | undefined) : c
  }

  // Focus leaves a closing element now, not when it is removed.
  useEffect(() => {
    if (!closing) return
    const active = document.activeElement
    if (active instanceof HTMLElement && wrapper.current?.contains(active)) active.blur()
  }, [closing])

  if (!mounted) return null
  return (
    <div key={generation} ref={wrapper} style={{ display: 'contents' }} {...closingProps(closing)}>
      {last.current}
    </div>
  )
}

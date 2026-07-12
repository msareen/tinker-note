import { useEffect, useRef } from 'react'

/**
 * Makes the hardware / gesture Back button dismiss in-app overlays (modals, an
 * open note) before it is allowed to exit the installed PWA. Without this, the
 * app shell keeps a single `/editor` history entry, so the very first Back
 * press leaves the app entirely.
 *
 * The hook keeps exactly one extra "guard" history entry alive while
 * `guardActive` is true (i.e. while some overlay is showing). Each Back press
 * pops that guard and calls `onBack`, which should dismiss the single topmost
 * overlay and return `true` if another overlay still remains (so the guard is
 * re-seeded) or `false` once the app is back at its home surface (so the next
 * Back press exits). Overlays dismissed via the UI instead of Back retire the
 * guard through the effect cleanup, keeping the history depth correct.
 *
 * Only active in standalone display mode: in a normal browser tab, Back should
 * keep its usual "previous page" behavior rather than being hijacked.
 */
export function useMobileBackButton(guardActive: boolean, onBack: () => boolean) {
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  useEffect(() => {
    if (!guardActive) return
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      // iOS Safari home-screen apps expose this legacy flag instead.
      (window.navigator as unknown as { standalone?: boolean }).standalone === true
    if (!isStandalone) return

    // Seed a guard entry so the next Back press pops this instead of leaving.
    window.history.pushState({ tinkerBack: true }, '')
    // Set once the guard is consumed by an actual Back press, so cleanup knows
    // not to pop again when the overlay was instead dismissed via the UI.
    let consumedByBack = false

    const onPopState = () => {
      if (onBackRef.current()) {
        // Another overlay remains — re-seed the guard for the next Back press.
        window.history.pushState({ tinkerBack: true }, '')
      } else {
        // Back at the home surface; the guard is spent and `guardActive` will
        // flip false, so let the next Back press exit the app.
        consumedByBack = true
      }
    }

    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
      // Overlay dismissed via the UI (not Back): retire the now-stale guard so
      // the history depth returns to baseline.
      if (!consumedByBack) window.history.back()
    }
  }, [guardActive])
}

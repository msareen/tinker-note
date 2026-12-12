/**
 * Remembers the user's answer to "open a terminal on this computer?" for one page session.
 * Concurrent requests share one question; a "no" is forgotten so the next attempt asks again;
 * `reset()` (any real navigation) forgets a "yes".
 */
export function createConsent(confirm: () => Promise<boolean>) {
  let pending: Promise<boolean> | null = null
  return {
    ask(): Promise<boolean> {
      if (!pending) {
        const p: Promise<boolean> = confirm()
          .catch(() => false)
          .then((ok) => {
            if (!ok && pending === p) pending = null
            return ok
          })
        pending = p
      }
      return pending
    },
    reset() {
      pending = null
    },
  }
}

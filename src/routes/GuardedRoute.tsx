import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { consumeGuardedPath } from '@/src/config'

/**
 * The client half of the server's page guards (`server/pages/guards.ts`).
 *
 * A hard load of `/editor` is already guarded by the server before the shell is
 * served (`window.__TINKER_CONFIG__.guardedPath`), so it renders at once. A
 * *soft* navigation (e.g. login -> /editor, which has to stay in-page to keep
 * the freshly unlocked vault key in memory) never reaches the server, so ask it
 * the same question: where must this account go instead?
 */
export default function GuardedRoute({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [ready, setReady] = useState(() => consumeGuardedPath(pathname))

  useEffect(() => {
    if (ready) return
    let cancelled = false
    fetch(`/api/auth/guard?path=${encodeURIComponent(pathname)}`, { cache: 'no-store', credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<{ redirect: string | null }>) : { redirect: null }))
      .catch(() => ({ redirect: null }))
      .then(({ redirect }) => {
        if (cancelled) return
        if (redirect) navigate(redirect, { replace: true })
        else setReady(true)
      })
    return () => {
      cancelled = true
    }
  }, [ready, pathname, navigate])

  return ready ? <>{children}</> : null
}

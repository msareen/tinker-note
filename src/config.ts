/** Runtime config injected by the server (`server/pages/spa.ts`); sensible fallbacks for dev. */
const injected = typeof window !== 'undefined' ? window.__TINKER_CONFIG__ : undefined

export const appConfig = {
  appName: injected?.appName ?? 'Tinker Note',
  appDescription: injected?.appDescription ?? 'Markdown notes reader and editor',
  loginTagline: injected?.loginTagline ?? 'Private markdown notes',
  blogTitle: injected?.blogTitle ?? 'Blog',
}

/** The path the server already guarded on this page load (consumed once). */
let guardedPath: string | undefined = injected?.guardedPath
export function consumeGuardedPath(pathname: string): boolean {
  if (guardedPath === pathname) {
    guardedPath = undefined
    return true
  }
  guardedPath = undefined
  return false
}

import { createHash } from 'node:crypto'
import { getAppOrigin } from '@/lib/appUrl'
import { isViteDev } from './pages/assets'
import { THEME_INIT_SCRIPT } from './pages/shell'

/**
 * Baseline response headers for every response (feature/security-hardening,
 * S-04 / decision H6). One middleware, no per-route switch: a switch that can
 * turn headers off tends to get left off.
 *
 *   - every response: nosniff, a strict referrer policy, a permissions policy
 *     (no camera/geolocation; the microphone only for this origin, for voice
 *     notes), COOP same-origin, and HSTS when the app origin is https
 *   - every response: `frame-ancestors 'none'` + `X-Frame-Options: DENY`
 *   - server-rendered public pages (`/discover`, `/blog/*`, `/share/*`): an
 *     *enforced* strict CSP. Its only inline script is the theme init, allowed
 *     by hash; everything else is `'self'`
 *   - the SPA shell: a **report-only** CSP (what Vite, the service worker and
 *     Mermaid need was measured against this before enforcing it)
 *
 * A route that sets its own `Content-Security-Policy` (attachments use
 * `sandbox; default-src 'none'`) keeps it.
 */

const THEME_INIT_HASH = `'sha256-${createHash('sha256').update(THEME_INIT_SCRIPT).digest('base64')}'`

const COMMON_DIRECTIVES = [
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
]

/** Public pages: no inline script but the hashed theme init. Inline *style* stays (the shell and Mermaid's SVG use it). */
export const PUBLIC_PAGE_CSP = [
  "default-src 'self'",
  `script-src 'self' ${THEME_INIT_HASH}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  ...COMMON_DIRECTIVES,
].join('; ')

/**
 * The app itself: inline config + theme scripts, WebAssembly (Argon2id), blob
 * workers/images (decrypted attachments), same-origin API. Report-only until a
 * clean run says it is safe to enforce (see feature/security-hardening/phase-3).
 */
export const SPA_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  ...COMMON_DIRECTIVES,
].join('; ')

const PERMISSIONS_POLICY = 'camera=(), geolocation=(), microphone=(self), payment=(), usb=()'

function isPublicPage(pathname: string): boolean {
  return pathname === '/discover' || pathname.startsWith('/blog/') || pathname.startsWith('/share/')
}

/**
 * The pages a web connector's OAuth popup passes through: the consent page, and
 * sign-in on the way to it. `same-origin` COOP would move the popup into a new
 * browsing-context group the moment it loads one of these, so when it finally
 * reaches the client's callback page `window.opener` is null and the code can't
 * be handed back. Clickjacking protection (`frame-ancestors`) is unaffected.
 * (Google's own sign-in page sets its own COOP; password sign-in is the path we
 * control.)
 */
export function isOAuthPopupPage(url: URL): boolean {
  if (url.pathname === '/oauth/authorize') return true
  return url.pathname === '/login' && (url.searchParams.get('callbackUrl') ?? '').startsWith('/oauth/authorize')
}

export function securityHeaders(request: Request, response: Response): Headers {
  const headers = new Headers(response.headers)
  const set = (name: string, value: string) => headers.set(name, value)
  const setIfAbsent = (name: string, value: string) => {
    if (!headers.has(name)) headers.set(name, value)
  }

  set('X-Content-Type-Options', 'nosniff')
  set('Referrer-Policy', 'strict-origin-when-cross-origin')
  set('Permissions-Policy', PERMISSIONS_POLICY)
  const url = new URL(request.url)
  const pathname = url.pathname
  set('Cross-Origin-Opener-Policy', isOAuthPopupPage(url) ? 'unsafe-none' : 'same-origin')
  set('X-Frame-Options', 'DENY')

  if (getAppOrigin(request).startsWith('https://')) {
    set('Strict-Transport-Security', 'max-age=31536000')
  }

  const isHtml = (headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')

  if (isHtml && !isViteDev()) {
    if (isPublicPage(pathname)) {
      setIfAbsent('Content-Security-Policy', PUBLIC_PAGE_CSP)
    } else {
      // Enforce only the part that cannot break the app; report the rest.
      setIfAbsent('Content-Security-Policy', "frame-ancestors 'none'")
      setIfAbsent('Content-Security-Policy-Report-Only', SPA_CSP_REPORT_ONLY)
    }
  } else {
    setIfAbsent('Content-Security-Policy', "frame-ancestors 'none'")
  }
  return headers
}

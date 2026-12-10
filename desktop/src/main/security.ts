import { isAppUrl } from '../shared/ipc'

/**
 * Served as a header on every `app://` response. The renderer needs `blob:`
 * (decrypted attachments, the sandboxed HTML frame) and `data:` images, inline
 * styles (Tailwind/CodeMirror), WebAssembly (Argon2id), and its own origin for
 * everything else. No remote script, frame or connection is possible: the
 * server is reached through the main process, which answers on `app://` itself.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "frame-src blob: data: about:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export type NavigationDecision = { action: 'allow' } | { action: 'external'; url: string } | { action: 'deny' }

/** What to do with an in-window navigation or a `window.open`. */
export function decideNavigation(url: string): NavigationDecision {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { action: 'deny' }
  }
  if (isAppUrl(url)) return { action: 'allow' }
  if (u.protocol === 'https:') return { action: 'external', url: u.toString() }
  return { action: 'deny' }
}

/** Only these need to work (voice notes, copy/paste); everything else is refused. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'media'])
export function isPermissionAllowed(permission: string, requestingUrl: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission) && isAppUrl(requestingUrl)
}

/** Webview, remote module, new windows with node integration: none of it is ever turned on. */
export const WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: true,
} as const

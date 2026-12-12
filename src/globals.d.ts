/** Injected by Vite's `define` from package.json. */
declare const __APP_VERSION__: string

interface Window {
  /** Runtime config the server injects into index.html (replaces server-component props). */
  __TINKER_CONFIG__?: {
    appName: string
    appDescription: string
    loginTagline: string
    blogTitle: string
    /** Set when the server already ran the page guard for this exact path on first load. */
    guardedPath?: string
  }
}

/**
 * Stylesheets are imported for their side effect (Vite bundles them). TypeScript 7 checks such imports
 * and needs to be told these are modules; the desktop project includes this file too.
 */
declare module '*.css'

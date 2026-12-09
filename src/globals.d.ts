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

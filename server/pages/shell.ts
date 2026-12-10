import { getCustomization } from '@/lib/customization'

/**
 * The inline script `app/layout.tsx` ran before first paint: apply the saved
 * theme class so there is no flash of the wrong theme.
 */
export const THEME_INIT_SCRIPT =
  "(function(){try{var t=localStorage.getItem('theme');if(t==='sepia'||t==='high-contrast'||t==='obsidian'){document.documentElement.classList.add(t);}else if(t==='dark'||((!t||t==='system')&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark');}}catch(e){}})();"

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export interface HeadMeta {
  title: string
  description?: string
  /** Extra tags, already escaped. */
  extra?: string[]
}

/** The `<head>` markup every page shares (what Next's layout + metadata produced). */
export function headMarkup(meta: HeadMeta): string {
  return [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
    `<title>${escapeHtml(meta.title)}</title>`,
    meta.description ? `<meta name="description" content="${escapeHtml(meta.description)}">` : '',
    '<link rel="manifest" href="/manifest.json">',
    '<link rel="apple-touch-icon" href="/icons/192x192.png">',
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141119">',
    '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f3f1f8">',
    ...(meta.extra ?? []),
    `<script>${THEME_INIT_SCRIPT}</script>`,
  ]
    .filter(Boolean)
    .join('')
}

export function appName(): string {
  return getCustomization().appName
}

export function htmlDocument(opts: {
  head: string
  body: string
  /** Scripts appended to the end of <body>. */
  scripts?: string
}): string {
  return `<!DOCTYPE html><html lang="en"><head>${opts.head}</head><body>${opts.body}${opts.scripts ?? ''}</body></html>`
}

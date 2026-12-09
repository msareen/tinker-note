import fs from 'node:fs'
import path from 'node:path'

/** Where the production build puts the browser bundle (Vite `outDir`). */
export const DIST_DIR = path.join(process.cwd(), 'dist')

/** `bun run dev` sets this: assets come from the Vite dev server, not `dist/`. */
export function isViteDev(): boolean {
  return process.env.TINKER_VITE_DEV === '1'
}

interface ManifestChunk {
  file: string
  css?: string[]
  imports?: string[]
  isEntry?: boolean
}

let manifestCache: Record<string, ManifestChunk> | null = null

function readManifest(): Record<string, ManifestChunk> {
  if (manifestCache) return manifestCache
  const file = path.join(DIST_DIR, '.vite', 'manifest.json')
  manifestCache = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, ManifestChunk>
  return manifestCache
}

let warned = false
function warnOnce(message: string) {
  if (warned) return
  warned = true
  console.warn(`[assets] ${message}`)
}

/** Test hook. */
export function resetAssetCaches(): void {
  manifestCache = null
}

const DEV_PREAMBLE =
  '<script type="module">import RefreshRuntime from "/@react-refresh";RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>(type)=>type;window.__vite_plugin_react_preamble_installed__=true</script>' +
  '<script type="module" src="/@vite/client"></script>'

/**
 * `<link>`/`<script>` tags for one Vite entry (e.g. `src/public/entry.tsx`).
 * Production reads the build manifest, so the hashed names are always current.
 */
export function entryTags(entry: string): { head: string; body: string } {
  if (isViteDev()) {
    return { head: DEV_PREAMBLE, body: `<script type="module" src="/${entry}"></script>` }
  }
  let manifest: Record<string, ManifestChunk>
  try {
    manifest = readManifest()
  } catch {
    // No build on disk (e.g. unit tests): the HTML is still complete without the enhancement script.
    warnOnce(`no Vite manifest at ${path.join(DIST_DIR, '.vite', 'manifest.json')} (run \`bun run build\`)`)
    return { head: '', body: '' }
  }
  const chunk = manifest[entry]
  if (!chunk) {
    warnOnce(`Vite manifest has no entry "${entry}"`)
    return { head: '', body: '' }
  }

  const css = new Set<string>()
  const preload = new Set<string>()
  const visit = (c: ManifestChunk, seen = new Set<ManifestChunk>()) => {
    if (seen.has(c)) return
    seen.add(c)
    for (const f of c.css ?? []) css.add(f)
    for (const key of c.imports ?? []) {
      const dep = manifest[key]
      if (dep) {
        preload.add(dep.file)
        visit(dep, seen)
      }
    }
  }
  visit(chunk)

  const head = [
    ...[...css].map((f) => `<link rel="stylesheet" href="/${f}">`),
    ...[...preload].map((f) => `<link rel="modulepreload" href="/${f}">`),
  ].join('')
  return { head, body: `<script type="module" src="/${chunk.file}"></script>` }
}

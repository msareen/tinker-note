import fs from 'node:fs'
import path from 'node:path'
import { isNotePath } from '../../../../lib/fileTypes'

const OPENABLE_EXTRA = new Set(['.markdown', '.mdown', '.txt'])

export function isOpenableFile(p: string): boolean {
  const ext = path.extname(p).toLowerCase()
  return isNotePath(p) || OPENABLE_EXTRA.has(ext)
}

/**
 * The files/folders the OS asked us to open, out of a command line. A Windows
 * double-click and `tinker-note some.md` both arrive as `argv`; flags and the
 * executable itself (and, unpackaged, the app directory) are skipped. Only
 * paths that exist and are an openable note or a folder are returned.
 */
export function extractOpenPaths(argv: string[], cwd: string, opts: { packaged: boolean; appPath?: string }): string[] {
  const args = argv.slice(opts.packaged ? 1 : 2)
  const out: string[] = []
  for (const a of args) {
    if (!a || a.startsWith('-') || a.startsWith('--')) continue
    const abs = path.resolve(cwd, a)
    // Unpackaged, Electron's own app directory also shows up on the command line.
    if (opts.appPath && path.resolve(opts.appPath).toLowerCase() === abs.toLowerCase()) continue
    try {
      const st = fs.statSync(abs)
      if (st.isDirectory() || (st.isFile() && isOpenableFile(abs))) out.push(abs)
    } catch {
      /* not a path: ignore */
    }
  }
  return out
}

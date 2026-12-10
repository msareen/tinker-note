import fs from 'node:fs'
import path from 'node:path'
import { isInside, isUncPath } from './pathSafety'

export type Grant = { kind: 'dir' | 'file'; real: string }

/**
 * Canonical location of an existing path. Off Windows the native `realpath(3)` is used: it also fixes the case
 * on macOS's case-insensitive volumes and resolves `/var` → `/private/var`. (On Windows the JS version is kept;
 * the native one can return `\\?\`-prefixed forms.)
 */
const realpath = (p: string): string => (process.platform === 'win32' ? fs.realpathSync(p) : fs.realpathSync.native(p))

/**
 * What the renderer may touch. A path becomes usable only after the user
 * picked it (a dialog, the OS "open with", a drop) and is stored by its
 * canonical, symlink-resolved location. Every file operation checks the
 * *real* path of its target against this list, so a symlink inside a granted
 * folder that points elsewhere is not a way out.
 */
export class Grants {
  private list: Grant[] = []

  /** Grants an existing file or folder. Throws if it does not exist or is a UNC path. */
  add(p: string): Grant {
    if (isUncPath(p)) throw new Error('Network (UNC) paths are not supported')
    const real = realpath(p)
    if (isUncPath(real)) throw new Error('Network (UNC) paths are not supported')
    const kind = fs.statSync(real).isDirectory() ? 'dir' : 'file'
    const existing = this.list.find((g) => g.kind === kind && g.real === real)
    if (existing) return existing
    const g: Grant = { kind, real }
    this.list.push(g)
    return g
  }

  clear(): void {
    this.list = []
  }

  all(): Grant[] {
    return [...this.list]
  }

  /** Real location of `target` even if it does not exist yet: the deepest existing ancestor, resolved, plus the rest. */
  static realTarget(target: string): string {
    let existing = path.resolve(target)
    const rest: string[] = []
    for (;;) {
      try {
        const real = realpath(existing)
        return path.join(real, ...rest.reverse())
      } catch {
        const parent = path.dirname(existing)
        if (parent === existing) return path.resolve(target)
        rest.push(path.basename(existing))
        existing = parent
      }
    }
  }

  /** Whether the real location of `target` is inside a granted folder, or is exactly a granted file. */
  allows(target: string): boolean {
    if (isUncPath(target)) return false
    const real = Grants.realTarget(target)
    if (isUncPath(real)) return false
    return this.list.some((g) => (g.kind === 'dir' ? isInside(g.real, real) : isInside(g.real, real) && path.relative(g.real, real) === ''))
  }
}

import path from 'node:path'
import chokidar, { type FSWatcher } from 'chokidar'

/**
 * Watches the open location for changes made outside the app (another editor,
 * git, a sync client). Events are batched, so a `git checkout` is one callback,
 * and the app's own atomic saves (temp file + rename) are filtered by name.
 */
export function watchLocation(root: string, onlyFile: string | undefined, notify: (changed: string[]) => void): () => void {
  const target = onlyFile ? path.join(root, onlyFile) : root
  const pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    timer = null
    const list = [...pending]
    pending.clear()
    if (list.length) notify(list)
  }
  const w: FSWatcher = chokidar.watch(target, {
    ignoreInitial: true,
    followSymlinks: false,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
    ignored: (p: string) => {
      const base = path.basename(p)
      return base.startsWith('.') && p !== target
    },
  })
  const on = (p: string) => {
    const rel = onlyFile ? onlyFile : path.relative(root, p).split(path.sep).join('/')
    pending.add(rel)
    timer ??= setTimeout(flush, 150)
  }
  w.on('add', on).on('change', on).on('unlink', on).on('addDir', on).on('unlinkDir', on)
  return () => {
    if (timer) clearTimeout(timer)
    void w.close()
  }
}

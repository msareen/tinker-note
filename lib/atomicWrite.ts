import fs from 'fs/promises'

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * Writes `data` to `target` atomically: a unique temp file, then a rename into
 * place, so a concurrent reader sees either the old file or the new one, never
 * a truncated one.
 *
 * On Windows a rename over a file that another request has open fails with
 * EPERM/EACCES/EBUSY for a moment, so it is retried briefly (the same approach
 * as graceful-fs). On Linux and macOS the rename is atomic and never retried.
 */
export async function atomicWriteFile(target: string, data: string): Promise<void> {
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.writeFile(tmp, data, 'utf-8')
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, target)
        return
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? ''
        if (process.platform !== 'win32' || !RETRYABLE.has(code) || attempt >= 40) throw err
        await new Promise((r) => setTimeout(r, Math.min(5 * (attempt + 1), 50)))
      }
    }
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

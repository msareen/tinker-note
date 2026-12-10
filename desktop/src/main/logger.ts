import fs from 'node:fs'
import path from 'node:path'

const MAX_BYTES = 512 * 1024
const KEEP = 3

/** Things that must never reach a log line, even by accident. */
const SECRETS: [RegExp, string][] = [
  [/tnk_[A-Za-z0-9_-]+/g, 'tnk_[redacted]'],
  [/(authorization|set-cookie|cookie)(\s*[:=]\s*)[^\r\n]+/gi, '$1$2[redacted]'],
  [/(session-token=)[^;\s]+/gi, '$1[redacted]'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]'],
]
export function scrub(message: string): string {
  return SECRETS.reduce((m, [re, to]) => m.replace(re, to), message)
}

/** Size-rotated log in `userData/logs`. Callers pass messages, never note text or credentials. */
export class Logger {
  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true })
  }
  private file() {
    return path.join(this.dir, 'main.log')
  }
  private rotate() {
    try {
      if (fs.statSync(this.file()).size < MAX_BYTES) return
    } catch {
      return
    }
    for (let i = KEEP - 1; i >= 1; i--) {
      const from = `${this.file()}.${i}`
      if (fs.existsSync(from)) fs.renameSync(from, `${this.file()}.${i + 1}`)
    }
    fs.renameSync(this.file(), `${this.file()}.1`)
    try {
      fs.unlinkSync(`${this.file()}.${KEEP + 1}`)
    } catch {
      /* nothing beyond KEEP */
    }
  }
  write(level: 'info' | 'warn' | 'error', message: string) {
    try {
      this.rotate()
      fs.appendFileSync(this.file(), `${new Date().toISOString()} ${level} ${scrub(message)}\n`)
    } catch {
      /* logging must never take the app down */
    }
  }
  info(m: string) { this.write('info', m) }
  warn(m: string) { this.write('warn', m) }
  error(m: string) { this.write('error', m) }
}

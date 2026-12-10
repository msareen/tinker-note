/**
 * A minimal cookie jar for the main-process proxy. The renderer talks to
 * `app://tinker/api/...`; the main process forwards to the real server and
 * owns the session cookie, so the renderer never needs CORS or a cookie for a
 * foreign origin. Persisting it (encrypted with `safeStorage`) is Phase 9.
 */
export class CookieJar {
  private cookies = new Map<string, { value: string; expires?: number }>()

  /** Applies every `Set-Cookie` of a response (an empty value or past expiry deletes the cookie). */
  store(setCookieHeaders: string[], now = Date.now()): void {
    for (const raw of setCookieHeaders) {
      const parts = raw.split(';').map((p) => p.trim())
      const [pair, ...attrs] = parts
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq)
      const value = pair.slice(eq + 1)
      let expires: number | undefined
      for (const a of attrs) {
        const [k, v = ''] = a.split('=')
        const key = k.toLowerCase()
        if (key === 'max-age') {
          const n = Number(v)
          if (Number.isFinite(n)) expires = now + n * 1000
        } else if (key === 'expires' && expires === undefined) {
          const t = Date.parse(v)
          if (!Number.isNaN(t)) expires = t
        }
      }
      if (value === '' || (expires !== undefined && expires <= now)) this.cookies.delete(name)
      else this.cookies.set(name, { value, expires })
    }
  }

  header(now = Date.now()): string {
    const out: string[] = []
    for (const [name, c] of this.cookies) {
      if (c.expires !== undefined && c.expires <= now) this.cookies.delete(name)
      else out.push(`${name}=${c.value}`)
    }
    return out.join('; ')
  }

  has(name: string): boolean {
    return this.cookies.has(name)
  }

  clear(): void {
    this.cookies.clear()
  }

  serialize(): string {
    return JSON.stringify([...this.cookies])
  }

  static deserialize(json: string): CookieJar {
    const jar = new CookieJar()
    try {
      const arr = JSON.parse(json) as [string, { value: string; expires?: number }][]
      for (const [k, v] of arr) if (typeof k === 'string' && typeof v?.value === 'string') jar.cookies.set(k, v)
    } catch {
      /* a corrupt jar is an empty jar: the user signs in again */
    }
    return jar
  }
}

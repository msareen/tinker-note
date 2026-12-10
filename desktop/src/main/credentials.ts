import fs from 'node:fs'
import path from 'node:path'
import { CookieJar } from './cookieJar'

/** The OS-keychain-backed cipher (`safeStorage`) or a stand-in for tests. */
export interface Cipher {
  available(): boolean
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

interface Stored {
  v: 1
  /** The server this credential belongs to. */
  serverUrl: string
  /** The packed `tnk_…` credential from the browser login. */
  token?: string
  /** Session cookies from the in-app password sign-in. */
  jar?: string
}

/**
 * Holds the desktop app's secrets: the API credential and any session cookie.
 * They are written only when the OS can encrypt them (Windows DPAPI, macOS
 * Keychain, libsecret); otherwise they live in memory for this run, so a
 * machine without a keychain never gets a plaintext secret on disk. The
 * renderer never sees either one.
 */
export class CredentialStore {
  private data: Stored = { v: 1, serverUrl: '' }
  /** Replaced once on load (before anything holds it); mutated in place afterwards. */
  jar = new CookieJar()

  constructor(
    private file: string,
    private cipher: Cipher,
  ) {
    this.load()
  }

  /** True when secrets survive a restart. */
  get persistent(): boolean {
    return this.cipher.available()
  }

  private load() {
    if (!this.cipher.available()) return
    try {
      const parsed = JSON.parse(this.cipher.decrypt(fs.readFileSync(this.file))) as Stored
      if (parsed?.v === 1 && typeof parsed.serverUrl === 'string') {
        this.data = parsed
        if (parsed.jar) this.jar = CookieJar.deserialize(parsed.jar)
      }
    } catch {
      /* missing, tampered or from another machine/user: start signed out */
    }
  }

  private save() {
    if (!this.cipher.available()) return
    const body: Stored = { ...this.data, jar: this.jar.header() ? this.jar.serialize() : undefined }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, this.cipher.encrypt(JSON.stringify(body)))
    fs.renameSync(tmp, this.file)
  }

  token(forServer: string): string | null {
    return this.data.token && this.data.serverUrl === forServer ? this.data.token : null
  }

  setToken(serverUrl: string, token: string) {
    this.data = { ...this.data, serverUrl, token }
    this.save()
  }

  clearToken() {
    this.data = { ...this.data, token: undefined }
    this.save()
  }

  /** Call after the jar changed (a sign-in or sign-out through the proxy). */
  persistJar() {
    this.save()
  }

  /** Forget everything (the server changed, or the user signed out everywhere). */
  clearAll() {
    this.data = { v: 1, serverUrl: '' }
    this.jar.clear()
    try {
      fs.unlinkSync(this.file)
    } catch {
      /* nothing stored */
    }
  }
}

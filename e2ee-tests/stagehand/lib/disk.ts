/** Direct on-disk reads: "written on disk" in the gherkins means bypassing the app. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { VAULT_ROOT } from './config.ts'

export function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

export const isEnvelope = (text: string) => /^---\ntnk:/.test(text)

export class VaultDisk {
  constructor(readonly dir: string) {}
  path(rel: string) { return join(this.dir, rel) }
  exists(rel: string) { return existsSync(this.path(rel)) }
  read(rel: string) { return readFileSync(this.path(rel), 'utf8') }
  readJson<T = any>(rel: string): T { return JSON.parse(this.read(rel)) as T }
  list() { return walk(this.dir).map((f) => f.slice(this.dir.length + 1).replace(/\\/g, '/')) }
  vault() { return this.exists('.vault.json') ? this.readJson('.vault.json') : null }
}

export const organizerFile = (name: string) => join(VAULT_ROOT, name)

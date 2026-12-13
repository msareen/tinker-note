/**
 * `bun run audit:vault` — read-only exposure check for S-01
 * (feature/security-hardening/phase-0-verify-and-harness.md).
 *
 * Before the fix, a signed-in user could write the server's hidden files
 * through `/api/files` and plant file names in `.recycle/.recycle.json` and
 * `.media.json` that the server later joined into paths. This script looks for
 * the traces, in every vault under `ORGANIZER_DIR`:
 *
 *   1. recycle / media index entries whose file name contains a path separator,
 *      `..`, a drive letter or is absolute (the planted-name primitive);
 *   2. hidden files or folders at the top of a vault that the server itself
 *      doesn't create;
 *   3. activity-log entries (`.audit.json`) showing a note write whose path
 *      starts with a dot, or a refused-path record.
 *
 * It prints counts and paths only — never file content — and changes nothing.
 * Findings are reported, not repaired: they may be evidence.
 *
 *   ORGANIZER_DIR=/path/to/notes bun run audit:vault
 *   bun run audit:vault --dir /path/to/notes
 *
 * Exit code 0 = nothing found, 1 = findings, 2 = could not run.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { isSafeStoredName, isValidUserPath } from '@/lib/fileSystem'

/** Hidden entries the server creates inside a user vault. Anything else is suspicious. */
const SERVER_OWNED = new Set([
  '.recycle',
  '.media',
  '.media.json',
  '.vault.json',
  '.vault-tombstone.json',
  '.app-state.json',
  '.blog.json',
  '.published',
  '.shared',
  '.shares.json',
  '.audit.json',
  '.plugin-data',
  '.sync-track', // written by the CLI's `sync` into the *local* folder, tolerated here
  '.DS_Store',
  '.git',
])

interface Finding {
  vault: string
  kind: string
  detail: string
}

async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'))
  } catch {
    return undefined
  }
}

async function auditVault(name: string, dir: string): Promise<Finding[]> {
  const out: Finding[] = []

  const recycle = (await readJson(path.join(dir, '.recycle', '.recycle.json'))) as { entries?: Record<string, unknown>[] } | undefined
  for (const [i, e] of (Array.isArray(recycle?.entries) ? recycle!.entries! : []).entries()) {
    for (const field of ['fileRecycleName', 'fileName'] as const) {
      if (!isSafeStoredName(e?.[field])) out.push({ vault: name, kind: 'recycle-name', detail: `entry ${i}: ${field}=${JSON.stringify(e?.[field])}` })
    }
    if (typeof e?.fileLocation !== 'string' || !isValidUserPath(e.fileLocation)) {
      out.push({ vault: name, kind: 'recycle-location', detail: `entry ${i}: fileLocation=${JSON.stringify(e?.fileLocation)}` })
    }
  }

  const media = (await readJson(path.join(dir, '.media.json'))) as { entries?: Record<string, unknown>[] } | undefined
  for (const [i, e] of (Array.isArray(media?.entries) ? media!.entries! : []).entries()) {
    if (!isSafeStoredName(e?.filename)) out.push({ vault: name, kind: 'media-name', detail: `entry ${i}: filename=${JSON.stringify(e?.filename)}` })
  }

  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && !SERVER_OWNED.has(entry.name)) {
      out.push({ vault: name, kind: 'unknown-hidden', detail: `${entry.isDirectory() ? 'folder' : 'file'} ${entry.name}` })
    }
  }

  const audit = (await readJson(path.join(dir, '.audit.json'))) as { action?: string; path?: string; toPath?: string; ts?: string; via?: string }[] | undefined
  for (const a of Array.isArray(audit) ? audit : []) {
    const hidden = (p?: string) => typeof p === 'string' && p.split(/[\\/]/).some((s) => s.startsWith('.') || s === '..')
    const writes = ['create', 'update', 'delete', 'rename', 'copy', 'folder-create', 'folder-delete'].includes(a.action ?? '')
    if (writes && (hidden(a.path) || hidden(a.toPath))) {
      out.push({ vault: name, kind: 'audit-hidden-write', detail: `${a.ts} ${a.action} ${a.path}${a.toPath ? ` -> ${a.toPath}` : ''} via ${a.via}` })
    }
    if (a.action === 'rejected-path') out.push({ vault: name, kind: 'audit-rejected', detail: `${a.ts} ${a.path}` })
  }

  return out
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const i = args.indexOf('--dir')
  const root = path.resolve((i >= 0 ? args[i + 1] : undefined) ?? process.env.ORGANIZER_DIR ?? '')
  if (!root || root === path.resolve('')) {
    console.error('Set ORGANIZER_DIR or pass --dir <path>.')
    return 2
  }
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (err) {
    console.error(`Cannot read ${root}: ${(err as Error).message}`)
    return 2
  }

  const findings: Finding[] = []
  let vaults = 0
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    vaults++
    findings.push(...(await auditVault(e.name, path.join(root, e.name))))
  }

  console.log(`Checked ${vaults} vault(s) under ${root}`)
  if (findings.length === 0) {
    console.log('Nothing suspicious found.')
    return 0
  }
  for (const f of findings) console.log(`[${f.kind}] ${f.vault}: ${f.detail}`)
  console.log(`\n${findings.length} finding(s). Nothing was changed. Review each; if a name above escapes the vault, treat the vault owner's account as hostile and rotate NEXTAUTH_SECRET.`)
  return 1
}

process.exit(await main())

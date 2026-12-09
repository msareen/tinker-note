/**
 * `bun run server-key <generate|update|status>` — the server key behind
 * server-managed vaults (`lib/serverVault.ts`).
 *
 *   generate   Prints a fresh master seed (stdout) and, on stderr, the commands to
 *              run next for this environment (OS, shell profile, pm2). Nothing is
 *              saved or restarted, so `$(bun run server-key generate 2>/dev/null)` works.
 *   update     Generates a seed AND applies it: saves SERVER_VAULT_KEY in the OS
 *              environment (setx on Windows, a block in the shell profile
 *              elsewhere; --local writes ./.env.local instead) and restarts the
 *              pm2 app (`tinker-note`) if one is running, so server-managed mode
 *              switches on. Refuses when a key is already set (replacing it would
 *              lock the server out of every server-managed vault) unless --force.
 *              Flags: --local, --no-restart, --force.
 *
 *   Keep the seed outside ORGANIZER_DIR and note backups: anyone holding both it
 *   and the notes folder can read every server-managed vault.
 *   status     How many server-managed vaults use each server key id. During a
 *              key rotation (new seed in SERVER_VAULT_KEY, old one in
 *              SERVER_VAULT_KEY_PREVIOUS as "<kid>:<seed>"), each vault moves to
 *              the new key the next time the server unlocks it; remove the old
 *              variable once nothing is left on it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { getUserDataDir, readUsers } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { generateServerSeed, serverSeeds } from '@/lib/serverVault'

async function status(): Promise<number> {
  const seeds = serverSeeds()
  const current = seeds[0]?.kid
  console.log(current ? `Current server key id: ${current}` : 'SERVER_VAULT_KEY is not set.')
  if (seeds[1]) console.log(`Previous server key id: ${seeds[1].kid}`)

  const counts = new Map<string, number>()
  let zeroKnowledge = 0
  let none = 0
  for (const user of await readUsers()) {
    let vault
    try {
      vault = await readVault(await getUserDataDir(user.email))
    } catch {
      continue
    }
    if (!vault) {
      none++
      continue
    }
    if (vault.access !== 'server-managed' || !vault.wraps.server) {
      zeroKnowledge++
      continue
    }
    const kid = vault.wraps.server.keyId ?? '(none)'
    counts.set(kid, (counts.get(kid) ?? 0) + 1)
  }

  console.log('\nServer-managed vaults by server key id:')
  if (counts.size === 0) console.log('  (none)')
  for (const [kid, n] of counts) {
    const note = kid === current ? 'current' : seeds.some((s) => s.kid === kid) ? 'previous — moves on next unlock' : 'UNKNOWN — this server cannot open these'
    console.log(`  ${kid}: ${n}  (${note})`)
  }
  console.log(`\nEnd-to-end vaults: ${zeroKnowledge}   No vault: ${none}`)
  return 0
}

const PM2_APP = 'tinker-note'
const MARK_START = '# >>> tinker-note SERVER_VAULT_KEY (scripts/server-key.ts) >>>'
const MARK_END = '# <<< tinker-note SERVER_VAULT_KEY (scripts/server-key.ts) <<<'

/** Set `SERVER_VAULT_KEY=<seed>` in `.env.local`, replacing an existing line or appending one. */
function saveToEnvFile(file: string, seed: string): void {
  const line = `SERVER_VAULT_KEY=${seed}`
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const next = /^SERVER_VAULT_KEY=.*$/m.test(text)
    ? text.replace(/^SERVER_VAULT_KEY=.*$/m, line)
    : text.replace(/\s*$/, text ? '\n' : '') + line + '\n'
  fs.writeFileSync(file, next, { encoding: 'utf8', mode: 0o600 })
}

function unixProfile(): string {
  const home = os.homedir()
  if ((process.env.SHELL || '').includes('zsh')) return path.join(home, '.zshrc')
  const bashProfile = path.join(home, '.bash_profile')
  return fs.existsSync(bashProfile) ? bashProfile : path.join(home, '.bashrc')
}

/** Persist at the OS level (same mechanism as `bun run setup` global scope). Returns where it went. */
function saveGlobally(seed: string): string {
  if (process.platform === 'win32') {
    const r = spawnSync('setx', ['SERVER_VAULT_KEY', seed], { stdio: 'ignore' })
    if (r.status !== 0) throw new Error(`setx failed (exit ${r.status})`)
    return 'Windows user environment variables (new terminals only)'
  }
  const profile = unixProfile()
  let text = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8') : ''
  const start = text.indexOf(MARK_START)
  const end = text.indexOf(MARK_END)
  if (start !== -1 && end !== -1) text = text.slice(0, start) + text.slice(end + MARK_END.length)
  text = text.replace(/\s*$/, '\n') + `\n${MARK_START}\nexport SERVER_VAULT_KEY="${seed}"\n${MARK_END}\n`
  fs.writeFileSync(profile, text, 'utf8')
  return `${profile} (open a new terminal or "source" it)`
}

function pm2(args: string[], seed?: string) {
  return spawnSync('pm2', args, {
    stdio: 'pipe',
    shell: process.platform === 'win32',
    // `--update-env` copies THIS process's env into the app; the new key isn't in the
    // parent shell yet when it was only just written to a profile, so hand it over here.
    env: seed ? { ...process.env, SERVER_VAULT_KEY: seed } : process.env,
  })
}

/** Print a seed, then what to run next — worded for this OS and for whether pm2 is running the app. */
function generate(): number {
  const seed = generateServerSeed()
  console.log(seed)
  const win = process.platform === 'win32'
  const hint = (line: string) => console.error(line)
  hint('\nNothing was saved. To apply this key, pick one:')
  hint('\n  One step (saves it and restarts for you):')
  hint('    bun run server-key update      # makes its own new key; ignore the one above')
  hint('\n  By hand, using the key above:')
  if (win) {
    hint(`    setx SERVER_VAULT_KEY ${seed}`)
  } else {
    hint(`    echo 'export SERVER_VAULT_KEY="${seed}"' >> ${unixProfile()}`)
  }
  if (pm2(['describe', PM2_APP]).status === 0) {
    hint(
      win
        ? `    $env:SERVER_VAULT_KEY='${seed}'; pm2 restart ${PM2_APP} --update-env; pm2 save`
        : `    SERVER_VAULT_KEY=${seed} pm2 restart ${PM2_APP} --update-env && pm2 save`,
    )
  } else {
    hint('    then restart the app from a new terminal (bun run start, or your process manager)')
  }
  if (process.env.SERVER_VAULT_KEY) {
    hint('\n  A key is already set here. Replacing it locks out every server-managed vault; to rotate, move the')
    hint('  old one to SERVER_VAULT_KEY_PREVIOUS as "<kid>:<seed>" and give the new one a new SERVER_VAULT_KEY_ID.')
  }
  hint('\nKeep the key outside ORGANIZER_DIR and its backups.')
  return 0
}

function update(flags: Set<string>): number {
  const seed = generateServerSeed()
  if (process.env.SERVER_VAULT_KEY && !flags.has('--force')) {
    console.error(
      'SERVER_VAULT_KEY is already set. Replacing it would leave every server-managed vault unreadable.\n' +
        'To rotate properly, put the old key in SERVER_VAULT_KEY_PREVIOUS as "<kid>:<seed>"; to override anyway, pass --force.',
    )
    return 1
  }
  let where: string
  if (flags.has('--local')) {
    const file = path.join(process.cwd(), '.env.local')
    saveToEnvFile(file, seed)
    where = file
  } else {
    where = saveGlobally(seed)
  }
  console.log(`Saved SERVER_VAULT_KEY to ${where}`)
  console.log(`\nBack this up somewhere safe — losing it locks the server out (users keep their passwords):\n\n  ${seed}\n`)

  if (flags.has('--no-restart')) {
    console.log('Restart the app to pick it up.')
  } else if (pm2(['describe', PM2_APP]).status === 0) {
    const r = pm2(['restart', PM2_APP, '--update-env'], seed)
    if (r.status === 0) {
      pm2(['save'])
      console.log(`Restarted pm2 app "${PM2_APP}". Server-managed mode is now available.`)
    } else console.error(`Could not restart "${PM2_APP}" — run: pm2 restart ${PM2_APP} --update-env`)
  } else {
    console.log('No pm2 app found — restart the dev/prod server (from a new terminal) to pick it up.')
  }
  return 0
}

async function main(): Promise<number> {
  const cmd = process.argv[2]
  if (cmd === 'generate') {
    return generate()
  }
  if (cmd === 'update') {
    return update(new Set(process.argv.slice(3)))
  }
  if (cmd === 'status') {
    if (!process.env.ORGANIZER_DIR) {
      console.error('ORGANIZER_DIR is not set (put it in .env.local or the environment).')
      return 2
    }
    return status()
  }
  console.error('Usage: bun run server-key <generate|update [--local|--force|--no-restart]|status>')
  return 2
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)

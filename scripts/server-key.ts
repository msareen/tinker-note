/**
 * `bun run server-key <generate|status>` — the server key behind
 * server-managed vaults (`lib/serverVault.ts`).
 *
 *   generate   Print a fresh master seed for SERVER_VAULT_KEY. Store it outside
 *              ORGANIZER_DIR and outside note backups: anyone holding both it
 *              and the notes folder can read every server-managed vault.
 *   status     How many server-managed vaults use each server key id. During a
 *              key rotation (new seed in SERVER_VAULT_KEY, old one in
 *              SERVER_VAULT_KEY_PREVIOUS as "<kid>:<seed>"), each vault moves to
 *              the new key the next time the server unlocks it; remove the old
 *              variable once nothing is left on it.
 */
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

async function main(): Promise<number> {
  const cmd = process.argv[2]
  if (cmd === 'generate') {
    console.log(generateServerSeed())
    return 0
  }
  if (cmd === 'status') {
    if (!process.env.ORGANIZER_DIR) {
      console.error('ORGANIZER_DIR is not set (put it in .env.local or the environment).')
      return 2
    }
    return status()
  }
  console.error('Usage: bun run server-key <generate|status>')
  return 2
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)

/**
 * `bun run loadtest:setup --dir <scratch-dir> [--users 4] [--folders 10] [--notes 30]`
 *
 * Creates a throwaway vault to load-test against: N approved users, each with
 * `folders × notes` plaintext notes and one Ed25519 API key. Writes the keys
 * (private keys included) to `<dir>/.loadtest-creds.json` for `bench.mjs`.
 *
 * Safety: the target directory is passed with `--dir` on purpose, never taken
 * from `ORGANIZER_DIR` (a real vault's path can be exported in your shell
 * profile). It refuses any directory that is not empty unless a previous run
 * of this script created it (a `.loadtest-vault` marker), so it cannot write
 * users or keys into a real vault.
 *
 * Then start the server against it, never against a real vault:
 *   env ORGANIZER_DIR=<scratch-dir> NODE_ENV=production bun run start --port 3097
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MARKER = '.loadtest-vault'

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function fail(message: string): never {
  console.error(`loadtest:setup: ${message}`)
  process.exit(2)
}

const dirArg = arg('dir')
if (!dirArg) fail('--dir <scratch-dir> is required (it is deliberately not read from ORGANIZER_DIR)')
const root = path.resolve(dirArg)
const userCount = Number(arg('users', '4'))
const folderCount = Number(arg('folders', '10'))
const noteCount = Number(arg('notes', '30'))
for (const [name, n] of [['users', userCount], ['folders', folderCount], ['notes', noteCount]] as const) {
  if (!Number.isInteger(n) || n < 1 || n > 1000) fail(`--${name} must be a whole number from 1 to 1000`)
}

fs.mkdirSync(root, { recursive: true })
const existing = fs.readdirSync(root)
if (existing.length > 0 && !existing.includes(MARKER)) {
  fail(`${root} is not empty and was not created by this script — refusing to write into it`)
}
// Start clean on a re-run.
for (const entry of existing) fs.rmSync(path.join(root, entry), { recursive: true, force: true })
fs.writeFileSync(path.join(root, MARKER), 'created by scripts/loadtest/setup.ts; safe to delete\n')

// The app libraries read ORGANIZER_DIR when called, so set it before using them.
process.env.ORGANIZER_DIR = root
const { writeUsers } = await import('@/lib/fileSystem')
const { addApiKey } = await import('@/lib/apiKeyStore')

const users = Array.from({ length: userCount }, (_, i) => ({
  email: `load${i}@loadtest.invalid`,
  folderName: `load${i}`,
  approval: 'approved' as const,
  name: `Load ${i}`,
}))
await writeUsers(users)

// Every note contains "roadmap" (so a search for it matches all notes) and a
// unique heading "Note <folder>-<n>" (so a search for one heading matches one).
const paragraph = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Meeting notes about the quarterly budget review and roadmap. '
const keys: { email: string; keyId: string; privateKey: string }[] = []
for (const user of users) {
  const dir = path.join(root, user.folderName)
  for (let f = 0; f < folderCount; f++) {
    fs.mkdirSync(path.join(dir, `folder${f}`), { recursive: true })
    for (let n = 0; n < noteCount; n++) {
      const body = `---\ndate: '2026-12-01T00:00:00.000Z'\nsource: web\n---\n\n# Note ${f}-${n}\n\n${paragraph.repeat(16)}\n`
      fs.writeFileSync(path.join(dir, `folder${f}`, `note${n}.md`), body)
    }
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const keyId = crypto.randomUUID()
  await addApiKey(user.email, {
    id: keyId,
    label: 'loadtest',
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    createdAt: new Date().toISOString(),
    expiresAt: null,
  })
  keys.push({ email: user.email, keyId, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })
}

const credsFile = path.join(root, '.loadtest-creds.json')
fs.writeFileSync(credsFile, JSON.stringify({ folders: folderCount, notes: noteCount, keys }), { mode: 0o600 })
console.log(`Created ${userCount} users × ${folderCount * noteCount} notes in ${root}`)
console.log(`Credentials: ${credsFile}`)
console.log(`Next: env ORGANIZER_DIR="${root}" NODE_ENV=production bun run start --port 3097`)

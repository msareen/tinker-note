/**
 * `bun run reset-password <email>` — admin reset for a forgotten password on a
 * **server-managed** email/password account.
 *
 * Prints a one-time link (valid 24 h) for you to pass on. The user opens it and
 * chooses a new password; their browser re-wraps the vault key under it, so
 * neither you nor the server ever sees the new password. The token travels in
 * the link's `#fragment`, which browsers don't send to the server, so it
 * doesn't end up in access logs.
 *
 * Refuses for an end-to-end (zero-knowledge) vault: only the user's recovery key
 * can reset that, by design — a reset here would orphan every encrypted note.
 *
 * Reads `ORGANIZER_DIR` and `NEXTAUTH_URL` from the environment (Bun loads
 * `.env.local` automatically). It only adds an entry to `.password-resets.json`;
 * it never writes `.auth.json` or `.vault.json`, so it is safe to run while the
 * server is up.
 */
import { getUserByEmail, getUserDataDir } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { issueResetToken } from '@/lib/passwordResetTokens'

async function main(): Promise<number> {
  const email = (process.argv[2] ?? '').trim().toLowerCase()
  if (!email || email.startsWith('-')) {
    console.error('Usage: bun run reset-password <email>')
    return 2
  }
  if (!process.env.ORGANIZER_DIR) {
    console.error('ORGANIZER_DIR is not set (put it in .env.local or the environment).')
    return 2
  }

  const user = await getUserByEmail(email)
  if (!user) {
    console.error(`No account for ${email}.`)
    return 1
  }
  const vault = await readVault(await getUserDataDir(email))
  if (!vault) {
    console.error(`${email} has no vault. This reset is only for server-managed vaults.`)
    return 1
  }
  if (vault.kekSource !== 'login-password') {
    console.error(`${email} signs in with Google; there is no app password to reset.`)
    return 1
  }
  if (vault.access !== 'server-managed') {
    console.error(
      `${email}'s vault is end-to-end encrypted. Only the user's recovery key can reset it ` +
        '(on the login page: "Forgot password?"). A reset here would make every note unreadable.',
    )
    return 1
  }
  if (!process.env.SERVER_VAULT_KEY) {
    console.error('SERVER_VAULT_KEY is not set in this environment; the server could not open the vault for the reset.')
    return 1
  }

  const { token, expiresAt } = await issueResetToken(email)
  const base = (process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '')
  const link = `${base}/reset#email=${encodeURIComponent(email)}&token=${token}`
  console.log(`Reset link for ${email} (valid until ${expiresAt}, works once):\n\n  ${link}\n`)
  console.log('Send it to the user over a channel you trust. Running this again replaces the link.')
  return 0
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)

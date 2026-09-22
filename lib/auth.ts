import type { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import CredentialsProvider from 'next-auth/providers/credentials'
import { getServerSession } from 'next-auth'
import { getUserByEmail } from '@/lib/fileSystem'
import { verifyAndTrack } from '@/lib/authStore'

/**
 * Absolute URL for a redirect returned from the `signIn` callback.
 *
 * next-auth hands a `signIn` callback's string return straight back as the
 * response's `url` (`next-auth/core/routes/callback.js` — `redirect: isAllowed`)
 * without making it absolute, unlike its own error redirects. The browser-side
 * `signIn(..., { redirect: false })` then runs `new URL(data.url)` with no base
 * (`next-auth/react/index.js`), which throws `Invalid URL` on a relative path
 * and surfaces as an unhandledRejection rather than a readable error. So every
 * redirect returned from that callback has to be absolute.
 */
function authRedirect(path: string): string {
  const base = (process.env.NEXTAUTH_URL ?? '').replace(/\/+$/, '')
  return `${base}${path}`
}

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
    // Email/password accounts. `authProof` — never the Vault Password itself
    // — is an HKDF output the client derives; see
    // `lib/crypto/keyring.ts#deriveLoginCredential` and CLAUDE.md's
    // zero-knowledge design notes for why the server verifying this can't
    // let it derive the key that decrypts the vault.
    CredentialsProvider({
      name: 'Password',
      credentials: {
        email: { label: 'Email', type: 'email' },
        authProof: { label: 'authProof', type: 'text' },
      },
      async authorize(credentials) {
        const email = credentials?.email?.trim().toLowerCase()
        const authProof = credentials?.authProof
        if (!email || !authProof) return null

        const result = await verifyAndTrack(email, authProof)
        if (!result.ok) return null

        const user = await getUserByEmail(email)
        if (!user) return null // authProof matched but the account entry is gone — treat as no such user

        return { id: email, email, name: user.name ?? null }
      },
    }),
  ],
  session: { strategy: 'jwt' },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      // Credentials: authorize() already returned a real user object with no
      // OAuth `profile`. Google: `profile.email` is what's populated.
      const email = (account?.provider === 'credentials' ? user?.email : profile?.email)?.toLowerCase()
      if (!email) return false

      try {
        const dbUser = await getUserByEmail(email)

        // New user — allow JWT issuance so they can complete signup form.
        // (Not reachable for credentials: authorize() already required an
        // existing .auth.json record, which registration always creates
        // alongside the .users.json entry in the same call.)
        if (!dbUser) return true

        if (dbUser.approval === 'approved') return true
        if (dbUser.approval === 'pending') return authRedirect('/login?error=PendingApproval')
        if (dbUser.approval === 'rejected') return authRedirect('/login?error=Rejected')

        return authRedirect('/login?error=AccessDenied')
      } catch (err) {
        return authRedirect('/login?error=AccessDenied')
      }
    },
    jwt({ token, user, profile }) {
      const email = user?.email ?? profile?.email
      const name = user?.name ?? profile?.name
      if (email) token.email = email
      if (name) token.name = name
      // Recomputed on every request (not just sign-in) so ADMIN_EMAIL changes
      // apply to existing JWTs.
      const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase()
      token.isAdmin = !!adminEmail && token.email?.toLowerCase() === adminEmail
      return token
    },
    session({ session, token }) {
      if (token.email && session.user) {
        session.user.email = token.email as string
      }
      if (token.name && session.user) {
        session.user.name = token.name as string
      }
      if (session.user) {
        session.user.isAdmin = token.isAdmin === true
      }
      return session
    },
  },
}

export function getSession() {
  return getServerSession(authOptions)
}

import type { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import { getServerSession } from 'next-auth'
import { getUserByEmail } from '@/lib/fileSystem'

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  ],
  session: { strategy: 'jwt' },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  callbacks: {
    async signIn({ profile }) {
      const email = profile?.email?.toLowerCase()
      if (!email) return false

      try {
        const user = await getUserByEmail(email)

        // New user — allow JWT issuance so they can complete signup form.
        if (!user) return true

        if (user.approval === 'approved') return true
        if (user.approval === 'pending') return '/login?error=PendingApproval'
        if (user.approval === 'rejected') return '/login?error=Rejected'

        return '/login?error=AccessDenied'
      } catch (err) {
        return '/login?error=AccessDenied'
      }
    },
    jwt({ token, profile }) {
      if (profile?.email) {
        token.email = profile.email
      }
      if (profile?.name) {
        token.name = profile.name
      }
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

import type { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import { getServerSession } from 'next-auth'
import { readUsers } from '@/lib/fileSystem'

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
        const users = await readUsers()
        const isAllowed = users.some((u) => u.email?.toLowerCase() === email)

        if (!isAllowed) {
          return '/login?error=AccessDenied'
        }
        return true
      } catch (err) {
        return '/login?error=AccessDenied'
      }
    },
    jwt({ token, profile }) {
      if (profile?.email) {
        token.email = profile.email
      }
      return token
    },
    session({ session, token }) {
      if (token.email && session.user) {
        session.user.email = token.email as string
      }
      return session
    },
  },
}

export function getSession() {
  return getServerSession(authOptions)
}

import type { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import { getServerSession } from 'next-auth'

const allowedUsers = (process.env.ALLOWED_USERS ?? '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean)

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
    signIn({ profile }) {
      const email = profile?.email?.toLowerCase()
      if (!email || !allowedUsers.includes(email)) {
        return false
      }
      return true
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

/** The signed-in user as the app sees it (what `GET /api/auth/session` returns). */
export interface Session {
  user?: {
    name?: string | null
    email?: string | null
    image?: string | null
    /** True when the signed-in email matches ADMIN_EMAIL. Recomputed on every read. */
    isAdmin?: boolean
  }
  expires: string
}

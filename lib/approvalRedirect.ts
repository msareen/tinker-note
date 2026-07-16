import { getUserByEmail } from '@/lib/fileSystem'

/**
 * Where a signed-in user must be sent if they aren't an approved member yet.
 * Returns null for approved users (proceed to the app). Mirrors the gating in
 * /signup/complete and /pending so every entry point routes consistently:
 * no .users.json entry → finish sign-up; pending → wait page; anything else
 * (rejected/unknown) → login with an error.
 */
export async function approvalRedirectFor(email: string): Promise<string | null> {
  const user = await getUserByEmail(email)
  if (!user) return '/signup/complete'
  if (user.approval === 'approved') return null
  if (user.approval === 'pending') return '/pending'
  return '/login?error=Rejected'
}

'use client'

import { signOut } from '@/lib/authClient'

export default function PendingClient({ email }: { email: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-6">
      <div className="anim-pop w-full max-w-[400px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl overflow-hidden text-center shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
        <div className="h-1 w-full bg-gradient-to-r from-[#7c5cf5] via-[#4f8bf9] to-[#f5a623]" />
        <div className="px-7 py-7">
        <h1 className="text-[20px] font-bold mb-2">Pending approval</h1>
        <p className="text-xs text-[var(--muted)] mb-5">{email}</p>

        <p className="text-sm text-[var(--fg)] leading-relaxed mb-6">
          Your account is awaiting admin approval. You&apos;ll be able to sign in once approved.
        </p>

        <button
          onClick={() => signOut({ callbackUrl: '/login' })}
          className="w-full py-2 px-3 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-xs"
        >
          Sign out
        </button>
        </div>
      </div>
    </div>
  )
}

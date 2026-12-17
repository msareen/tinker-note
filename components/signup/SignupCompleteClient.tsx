'use client'

import { useState } from 'react'
import { useNavigate } from 'react-router'
import { signOut } from '@/lib/authClient'

const FOLDER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

function suggestFolderName(email: string): string {
  const local = email.split('@')[0] ?? ''
  return local
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'user'
}

export default function SignupCompleteClient({ email, name }: { email: string; name: string }) {
  const navigate = useNavigate()
  const [folderName, setFolderName] = useState(suggestFolderName(email))
  const [telegramId, setTelegramId] = useState('')
  const [telegramDisplayName, setTelegramDisplayName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!FOLDER_NAME_PATTERN.test(folderName)) {
      setError('Folder name must be 2–32 chars, lowercase letters/digits/dashes, and not start or end with a dash.')
      return
    }

    setSubmitting(true)
    try {
      const res = await fetch('/api/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderName,
          telegramId: telegramId.trim() || undefined,
          telegramDisplayName: telegramDisplayName.trim() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Sign-up failed')
        return
      }
      navigate('/pending')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-6">
      <div className="anim-pop w-full max-w-[440px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.25)]">
        <div className="h-1 w-full bg-gradient-to-r from-[#7c5cf5] via-[#4f8bf9] to-[#f5a623]" />
        <div className="px-7 py-7">
        <h1 className="text-[20px] font-bold mb-1 text-center">Complete your sign-up</h1>
        <p className="text-xs text-[var(--muted)] mb-5 text-center">A few details before submitting for approval</p>

        <div className="mb-4 text-xs">
          <div className="text-[var(--muted)] mb-1">Signed in as</div>
          <div className="font-medium">{name || email}</div>
          <div className="text-[var(--muted)]">{email}</div>
        </div>

        {error && (
          <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs">
            {error}
          </div>
        )}

        <form onSubmit={submit} className="space-y-4 text-sm">
          <div>
            <label className="block text-xs text-[var(--icon-muted)] mb-1">
              Folder name <span className="text-danger">*</span>
            </label>
            <input
              type="text"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value.toLowerCase())}
              required
              autoFocus
              className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-sm px-2 py-1.5"
            />
            <p className="text-[11px] text-[var(--muted)] mt-1">
              Lowercase letters, digits, and dashes. Used as your vault directory name.
            </p>
          </div>

          <div>
            <label className="block text-xs text-[var(--icon-muted)] mb-1">Telegram ID (optional)</label>
            <input
              type="text"
              value={telegramId}
              onChange={(e) => setTelegramId(e.target.value)}
              className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-sm px-2 py-1.5"
            />
          </div>

          <div>
            <label className="block text-xs text-[var(--icon-muted)] mb-1">Telegram display name (optional)</label>
            <input
              type="text"
              value={telegramDisplayName}
              onChange={(e) => setTelegramDisplayName(e.target.value)}
              className="w-full bg-[var(--bg)] border border-[var(--border)] rounded-sm px-2 py-1.5"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: '/login' })}
              className="flex-1 py-2 px-3 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 py-2 px-3 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold disabled:opacity-50"
            >
              {submitting ? 'Submitting…' : 'Submit for approval'}
            </button>
          </div>
        </form>
        </div>
      </div>
    </div>
  )
}

'use client'

import { useEffect, useState } from 'react'
import { useSession } from '@/lib/authClient'
import type { UserEntry, ApprovalState } from '@/lib/fileSystem'

type View = 'badge' | 'modal'

export default function UserManagement() {
  const { data: session } = useSession()
  const isAdmin = session?.user?.isAdmin === true
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [users, setUsers] = useState<UserEntry[]>([])
  const [adminEmail, setAdminEmail] = useState<string | null>(null)
  const [view, setView] = useState<View>('badge')
  const [busyEmail, setBusyEmail] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    const res = await fetch('/api/admin/users', { cache: 'no-store' })
    if (res.status === 403 || res.status === 401) {
      setAllowed(false)
      return
    }
    if (!res.ok) {
      setError('Failed to load users')
      return
    }
    const data = (await res.json()) as { users: UserEntry[]; adminEmail: string | null }
    setAllowed(true)
    setUsers(data.users)
    setAdminEmail(data.adminEmail)
  }

  // Only the admin ever hits the endpoint; the server still enforces this
  // independently via requireAdmin().
  useEffect(() => {
    if (isAdmin) load()
  }, [isAdmin])

  if (!isAdmin || allowed === null || allowed === false) return null

  const pending = users.filter((u) => u.approval === 'pending')

  const act = async (email: string, action: 'approve' | 'reject') => {
    setBusyEmail(email)
    setError(null)
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Action failed')
        return
      }
      setUsers(data.users)
    } finally {
      setBusyEmail(null)
    }
  }

  if (view === 'badge') {
    return (
      <div className="mb-3 pt-3 border-t border-[var(--border)]">
        <label className="block text-[var(--icon-muted)] mb-1">User management</label>
        <button
          onClick={() => setView('modal')}
          className="w-full text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
        >
          <span>Manage users</span>
          <span className="flex items-center gap-2">
            {pending.length > 0 && (
              <span className="bg-warning/30 text-warning rounded-full px-2 py-0.5 text-[10px]">
                {pending.length} pending
              </span>
            )}
            <span className="text-[var(--icon-muted)]">→</span>
          </span>
        </button>
      </div>
    )
  }

  return (
    <div className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4" onClick={() => setView('badge')}>
      <div
        className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col text-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[var(--border)]">
          <h3 className="font-semibold">User management</h3>
          <button
            onClick={() => setView('badge')}
            className="text-[var(--icon-muted)] hover:text-[var(--fg)] text-xs"
          >
            Close
          </button>
        </div>

        <div className="overflow-y-auto p-4 space-y-6">
          {error && (
            <div className="p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs">
              {error}
            </div>
          )}

          <section>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2">
              Pending approvals ({pending.length})
            </h4>
            {pending.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">No pending users.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[var(--muted)] border-b border-[var(--border)]">
                      <th className="py-2 pr-2">Email</th>
                      <th className="py-2 pr-2">Name</th>
                      <th className="py-2 pr-2">Folder</th>
                      <th className="py-2 pr-2">Telegram</th>
                      <th className="py-2 pr-2">Registered</th>
                      <th className="py-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {pending.map((u) => (
                      <tr key={u.email} className="border-b border-[var(--border)]">
                        <td className="py-2 pr-2">{u.email}</td>
                        <td className="py-2 pr-2">{u.name ?? u.telegramFirstName ?? ''}</td>
                        <td className="py-2 pr-2 font-mono">{u.folderName}</td>
                        <td className="py-2 pr-2">{u.telegramId ?? ''}</td>
                        <td className="py-2 pr-2 text-[var(--muted)]">
                          {u.registeredAt ? new Date(u.registeredAt).toLocaleString() : ''}
                        </td>
                        <td className="py-2 text-right">
                          <button
                            onClick={() => act(u.email, 'approve')}
                            disabled={busyEmail === u.email}
                            className="px-2 py-1 mr-1 rounded-sm bg-success/90 hover:bg-success text-white disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            onClick={() => act(u.email, 'reject')}
                            disabled={busyEmail === u.email}
                            className="px-2 py-1 rounded-sm bg-danger/90 hover:bg-danger text-white disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)] mb-2">
              All users ({users.length})
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[var(--muted)] border-b border-[var(--border)]">
                    <th className="py-2 pr-2">Email</th>
                    <th className="py-2 pr-2">Folder</th>
                    <th className="py-2 pr-2">State</th>
                    <th className="py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isAdmin = !!adminEmail && u.email?.toLowerCase() === adminEmail
                    return (
                      <tr key={u.email} className="border-b border-[var(--border)]">
                        <td className="py-2 pr-2">
                          {u.email}
                          {isAdmin && (
                            <span className="ml-2 rounded-sm bg-accent/20 text-accent px-2 py-0.5 text-[10px]">
                              admin
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-2 font-mono">{u.folderName}</td>
                        <td className="py-2 pr-2">
                          <StateBadge state={u.approval} />
                        </td>
                        <td className="py-2 text-right">
                          {isAdmin ? (
                            <span className="text-[var(--muted)] text-[11px] italic">protected</span>
                          ) : (
                            <UserActions
                              state={u.approval}
                              busy={busyEmail === u.email}
                              onApprove={() => act(u.email, 'approve')}
                              onReject={() => act(u.email, 'reject')}
                            />
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

function StateBadge({ state }: { state: ApprovalState }) {
  const cls =
    state === 'approved'
      ? 'bg-success/20 text-success'
      : state === 'pending'
      ? 'bg-warning/20 text-warning'
      : 'bg-danger/20 text-danger'
  return <span className={`rounded-sm px-2 py-0.5 text-[10px] ${cls}`}>{state}</span>
}

function UserActions({
  state,
  busy,
  onApprove,
  onReject,
}: {
  state: ApprovalState
  busy: boolean
  onApprove: () => void
  onReject: () => void
}) {
  if (state === 'approved') {
    return (
      <button
        onClick={onReject}
        disabled={busy}
        className="px-2 py-1 rounded-sm border border-danger/30 text-danger hover:bg-danger/10 disabled:opacity-50"
      >
        Revoke
      </button>
    )
  }
  if (state === 'rejected') {
    return (
      <button
        onClick={onApprove}
        disabled={busy}
        className="px-2 py-1 rounded-sm border border-success/30 text-success hover:bg-success/10 disabled:opacity-50"
      >
        Re-approve
      </button>
    )
  }
  // pending
  return (
    <span className="space-x-1">
      <button
        onClick={onApprove}
        disabled={busy}
        className="px-2 py-1 rounded-sm bg-success/90 hover:bg-success text-white disabled:opacity-50"
      >
        Approve
      </button>
      <button
        onClick={onReject}
        disabled={busy}
        className="px-2 py-1 rounded-sm bg-danger/90 hover:bg-danger text-white disabled:opacity-50"
      >
        Reject
      </button>
    </span>
  )
}

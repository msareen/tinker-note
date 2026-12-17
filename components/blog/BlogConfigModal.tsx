'use client'

import { useState, useEffect, useRef } from 'react'
import { X } from 'lucide-react'

const BLOG_NAME_RE = /^[a-z0-9-]{3,40}$/

interface Props {
  onClose: () => void
}

export default function BlogConfigModal({ onClose }: Props) {
  const [blogName, setBlogName] = useState('')
  const [blogDisplayName, setBlogDisplayName] = useState('')
  const [nameError, setNameError] = useState('')
  const [serverError, setServerError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const backdropRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    fetch('/api/blog/config')
      .then((r) => r.json())
      .then((data) => {
        setBlogName(data.blogName ?? '')
        setBlogDisplayName(data.blogDisplayName ?? '')
      })
      .catch(() => setServerError('Failed to load blog settings'))
      .finally(() => setLoading(false))
  }, [])

  function validateName(value: string): string {
    if (!value) return 'Blog URL name is required'
    if (value.includes(' ')) return 'Use hyphens instead of spaces'
    if (!BLOG_NAME_RE.test(value))
      return 'Must be 3–40 lowercase letters, numbers, or hyphens only'
    return ''
  }

  async function handleSave() {
    const err = validateName(blogName)
    if (err) { setNameError(err); return }
    setNameError('')
    setServerError('')
    setSaving(true)
    try {
      const res = await fetch('/api/blog/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blogName, blogDisplayName }),
      })
      const data = await res.json()
      if (!res.ok) {
        setServerError(data.error ?? 'Save failed')
        return
      }
      onClose()
    } catch {
      setServerError('Network error — please try again')
    } finally {
      setSaving(false)
    }
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === backdropRef.current) onClose()
  }

  return (
    <div
      ref={backdropRef}
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={handleBackdrop}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-sm mx-4 p-5 text-sm">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base">Configure Blog</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]"
          >
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <p className="text-[var(--icon-muted)] text-center py-4">Loading…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <label className="block text-[var(--icon-muted)] mb-1 text-xs">
                Blog URL name
              </label>
              <input
                type="text"
                value={blogName}
                onChange={(e) => {
                  setBlogName(e.target.value)
                  if (nameError) setNameError(validateName(e.target.value))
                }}
                onBlur={() => setNameError(validateName(blogName))}
                placeholder="my-blog"
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 text-[var(--fg)] focus:outline-hidden focus:border-[var(--accent)]"
              />
              {nameError && (
                <p className="text-danger text-xs mt-1">{nameError}</p>
              )}
              <p className="text-[var(--icon-muted)] text-xs mt-1">
                Used in the URL: /blog/<span className="text-[var(--fg)]">{blogName || 'my-blog'}</span>
              </p>
            </div>

            <div>
              <label className="block text-[var(--icon-muted)] mb-1 text-xs">
                Display name
              </label>
              <input
                type="text"
                value={blogDisplayName}
                onChange={(e) => setBlogDisplayName(e.target.value)}
                placeholder="My Blog"
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 text-[var(--fg)] focus:outline-hidden focus:border-[var(--accent)]"
              />
              <p className="text-[var(--icon-muted)] text-xs mt-1">
                Shown as the blog title (optional)
              </p>
            </div>

            {serverError && (
              <p className="text-danger text-xs">{serverError}</p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={onClose}
                className="px-3 py-1.5 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--fg)]"
              >
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-3 py-1.5 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

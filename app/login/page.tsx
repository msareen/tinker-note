'use client'

import { signIn } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import QRCode from 'react-qr-code'

const TG_URL = 'https://t.me/TinkerNoteBot'

function LoginForm() {
  const params = useSearchParams()
  const error = params.get('error')
  const callbackUrl = params.get('callbackUrl') ?? '/editor'

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] px-4 py-8">
      <div className="w-full max-w-[420px] bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-2xl px-8 py-10 text-center shadow-[0_24px_64px_rgba(0,0,0,0.4)]">

        {/* Logo */}
        <div className="text-[28px] font-bold tracking-tight mb-1.5">
          Tinker Not<span className="text-[var(--accent)]">(e)</span>
        </div>
        <p className="text-sm text-[var(--muted)] mb-8">Private markdown notes — access by invitation</p>

        {/* Steps */}
        <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-4">How to get access</p>
        <div className="flex flex-col gap-3.5 mb-7 text-left">
          {[
            <>Open <strong>@TinkerNoteBot</strong> on Telegram and send <code className="bg-[var(--border)] rounded px-1 py-0.5 text-[12px]">/start</code> to request access.</>,
            <>Wait for the admin to approve your Google email address.</>,
            <>Sign in below with the same Google account you registered.</>,
          ].map((text, i) => (
            <div key={i} className="flex items-start gap-3 text-sm text-[var(--fg)] leading-relaxed">
              <span className="shrink-0 w-[22px] h-[22px] rounded-full bg-[var(--accent)] text-[#0f0f0f] text-[11px] font-bold flex items-center justify-center mt-0.5">
                {i + 1}
              </span>
              <span>{text}</span>
            </div>
          ))}
        </div>

        {/* Telegram button */}
        <a
          href={TG_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2.5 w-full py-3.5 px-5 rounded-[10px] bg-[#229ED9] hover:bg-[#1a8abf] text-white font-semibold text-[15px] transition-all hover:-translate-y-px"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
            <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.894 8.221-1.97 9.28c-.145.658-.537.818-1.084.508l-3-2.21-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.12L7.17 13.847l-2.96-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.978.712z" fill="#fff"/>
          </svg>
          Open @TinkerNoteBot on Telegram
        </a>

        {/* Divider */}
        <div className="border-t border-[var(--border)] my-7" />

        {/* QR code — desktop only */}
        <div className="hidden sm:flex flex-col items-center gap-2.5 mb-7">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--muted)]">Scan to open on mobile</p>
          <div className="bg-white rounded-xl p-3 inline-flex">
            <QRCode value={TG_URL} size={160} bgColor="#ffffff" fgColor="#111111" />
          </div>
          <p className="text-xs text-[var(--muted)]">t.me/TinkerNoteBot</p>
        </div>

        {/* Divider — desktop only (after QR) */}
        <div className="hidden sm:block border-t border-[var(--border)] mb-7" />

        {/* Sign in section */}
        <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-4">Already approved? Sign in</p>

        {error === 'AccessDenied' && (
          <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-sm text-left">
            Your account is not authorized. Contact the admin to be added to the whitelist.
          </div>
        )}
        {error && error !== 'AccessDenied' && (
          <div className="mb-4 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 text-sm text-left">
            Authentication error. Please try again.
          </div>
        )}

        <button
          onClick={() => signIn('google', { callbackUrl })}
          className="flex items-center justify-center gap-2.5 w-full py-3 px-5 rounded-[10px] bg-white hover:bg-gray-100 text-[#111] font-medium text-[15px] transition-all hover:-translate-y-px"
        >
          <svg width="20" height="20" viewBox="0 0 24 24">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          Sign in with Google
        </button>

        {/* Info box */}
        <div className="mt-5 bg-[rgba(96,165,250,0.07)] border border-[rgba(96,165,250,0.2)] rounded-lg px-3.5 py-3 text-[13px] text-[#93c5fd] text-left leading-relaxed">
          Access is restricted to approved users only. If you signed in and got an &ldquo;access denied&rdquo; error, your email hasn&rsquo;t been added yet — message the bot first.
        </div>

        {/* Footer */}
        <p className="mt-7 text-xs text-[var(--muted)]">Not(e) Viewer &mdash; private notes reader</p>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  )
}

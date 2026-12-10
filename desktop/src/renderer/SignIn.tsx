import { useEffect, useState } from 'react'

/**
 * Connected mode's front door. The default sign-in happens in the system browser, where the
 * user's passkeys/password manager live; the app then holds an API credential in the main
 * process. No password is typed into this window unless the user opts into the in-app form.
 */
export default function SignIn({ serverUrl }: { serverUrl: string }) {
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'error'>('idle')
  const [code, setCode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => window.tinkerDesktop.auth.onCode(setCode), [])

  async function start() {
    setPhase('waiting')
    setError(null)
    setCode(null)
    const r = await window.tinkerDesktop.auth.login()
    if (r.ok) {
      location.href = 'app://tinker/editor'
      return
    }
    setPhase('error')
    setError(r.error)
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] p-6">
      <div className="w-full max-w-md space-y-4" data-testid="desktop-signin">
        <h1 className="text-2xl font-semibold">Sign in</h1>
        <p className="text-sm opacity-80">
          Server: <span className="font-mono">{serverUrl}</span>
        </p>
        {phase !== 'waiting' ? (
          <button data-testid="signin-browser" onClick={() => void start()} className="rounded-md px-4 py-2 bg-[var(--accent)] text-white">
            Sign in with your browser
          </button>
        ) : (
          <div className="space-y-3" data-testid="signin-waiting">
            <p className="text-sm">Your browser opened. Check that the page shows this code, then approve:</p>
            <p className="text-3xl font-mono tracking-widest" data-testid="signin-code">{code ?? '…'}</p>
            <button onClick={() => void window.tinkerDesktop.auth.cancel()} className="rounded-md px-4 py-2 border border-[var(--border)]">Cancel</button>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <div className="pt-3 border-t border-[var(--border)] text-sm space-x-4">
          <button
            className="underline opacity-80"
            data-testid="signin-password"
            onClick={() => {
              localStorage.setItem('desktop-password-signin', '1')
              location.href = 'app://tinker/login'
            }}
          >
            Use password sign-in here instead
          </button>
          <button className="underline opacity-80" onClick={() => void window.tinkerDesktop.setSettings({ serverUrl: '' })}>
            Change server
          </button>
        </div>
      </div>
    </main>
  )
}

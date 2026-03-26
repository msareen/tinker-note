# Authentication — Google OAuth with Email Whitelist

> **Status:** Complete
> **Priority:** Highest — must be completed before Tailscale Funnel goes live
> **Dependency:** None (greenfield — no auth code exists today)

---

## Goal

Gate all access behind Google OAuth. Only whitelisted email addresses can sign in. Everyone else sees a login page. No database — JWT sessions only.

---

## Architecture Overview

```
Browser
  |
  |  GET /editor/...   or   GET /api/files
  v
middleware.ts  ──  has valid session? ──yes──> Next.js handles request
  |                                              |
  no                                             v
  |                                         API routes check
  v                                         session too (belt
/login page                                 & suspenders)
  |
  | click "Sign in with Google"
  v
NextAuth.js  ──>  Google OAuth  ──>  callback
  |
  | signIn callback checks ALLOWED_USERS
  |
  allowed? ──yes──> JWT cookie set, redirect to /editor
  |
  no ──> error page ("not authorized")
```

---

## Tech Stack

| Component | Choice | Why |
|---|---|---|
| Auth library | `next-auth@4` (stable) + `@auth/core` | Stable release, App Router compatible via route handler |
| Provider | Google OAuth 2.0 | Already have Google Cloud project from PWA setup |
| Session strategy | JWT | No database needed; token stored in httpOnly cookie |
| Whitelist | `ALLOWED_USERS` env var | Simple comma-separated emails; no DB |

---

## Environment Variables

Add to `.env.local`:

```bash
# Auth
NEXTAUTH_URL=https://<your-pi-name>.tail1234.ts.net   # or http://localhost:3000 for dev
NEXTAUTH_SECRET=<random-32-char-string>                # generate with: openssl rand -base64 32
GOOGLE_CLIENT_ID=<from-google-cloud-console>
GOOGLE_CLIENT_SECRET=<from-google-cloud-console>
ALLOWED_USERS=you@gmail.com,friend@gmail.com           # comma-separated, no spaces
```

---

## Implementation Plan

### Step 1 — Install Dependencies

```bash
npm install next-auth
```

Stable `next-auth@4` — includes the Google provider and JWT support. No beta packages.

---

### Step 2 — Auth Configuration (`lib/auth.ts`)

Central NextAuth config file. Exports `authOptions` and a `getSession` helper.

```ts
// lib/auth.ts
import type { NextAuthOptions } from 'next-auth'
import GoogleProvider from 'next-auth/providers/google'
import { getServerSession } from 'next-auth'

const allowedUsers = (process.env.ALLOWED_USERS ?? '')
  .split(',')
  .map(e => e.trim().toLowerCase())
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
    error: '/login',        // redirect auth errors to login page too
  },
  callbacks: {
    signIn({ profile }) {
      // Reject users not on the whitelist
      const email = profile?.email?.toLowerCase()
      if (!email || !allowedUsers.includes(email)) {
        return false          // returns to /login?error=AccessDenied
      }
      return true
    },
    jwt({ token, profile }) {
      // Store email in token on first sign-in
      if (profile?.email) {
        token.email = profile.email
      }
      return token
    },
    session({ session, token }) {
      // Pass email through to client session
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
```

**Key decisions:**
- Whitelist parsed once at module load from `ALLOWED_USERS`
- `signIn` callback is the gate — returns `false` for unknown emails
- No database adapter — purely JWT
- Custom pages point to `/login`
- `getSession()` wraps `getServerSession(authOptions)` to avoid repeating the config import everywhere

---

### Step 3 — Auth API Route (`app/api/auth/[...nextauth]/route.ts`)

```ts
import NextAuth from 'next-auth'
import { authOptions } from '@/lib/auth'

const handler = NextAuth(authOptions)
export { handler as GET, handler as POST }
```

NextAuth v4 App Router pattern — single handler exported for both GET and POST. Handles all OAuth flows (authorize, callback, signout, session).

---

### Step 4 — Middleware (`middleware.ts`)

Protect all routes except public assets and the auth endpoints themselves. NextAuth v4 doesn't export a middleware helper, so we use `getToken` to check the JWT directly.

```ts
// middleware.ts  (project root)
import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

export async function middleware(req: NextRequest) {
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })

  if (!token) {
    // API routes get 401; pages get redirected to /login
    if (req.nextUrl.pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set('callbackUrl', req.nextUrl.pathname)
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    // Protect everything except:
    //   - /login
    //   - /api/auth (NextAuth routes)
    //   - /_next (static assets)
    //   - /favicon.ico, /manifest.json, /sw.js, /icons, /workbox-*
    '/((?!login|api/auth|_next/static|_next/image|favicon\\.ico|manifest\\.json|sw\\.js|icons|workbox-).*)',
  ],
}
```

**What this does:**
- Unauthenticated page requests (`/editor/*`) redirect to `/login` with `callbackUrl` preserved
- Unauthenticated API requests (`/api/*`) return `401 Unauthorized` JSON
- `/api/auth/*` is excluded so the OAuth flow can complete
- Static assets and PWA files are excluded

---

### Step 5 — Session Provider (`components/AuthProvider.tsx`)

Client component wrapping the app so `useSession()` works everywhere.

```tsx
'use client'
import { SessionProvider } from 'next-auth/react'

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>
}
```

Wrap in `app/layout.tsx`:

```tsx
import AuthProvider from '@/components/AuthProvider'

export default function RootLayout({ children }) {
  return (
    <html>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  )
}
```

---

### Step 6 — Login Page (`app/login/page.tsx`)

Minimal login page. Single button: "Sign in with Google".

```tsx
'use client'
import { signIn } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'

export default function LoginPage() {
  const params = useSearchParams()
  const error = params.get('error')

  return (
    <div> {/* centered card layout */}
      <h1>not-viewer</h1>
      <p>Sign in to access your notes</p>

      {error === 'AccessDenied' && (
        <p className="error">Your account is not authorized.</p>
      )}

      <button onClick={() => signIn('google', { callbackUrl: '/editor' })}>
        Sign in with Google
      </button>
    </div>
  )
}
```

**Error handling:**
- `?error=AccessDenied` — shown when a non-whitelisted user tries to sign in
- `?error=Configuration` — shown on misconfiguration (missing env vars, etc.)

---

### Step 7 — API Route Protection (Belt & Suspenders)

Middleware handles the primary gate, but API routes should also verify the session as defense-in-depth. Add a shared helper:

```ts
// lib/apiAuth.ts
import { getSession } from '@/lib/auth'
import { NextResponse } from 'next/server'

export async function requireAuth() {
  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return null  // authorized — continue
}
```

Usage in each API route:

```ts
export async function GET(req: Request) {
  const denied = await requireAuth()
  if (denied) return denied

  // ... existing logic
}
```

**Routes to protect:**
- `app/api/files/route.ts` — all methods (GET, POST, PUT, DELETE)
- `app/api/files/rename/route.ts` — POST
- `app/api/folders/route.ts` — all methods (GET, POST, DELETE)
- `app/api/search/route.ts` — GET
- `app/api/render/route.ts` — POST

**Route to NOT protect:**
- `app/api/auth/[...nextauth]/route.ts` — must remain public

---

### Step 8 — Sign-Out UI

Add a sign-out option to the existing Settings panel or the sidebar header. Small — just a button calling `signOut()`.

Optionally show the logged-in user's email in the sidebar footer or settings panel.

---

## File Changes Summary

| File | Change |
|---|---|
| `package.json` | Add `next-auth` (stable v4) |
| `lib/auth.ts` | **New** — NextAuth config with Google provider + whitelist |
| `lib/apiAuth.ts` | **New** — `requireAuth()` helper |
| `app/api/auth/[...nextauth]/route.ts` | **New** — Auth API route handler |
| `middleware.ts` | **New** — Protect all routes |
| `components/AuthProvider.tsx` | **New** — SessionProvider wrapper |
| `app/layout.tsx` | Wrap children in `<AuthProvider>` |
| `app/login/page.tsx` | **New** — Login page |
| `app/api/files/route.ts` | Add `requireAuth()` check |
| `app/api/files/rename/route.ts` | Add `requireAuth()` check |
| `app/api/folders/route.ts` | Add `requireAuth()` check |
| `app/api/search/route.ts` | Add `requireAuth()` check |
| `app/api/render/route.ts` | Add `requireAuth()` check |
| UI (settings/sidebar) | Add sign-out button + user email display |

**New files:** 5 &nbsp;|&nbsp; **Modified files:** 7-8

---

## Google Cloud Console Setup

> This is the only manual step that cannot be scripted.

1. Go to [Google Cloud Console](https://console.cloud.google.com/) > **APIs & Services > Credentials**
2. Create (or edit) an **OAuth 2.0 Client ID** (type: Web application)
3. Set **Authorized JavaScript origins:**
   - `http://localhost:3000` (dev)
   - `https://<your-pi-name>.tail1234.ts.net` (production)
4. Set **Authorized redirect URIs:**
   - `http://localhost:3000/api/auth/callback/google` (dev)
   - `https://<your-pi-name>.tail1234.ts.net/api/auth/callback/google` (production)
5. Copy the **Client ID** and **Client Secret** to `.env.local`

---

## Testing Checklist

- [ ] Unauthenticated user visiting `/editor` is redirected to `/login`
- [ ] Unauthenticated `GET /api/files` returns 401
- [ ] Clicking "Sign in with Google" starts OAuth flow
- [ ] Whitelisted email signs in successfully, lands on `/editor`
- [ ] Non-whitelisted email sees "not authorized" error on `/login`
- [ ] Session persists across page reloads (JWT cookie)
- [ ] Sign-out clears session and redirects to `/login`
- [ ] `/api/auth/*` routes remain accessible without session
- [ ] PWA assets (`sw.js`, `manifest.json`) remain accessible without session
- [ ] Works on both `localhost:3000` (dev) and Funnel URL (production)

---

## Future Considerations (Not in Scope)

- **Role-based access** (read-only vs. editor) — not needed for single-user + trusted friends
- **Multiple OAuth providers** (GitHub, email magic link) — Google is sufficient for now
- **Database sessions** — JWT is fine without multi-device session revocation needs
- **Rate limiting** — can add later if abuse is observed
- **CSRF protection** — NextAuth handles this automatically via built-in CSRF tokens

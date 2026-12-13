import { NextResponse } from '@/lib/http'
import { requireAdmin } from '@/lib/apiAuth'
import { expirePendingRegistrations } from '@/lib/registrationPolicy'
import { ensureUserVaultDir, readUsers, writeUsers, type ApprovalState } from '@/lib/fileSystem'

const BLOG_SLUG_RE = /^[a-z0-9-]{3,40}$/

export async function GET() {
  const result = await requireAdmin()
  if (result instanceof NextResponse) return result

  await expirePendingRegistrations().catch(() => {})
  const users = await readUsers()
  return NextResponse.json({ users, adminEmail: result.user?.email?.toLowerCase() ?? null })
}

export async function POST(request: Request) {
  const result = await requireAdmin()
  if (result instanceof NextResponse) return result

  const adminEmail = result.user?.email?.toLowerCase()

  let body: { email?: unknown; action?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const email = typeof body.email === 'string' ? body.email.toLowerCase() : ''
  const action = body.action

  if (!email) {
    return NextResponse.json({ error: 'email is required' }, { status: 400 })
  }

  const users = await readUsers()
  const idx = users.findIndex((u) => u.email?.toLowerCase() === email)
  if (idx < 0) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 })
  }

  if (action === 'set-blog-slug') {
    const slug = typeof (body as Record<string, unknown>).blogSlug === 'string'
      ? ((body as Record<string, unknown>).blogSlug as string).toLowerCase()
      : ''
    if (slug && !BLOG_SLUG_RE.test(slug)) {
      return NextResponse.json(
        { error: 'blogSlug must be 3–40 lowercase alphanumeric characters or hyphens' },
        { status: 400 }
      )
    }
    if (slug) {
      const taken = users.find((u, i) => i !== idx && u.blogSlug?.toLowerCase() === slug)
      if (taken) return NextResponse.json({ error: 'blogSlug is already taken' }, { status: 409 })
    }
    users[idx] = { ...users[idx], blogSlug: slug || undefined }
    await writeUsers(users)
    return NextResponse.json({ users })
  }

  if (action !== 'approve' && action !== 'reject') {
    return NextResponse.json({ error: 'action must be approve, reject, or set-blog-slug' }, { status: 400 })
  }
  if (email === adminEmail) {
    return NextResponse.json({ error: 'Cannot change approval state of the admin account.' }, { status: 400 })
  }

  const nextState: ApprovalState = action === 'approve' ? 'approved' : 'rejected'
  users[idx] = { ...users[idx], approval: nextState }
  await writeUsers(users)

  // Provision the vault folder on disk — signup only records folderName in
  // .users.json, so approval is the first point the vault must actually exist.
  if (nextState === 'approved') {
    await ensureUserVaultDir(email)
  }

  return NextResponse.json({ users })
}

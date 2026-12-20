import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, readUsers, writeUsers, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readBlogJson, writeBlogJson } from '@/lib/blog'
import { getAppOrigin } from '@/lib/appUrl'

const BLOG_NAME_RE = /^[a-z0-9-]{3,40}$/

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(userEmail)
    const blogJson = await readBlogJson(baseDir)

    if (!blogJson.blogName) {
      // TODO: temp auto-generation; remove once all users have set blogName via settings
      const generated = Math.random().toString(36).slice(2, 10)
      blogJson.blogName = generated
      await writeBlogJson(baseDir, blogJson)

      const users = await readUsers()
      const idx = users.findIndex((u) => u.email?.toLowerCase() === userEmail.toLowerCase())
      if (idx !== -1 && users[idx].blogSlug !== generated) {
        users[idx].blogSlug = generated
        await writeUsers(users)
      }
    }

    return NextResponse.json({
      blogName: blogJson.blogName,
      blogDisplayName: blogJson.blogDisplayName ?? '',
      // Where the blog is public (APP_URL / NEXTAUTH_URL): clients build post links from it, not
      // from the address they called in on (the remote MCP service uses an internal one).
      publicOrigin: getAppOrigin(request),
    })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}

export async function PUT(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  const { blogName, blogDisplayName } = (await request.json()) as {
    blogName?: string
    blogDisplayName?: string
  }

  if (!blogName) {
    return NextResponse.json({ error: 'blogName is required' }, { status: 400 })
  }

  if (!BLOG_NAME_RE.test(blogName)) {
    return NextResponse.json(
      { error: 'Blog URL name must be 3–40 lowercase letters, numbers, or hyphens (no spaces)' },
      { status: 400 }
    )
  }

  const users = await readUsers()
  const userIdx = users.findIndex((u) => u.email?.toLowerCase() === userEmail.toLowerCase())

  // Uniqueness check across all users' .blog.json files
  for (const user of users) {
    if (user.email?.toLowerCase() === userEmail.toLowerCase()) continue
    if (user.approval !== 'approved') continue
    try {
      const otherDir = await getUserDataDir(user.email)
      const otherBlog = await readBlogJson(otherDir)
      if (otherBlog.blogName?.toLowerCase() === blogName.toLowerCase()) {
        return NextResponse.json(
          { error: `Blog name "${blogName}" is already taken` },
          { status: 409 }
        )
      }
    } catch { /* vault unreadable — skip */ }
  }

  // Also check blogSlug in .users.json for any user other than the current one
  const slugConflict = users.find(
    (u) =>
      u.email?.toLowerCase() !== userEmail.toLowerCase() &&
      u.blogSlug?.toLowerCase() === blogName.toLowerCase()
  )
  if (slugConflict) {
    return NextResponse.json({ error: `Blog name "${blogName}" is already taken` }, { status: 409 })
  }

  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(userEmail)
    const blogJson = await readBlogJson(baseDir)
    blogJson.blogName = blogName
    if (blogDisplayName !== undefined) {
      blogJson.blogDisplayName = blogDisplayName || undefined
    }
    await writeBlogJson(baseDir, blogJson)

    if (userIdx !== -1) {
      users[userIdx].blogSlug = blogName
      await writeUsers(users)
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}

import { NextResponse } from 'next/server'
import fs from 'fs/promises'
import path from 'path'
import { getSession } from '@/lib/auth'
import { readUsers, writeUsers, getUserByEmail } from '@/lib/fileSystem'

const FOLDER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

export async function POST(request: Request) {
  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const email = session.user.email.toLowerCase()
  const name = session.user.name ?? ''

  let body: {
    folderName?: unknown
    telegramId?: unknown
    telegramDisplayName?: unknown
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const folderName = typeof body.folderName === 'string' ? body.folderName.trim().toLowerCase() : ''
  const telegramId = typeof body.telegramId === 'string' ? body.telegramId.trim() : undefined
  const telegramDisplayName =
    typeof body.telegramDisplayName === 'string' ? body.telegramDisplayName.trim() : undefined

  if (!FOLDER_NAME_PATTERN.test(folderName)) {
    return NextResponse.json(
      { error: 'Folder name must be 2–32 chars, lowercase letters/digits/dashes.' },
      { status: 400 }
    )
  }

  const TELEGRAM_FIELD_MAX = 64
  if (telegramId !== undefined && telegramId.length > TELEGRAM_FIELD_MAX) {
    return NextResponse.json(
      { error: `Telegram ID must be ${TELEGRAM_FIELD_MAX} characters or fewer.` },
      { status: 400 }
    )
  }
  if (telegramDisplayName !== undefined && telegramDisplayName.length > TELEGRAM_FIELD_MAX) {
    return NextResponse.json(
      { error: `Telegram display name must be ${TELEGRAM_FIELD_MAX} characters or fewer.` },
      { status: 400 }
    )
  }

  const existing = await getUserByEmail(email)
  if (existing) {
    return NextResponse.json({ error: 'Account already exists for this email.' }, { status: 409 })
  }

  const users = await readUsers()
  if (users.some((u) => u.folderName?.toLowerCase() === folderName)) {
    return NextResponse.json({ error: 'That folder name is already taken.' }, { status: 409 })
  }

  // Also guard against an existing on-disk folder with the same name to avoid collision.
  const organizerDir = process.env.ORGANIZER_DIR
  if (organizerDir) {
    const dirPath = path.join(path.resolve(organizerDir), folderName)
    try {
      const stat = await fs.stat(dirPath)
      if (stat.isDirectory()) {
        return NextResponse.json({ error: 'That folder name is already taken.' }, { status: 409 })
      }
    } catch {
      // ENOENT is fine
    }
  }

  users.push({
    email,
    name,
    folderName,
    telegramId,
    telegramFirstName: telegramDisplayName,
    registeredAt: new Date().toISOString(),
    approval: 'pending',
  })
  await writeUsers(users)

  return NextResponse.json({ ok: true })
}

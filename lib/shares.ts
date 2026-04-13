import fs from 'fs/promises'
import path from 'path'

export interface ShareEntry {
  token: string
  filePath: string
  title: string
  createdAt: string
}

export interface SharesJson {
  shares: ShareEntry[]
}

function getSharesJsonPath(userBaseDir: string): string {
  return path.join(userBaseDir, '.shares.json')
}

export async function readSharesJson(userBaseDir: string): Promise<SharesJson> {
  const jsonPath = getSharesJsonPath(userBaseDir)
  try {
    const data = await fs.readFile(jsonPath, 'utf-8')
    return JSON.parse(data) as SharesJson
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { shares: [] }
    }
    throw err
  }
}

async function writeSharesJson(userBaseDir: string, data: SharesJson): Promise<void> {
  const jsonPath = getSharesJsonPath(userBaseDir)
  await fs.writeFile(jsonPath, JSON.stringify(data, null, 2), 'utf-8')
}

export async function createShare(
  filePath: string,
  title: string,
  userBaseDir: string
): Promise<ShareEntry> {
  const sharesJson = await readSharesJson(userBaseDir)
  // Return existing share if one already exists for this file
  const existing = sharesJson.shares.find((s) => s.filePath === filePath)
  if (existing) return existing

  const entry: ShareEntry = {
    token: crypto.randomUUID(),
    filePath,
    title,
    createdAt: new Date().toISOString(),
  }
  sharesJson.shares.push(entry)
  await writeSharesJson(userBaseDir, sharesJson)
  return entry
}

export async function revokeShare(token: string, userBaseDir: string): Promise<void> {
  const sharesJson = await readSharesJson(userBaseDir)
  sharesJson.shares = sharesJson.shares.filter((s) => s.token !== token)
  await writeSharesJson(userBaseDir, sharesJson)
}

export async function findShareByToken(
  token: string,
  userBaseDir: string
): Promise<ShareEntry | null> {
  const sharesJson = await readSharesJson(userBaseDir)
  return sharesJson.shares.find((s) => s.token === token) ?? null
}

export async function findShareByPath(
  filePath: string,
  userBaseDir: string
): Promise<ShareEntry | null> {
  const sharesJson = await readSharesJson(userBaseDir)
  return sharesJson.shares.find((s) => s.filePath === filePath) ?? null
}

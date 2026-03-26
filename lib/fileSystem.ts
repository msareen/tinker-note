import fs from 'fs/promises'
import path from 'path'
import type { FileTreeNode, FileContent, SearchResult } from '@/types'

function getNotesDir(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR environment variable is not set')
  return path.resolve(dir)
}

export function resolveSafePath(relPath: string): string {
  const notesDir = getNotesDir()
  // Normalize and resolve the path
  const resolved = path.resolve(notesDir, relPath)
  // Ensure it's within ORGANIZER_DIR (prevent traversal)
  if (!resolved.startsWith(notesDir + path.sep) && resolved !== notesDir) {
    throw new Error('Path traversal detected')
  }
  return resolved
}

export async function buildFileTree(
  dir: string,
  base: string = ''
): Promise<FileTreeNode[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const nodes: FileTreeNode[] = []

  for (const entry of entries) {
    // Skip hidden files/folders
    if (entry.name.startsWith('.')) continue

    const relPath = base ? `${base}/${entry.name}` : entry.name

    if (entry.isDirectory()) {
      const children = await buildFileTree(path.join(dir, entry.name), relPath)
      nodes.push({
        name: entry.name,
        type: 'folder',
        path: relPath,
        children,
      })
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const stat = await fs.stat(path.join(dir, entry.name))
      nodes.push({
        name: entry.name,
        type: 'file',
        path: relPath,
        mtime: Math.floor(stat.mtimeMs / 1000),
      })
    }
  }

  // Folders first, then files, both alphabetical
  return nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

export async function readFile(relPath: string): Promise<FileContent> {
  const absPath = resolveSafePath(relPath)
  const [content, stat] = await Promise.all([
    fs.readFile(absPath, 'utf-8'),
    fs.stat(absPath),
  ])
  return {
    path: relPath,
    content,
    mtime: Math.floor(stat.mtimeMs / 1000),
  }
}

export class FileExistsError extends Error {
  constructor(path: string) {
    super(`File already exists: ${path}`)
    this.name = 'FileExistsError'
  }
}

export async function writeFile(relPath: string, content: string, overwrite = true): Promise<void> {
  const absPath = resolveSafePath(relPath)
  if (!overwrite) {
    try {
      await fs.access(absPath)
      throw new FileExistsError(relPath)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  await fs.mkdir(path.dirname(absPath), { recursive: true })
  await fs.writeFile(absPath, content, 'utf-8')
}

export async function deleteFile(relPath: string): Promise<void> {
  const absPath = resolveSafePath(relPath)
  await fs.unlink(absPath)
}

export async function renameFile(oldRelPath: string, newRelPath: string): Promise<void> {
  const oldAbs = resolveSafePath(oldRelPath)
  const newAbs = resolveSafePath(newRelPath)
  await fs.mkdir(path.dirname(newAbs), { recursive: true })
  await fs.rename(oldAbs, newAbs)
}

export async function createFolder(relPath: string): Promise<void> {
  const absPath = resolveSafePath(relPath)
  await fs.mkdir(absPath, { recursive: true })
}

export async function deleteFolder(relPath: string): Promise<void> {
  const absPath = resolveSafePath(relPath)
  const entries = await fs.readdir(absPath)
  if (entries.length > 0) {
    throw new Error('Folder is not empty')
  }
  await fs.rmdir(absPath)
}

export async function buildFolderTree(
  dir: string,
  base: string = ''
): Promise<FileTreeNode[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const nodes: FileTreeNode[] = []

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (!entry.isDirectory()) continue

    const relPath = base ? `${base}/${entry.name}` : entry.name
    const children = await buildFolderTree(path.join(dir, entry.name), relPath)
    nodes.push({
      name: entry.name,
      type: 'folder',
      path: relPath,
      children,
    })
  }

  return nodes.sort((a, b) => a.name.localeCompare(b.name))
}

export async function searchFiles(query: string): Promise<SearchResult[]> {
  const notesDir = getNotesDir()
  const results: SearchResult[] = []

  async function walkDir(dir: string, base: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const relPath = base ? `${base}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walkDir(path.join(dir, entry.name), relPath)
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const content = await fs.readFile(path.join(dir, entry.name), 'utf-8')
        const lines = content.split('\n')
        const matches: { line: number; text: string }[] = []
        const lowerQuery = query.toLowerCase()

        lines.forEach((line, i) => {
          if (line.toLowerCase().includes(lowerQuery)) {
            matches.push({ line: i + 1, text: line.trim() })
          }
        })

        // Also match filename
        if (entry.name.toLowerCase().includes(lowerQuery) && matches.length === 0) {
          matches.push({ line: 0, text: relPath })
        }

        if (matches.length > 0) {
          results.push({ path: relPath, matches })
        }
      }
    }
  }

  await walkDir(notesDir, '')
  return results
}

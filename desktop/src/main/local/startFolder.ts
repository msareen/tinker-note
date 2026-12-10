import fs from 'node:fs'
import path from 'node:path'
import type { RecentItem } from './recents'

const WELCOME = `# Welcome to Tinker Note

This folder is your local notes. Everything here is a plain file on your computer: no account, no server.

- Create notes with the **+** buttons in the sidebar; they are saved as \`.md\` files in this folder.
- Open any other folder or file from **File → Open Folder…** / **Open File…**.
- To sync with a server, use **File → Connect to a Server…**.
`

/**
 * Where the app opens when nothing was asked for: the folder last used (if it is still there), else the
 * default notes folder. A single file from "open with" is never reused as a startup location.
 */
export function chooseStartFolder(recents: RecentItem[], defaultDir: string, isDir: (p: string) => boolean = isDirectory): string {
  return recents.find((r) => r.kind === 'folder' && isDir(r.path))?.path ?? defaultDir
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** Creates the default folder on first use and puts a Welcome note in it; never touches a folder that has content. */
export function ensureStartFolder(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  const visible = fs.readdirSync(dir).filter((n) => !n.startsWith('.'))
  if (visible.length === 0) fs.writeFileSync(path.join(dir, 'Welcome.md'), WELCOME)
}

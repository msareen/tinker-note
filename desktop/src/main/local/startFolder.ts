import fs from 'node:fs'
import path from 'node:path'
import type { RecentItem } from './recents'

const WELCOME = `# Welcome to Tinker Note

This folder is your local notes. Everything here is a plain file on your computer: no account, no server.

- Create notes with **New Note** in the sidebar; they are saved as \`.md\` files in this folder.
- The folder's name is at the top of the sidebar: click it to open another folder or file, or to go back to a recent one (also **File → Open Folder…** / **Open File…**).
- Right-click a note for **Show in File Explorer** (where the file is saved), **Copy Path**, or a terminal there. **Ctrl+\`** opens a terminal under the editor; **Ctrl+Shift+\`** adds another tab.
- Work on several folders at once: click the folder's name → **Add Folder to Workspace…**.
- The icons on the far left show where you are: the **disk** is this computer, the **cloud** is a server. Click the cloud to connect to one (or **File → Connect to a Server…**).
`

/**
 * Where the app opens when nothing was asked for: the folder or workspace last used (a workspace with
 * whichever of its folders still exist), else the default notes folder. A single file from "open with"
 * is never reused as a startup location.
 */
export function chooseStartFolders(recents: RecentItem[], defaultDir: string, isDir: (p: string) => boolean = isDirectory): string[] {
  for (const r of recents) {
    if (r.kind === 'folder' && isDir(r.path)) return [r.path]
    if (r.kind === 'workspace') {
      const present = (r.folders ?? []).filter(isDir)
      if (present.length) return present
    }
  }
  return [defaultDir]
}

/** The single-folder form of `chooseStartFolders` (its first folder). */
export function chooseStartFolder(recents: RecentItem[], defaultDir: string, isDir: (p: string) => boolean = isDirectory): string {
  return chooseStartFolders(recents, defaultDir, isDir)[0]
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

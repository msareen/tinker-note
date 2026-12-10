import type { ImageFile, ImportSource } from '@/lib/importToVault'

/** The slice of FileSystemEntry this needs, so tests can fake it. */
export interface DropEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?(ok: (f: File) => void, err: (e: unknown) => void): void
  createReader?(): { readEntries(ok: (e: DropEntry[]) => void, err: (e: unknown) => void): void }
}

export interface DroppedTree {
  /** Every file in the drop, notes and others, by path under the dropped root. */
  sources: ImportSource[]
  readAsset(relPath: string): Promise<ImageFile | null>
  /** The drop contained a folder. */
  hadFolder: boolean
}

const MAX_FILES = 5000

async function readAll(dir: DropEntry): Promise<DropEntry[]> {
  const reader = dir.createReader!()
  const all: DropEntry[] = []
  // readEntries returns at most ~100 at a time; keep going until it returns nothing.
  for (;;) {
    const batch = await new Promise<DropEntry[]>((ok, err) => reader.readEntries(ok, err))
    if (!batch.length) return all
    all.push(...batch)
  }
}

/** Walks dropped files and folders (via `webkitGetAsEntry`) into readers, preserving structure. */
export async function collectDropped(entries: DropEntry[]): Promise<DroppedTree> {
  const files = new Map<string, File>()
  let hadFolder = false
  const walk = async (e: DropEntry, prefix: string): Promise<void> => {
    if (files.size >= MAX_FILES) return
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isFile && e.file) files.set(rel, await new Promise<File>((ok, err) => e.file!(ok, err)))
    else if (e.isDirectory && e.createReader) {
      hadFolder = true
      for (const child of await readAll(e)) await walk(child, rel)
    }
  }
  for (const e of entries) await walk(e, '')
  return {
    hadFolder,
    sources: [...files].map(([relPath, f]) => ({ relPath, read: () => f.text() })),
    readAsset: async (relPath) => {
      const f = files.get(relPath)
      return f ? { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) } : null
    },
  }
}

/** `DataTransferItem.webkitGetAsEntry()` for every item that has one. Must be called synchronously inside the drop event. */
export function entriesOf(dt: DataTransfer): DropEntry[] {
  const out: DropEntry[] = []
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => DropEntry | null }).webkitGetAsEntry?.()
    if (entry) out.push(entry)
  }
  return out
}

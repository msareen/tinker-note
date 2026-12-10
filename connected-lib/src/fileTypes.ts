/**
 * The note file types the app knows. Everything that used to test
 * `endsWith('.md')` asks this registry instead, so a new type is one entry here
 * (plus a viewer) rather than a hunt through the server, the client and the CLI.
 *
 * Isomorphic and dependency-free on purpose: the server, the browser and (via a
 * copy kept identical by `connected-lib/src/fileTypes.test.ts`) the CLI all use it.
 *
 * Markdown is the default and the only type that gets frontmatter injected.
 */
export type FileTypeId = 'md' | 'html'

export interface FileType {
  id: FileTypeId
  /** Lower-case, with the dot. The first one is the canonical extension for new files. */
  extensions: readonly string[]
  mime: string
  label: string
  /** Where new notes of this type get their text from in search (undefined = the raw text). */
  searchText?: (raw: string) => string
}

/** Removes tags, scripts, styles and comments and decodes the few entities that matter for search. */
export function htmlToSearchText(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim()
}

export const FILE_TYPES: readonly FileType[] = [
  { id: 'md', extensions: ['.md'], mime: 'text/markdown', label: 'Markdown' },
  { id: 'html', extensions: ['.html', '.htm'], mime: 'text/html', label: 'HTML', searchText: htmlToSearchText },
]

/** Every extension a note can have, in registry order. */
export const NOTE_EXTENSIONS: readonly string[] = FILE_TYPES.flatMap((t) => t.extensions)

function lowerName(path: string): string {
  return path.toLowerCase()
}

export function fileTypeOf(path: string): FileType | null {
  const p = lowerName(path)
  for (const t of FILE_TYPES) if (t.extensions.some((e) => p.endsWith(e))) return t
  return null
}

/** True for any registered note type: the replacement for `endsWith('.md')`. */
export function isNotePath(path: string): boolean {
  return fileTypeOf(path) !== null
}

export function isMarkdownPath(path: string): boolean {
  return fileTypeOf(path)?.id === 'md'
}

export function isHtmlPath(path: string): boolean {
  return fileTypeOf(path)?.id === 'html'
}

/** The note's extension as written (`.md`, `.HTML`), or '' for an unregistered name. */
export function noteExtension(path: string): string {
  const t = fileTypeOf(path)
  if (!t) return ''
  const p = lowerName(path)
  const ext = t.extensions.find((e) => p.endsWith(e))!
  return path.slice(path.length - ext.length)
}

/** `notes/a.md` → `notes/a`; unregistered names come back unchanged. */
export function stripNoteExtension(name: string): string {
  const ext = noteExtension(name)
  return ext ? name.slice(0, name.length - ext.length) : name
}

/** Text to search for a note's body: tags are not searchable content. */
export function searchableText(path: string, raw: string): string {
  const t = fileTypeOf(path)
  return t?.searchText ? t.searchText(raw) : raw
}

/** MIME type for serving or displaying a note by its name. */
export function mimeOfNote(path: string): string {
  return fileTypeOf(path)?.mime ?? 'application/octet-stream'
}

/** Whether new files of this type get a `date`/`source` frontmatter block. */
export function takesFrontmatter(path: string): boolean {
  return isMarkdownPath(path)
}

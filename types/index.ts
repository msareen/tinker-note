export interface FileTreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: FileTreeNode[]
  /** Unix timestamp (seconds) of the file's last modification. Present on file nodes; absent on folder nodes. */
  mtime?: number
  /** Size in bytes. Present on file nodes; absent on folder nodes. Lets a sync client
   *  spot a content difference without fetching the file. */
  size?: number
}

export interface FileContent {
  path: string
  content: string
  /** Unix timestamp (seconds) of the file's last modification — sourced from `fs.stat().mtimeMs`. */
  mtime: number
}

export interface SearchMatch {
  line: number
  text: string
}

export interface SearchResult {
  path: string
  matches: SearchMatch[]
}

export type ViewMode = 'view' | 'code'

/** How an HTML note is shown: rendered (read-only), edited in place, or as source. */
export type HtmlMode = 'rendered' | 'edit' | 'source'

export interface Tab {
  path: string
  isDirty: boolean
  content: string
  serverMtime?: number
}

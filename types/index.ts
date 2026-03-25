export interface FileTreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: FileTreeNode[]
  mtime?: number
}

export interface FileContent {
  path: string
  content: string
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

export type ViewMode = 'wysiwyg' | 'code'

export interface Tab {
  path: string
  isDirty: boolean
  content: string
}

'use client'

import type { Editor } from '@tiptap/react'

export interface ActiveEditorHandle {
  editor: Editor
  onAccept: (resultMarkdown: string) => void
}

const listeners = new Set<(h: ActiveEditorHandle | null) => void>()
let current: ActiveEditorHandle | null = null

export function setActiveEditor(handle: ActiveEditorHandle | null): void {
  current = handle
  for (const l of listeners) l(current)
}

export function getActiveEditor(): ActiveEditorHandle | null {
  return current
}

export function subscribeActiveEditor(
  listener: (h: ActiveEditorHandle | null) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

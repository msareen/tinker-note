import type { EditorView } from '@codemirror/view'

/** Insert text at the current cursor position in a CodeMirror EditorView. */
export function insertAtCursor(view: EditorView, text: string): void {
  const { state } = view
  const { from } = state.selection.main
  view.dispatch({
    changes: { from, insert: text },
    selection: { anchor: from + text.length },
  })
  view.focus()
}

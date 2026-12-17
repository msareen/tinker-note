import { parseTodo, todoShareMarkdown } from '@/connected-lib/src/todo'
import { stripNoteExtension } from '@/lib/fileTypes'

/**
 * What a share link is made from, for a note's plaintext: a todo becomes a readable page (its
 * title as the heading, a line of what is set, its details and steps; see `todoShareMarkdown`),
 * and any other note is shared as it is, titled by its file name. Every way of sharing goes
 * through this (the note menu, the Todo board, and the re-share after each save), so a link
 * doesn't change form depending on where the note was last saved.
 */
export function shareableContent(path: string, content: string, now = new Date()): { title: string; content: string } {
  const todo = parseTodo(path, content)
  if (todo) return { title: todo.title, content: todoShareMarkdown(todo, now) }
  return { title: stripNoteExtension(path.split('/').at(-1) ?? path), content }
}

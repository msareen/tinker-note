/**
 * What a share link is made from, for a note's plaintext. Shared by the app
 * (`lib/shareContent.ts`: the note menu, the Todo board, the re-share after each
 * save) and the CLI / MCP (`share.ts`), so a link doesn't change form depending
 * on which client last wrote the note. Browser-safe: imports nothing but the todo
 * format.
 */
import { parseTodo, todoShareMarkdown } from './todo.js'

/** `notes/a.md` → `a` (the note extensions are `.md`, `.html`, `.htm`). */
function noteName(path: string): string {
  const name = path.split('/').at(-1) ?? path
  return name.replace(/\.(md|html?)$/i, '')
}

/**
 * A todo becomes a readable page (its title as the heading, a line of what is
 * set, its details and steps; see `todoShareMarkdown`), and any other note is
 * shared as it is, titled by its file name.
 */
export function shareableContent(path: string, content: string, now = new Date()): { title: string; content: string } {
  const todo = parseTodo(path, content)
  if (todo) return { title: todo.title, content: todoShareMarkdown(todo, now) }
  return { title: noteName(path), content }
}

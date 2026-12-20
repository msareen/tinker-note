/**
 * How the open note is asked to print or export itself from outside the note
 * header: the Ctrl+Shift+P shortcut (`hooks/useAppShellCore.ts`) and the
 * desktop app's File menu. `components/layout/Breadcrumb.tsx` listens. Kept
 * apart from `exportNote.ts` so the shortcut doesn't load the print code.
 */
export const NOTE_COMMAND_EVENT = 'tinker:note-command'
export type NoteCommand = 'print' | 'export-pdf'

/** Asks the open note to print or export itself (nothing happens when no note is open). */
export function runNoteCommand(command: NoteCommand): void {
  window.dispatchEvent(new CustomEvent<NoteCommand>(NOTE_COMMAND_EVENT, { detail: command }))
}

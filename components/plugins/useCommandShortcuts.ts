import { useEffect, useMemo } from 'react'
import { usePluginStore } from '@/lib/plugins/registry'
import { matchesShortcut, parseShortcut, type ParsedShortcut } from '@/lib/plugins/shortcuts'

/**
 * Runs a plugin command when its shortcut is pressed. Listens in the capture phase so a focused
 * terminal (which swallows keystrokes) or editor can't hide the key from it.
 */
export function useCommandShortcuts(): void {
  const commands = usePluginStore((s) => s.commands)
  const bindings = useMemo(
    () =>
      commands.flatMap((c) => {
        const parsed = c.shortcut ? parseShortcut(c.shortcut) : null
        return parsed ? [{ command: c, parsed } as { command: typeof c; parsed: ParsedShortcut }] : []
      }),
    [commands],
  )

  useEffect(() => {
    if (bindings.length === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const hit = bindings.find((b) => matchesShortcut(e, b.parsed))
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      Promise.resolve()
        .then(() => hit.command.run())
        .catch((err) => console.error(`[plugins] command "${hit.command.qualifiedId}" failed:`, err))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [bindings])
}

import { useEffect, useLayoutEffect } from 'react'
import AppShell from '@/components/layout/AppShell'
import { StaticSessionProvider } from '@/lib/authClient'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useEditorStore } from '@/store/editorStore'
import { backend } from '@/lib/activeBackend'
import type { LocalWorkspaceInfo } from '../../shared/ipc'
import { useExternalChanges } from './useExternalChanges'

const WELCOME = 'Welcome.md'

/**
 * The editor with no account behind it: no session, no vault gate, no sync.
 * It is the same AppShell the web app mounts, talking to `LocalFsBackend`.
 */
function LocalEditor({ workspace }: { workspace: LocalWorkspaceInfo }) {
  const { openFile } = useOpenFile()
  const activeTabPath = useEditorStore((s) => s.activeTabPath)
  const key = `local-active:${workspace.id}`
  useExternalChanges()

  useLayoutEffect(() => {
    const first = workspace.file ?? localStorage.getItem(key)
    if (first) {
      void openFile(first)
      return
    }
    // First visit to this folder: show its Welcome note (the app writes one into a new,
    // empty notes folder) instead of a blank page.
    void backend().read(WELCOME).then((r) => { if (r.ok) void openFile(WELCOME) }, () => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeTabPath) localStorage.setItem(key, activeTabPath)
  }, [activeTabPath, key])

  useEffect(() => {
    // The window title follows the open note, with a marker when it has unsaved changes.
    const unsub = useEditorStore.subscribe((s) => {
      const tab = s.openTabs.find((t) => t.path === s.activeTabPath)
      document.title = tab ? `${tab.isDirty ? '● ' : ''}${tab.path.split('/').pop()} — Tinker Note` : 'Tinker Note'
    })
    return unsub
  }, [])

  return <AppShell />
}

export default function LocalApp({ workspace }: { workspace: LocalWorkspaceInfo }) {
  return (
    <StaticSessionProvider>
      <LocalEditor workspace={workspace} />
    </StaticSessionProvider>
  )
}

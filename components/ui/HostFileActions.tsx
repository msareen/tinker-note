'use client'

import type { FileActionTarget } from '@/src/host'
import { selectFileActions, usePluginStore } from '@/lib/plugins/registry'

/** The plugins' extra actions for a file or folder, as menu rows with a separator above; nothing on the web. */
export default function HostFileActions({ target, onDone, className }: { target: FileActionTarget; onDone: () => void; className?: string }) {
  const entries = usePluginStore((s) => s.fileActions)
  const actions = selectFileActions(entries, target)
  if (actions.length === 0) return null
  return (
    <>
      <hr className="border-[var(--border)] my-1" />
      {actions.map((a) => (
        <button
          key={a.id}
          data-testid={`file-action-${a.id}`}
          data-target={target.path}
          className={className ?? 'w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]'}
          onClick={(e) => {
            e.stopPropagation()
            onDone()
            void a.run()
          }}
        >
          {a.label}
        </button>
      ))}
    </>
  )
}

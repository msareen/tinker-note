'use client'

import { useEditorStore } from '@/store/editorStore'

export function RevalidationBar() {
  const isRevalidating = useEditorStore((s) => s.isRevalidating)
  if (!isRevalidating) return null
  return (
    <div className="fixed top-0 left-0 right-0 z-50 h-[3px] overflow-hidden">
      <div className="h-full w-full animate-revalidate bg-gradient-to-r from-transparent via-blue-400 to-transparent" />
    </div>
  )
}

'use client'

import { useMemo } from 'react'
import DOMPurify from 'isomorphic-dompurify'
import { Bell, Calendar, Cloud, Files, Folder, HardDrive, ListChecks, Puzzle, Settings, Terminal, type LucideIcon } from 'lucide-react'
import type { PluginIcon as PluginIconSpec } from '@/lib/plugins/types'

/**
 * Icon names a plugin may use. Names (not components) keep the plugin contract serialisable;
 * the app owns the set. An unknown name draws a puzzle piece rather than nothing.
 */
const NAMED: Record<string, LucideIcon> = {
  files: Files,
  folder: Folder,
  cloud: Cloud,
  disk: HardDrive,
  terminal: Terminal,
  tasks: ListChecks,
  bell: Bell,
  calendar: Calendar,
  puzzle: Puzzle,
  settings: Settings,
}

export default function PluginIcon({ icon, size = 22, strokeWidth = 1.8 }: { icon: PluginIconSpec; size?: number; strokeWidth?: number }) {
  const isSvg = icon.trimStart().startsWith('<svg')
  // A plugin-supplied SVG is untrusted markup: sanitize it as SVG only (no scripts, no foreign content).
  const svg = useMemo(
    () => (isSvg ? DOMPurify.sanitize(icon, { USE_PROFILES: { svg: true } }) : ''),
    [icon, isSvg],
  )
  if (isSvg) {
    return (
      <span
        aria-hidden
        className="inline-flex items-center justify-center [&>svg]:w-full [&>svg]:h-full"
        style={{ width: size, height: size }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    )
  }
  const Icon = NAMED[icon] ?? Puzzle
  return <Icon size={size} strokeWidth={strokeWidth} />
}

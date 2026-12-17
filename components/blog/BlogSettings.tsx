'use client'

import { useState, useEffect, useRef } from 'react'
import { Settings } from 'lucide-react'
import { Presence } from '@/lib/presence'

type Theme = 'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian'

function applyTheme(theme: Theme) {
  const root = document.documentElement
  root.classList.remove('dark', 'sepia', 'high-contrast', 'obsidian')
  if (theme === 'dark') {
    root.classList.add('dark')
  } else if (theme === 'sepia') {
    root.classList.add('sepia')
  } else if (theme === 'high-contrast') {
    root.classList.add('high-contrast')
  } else if (theme === 'obsidian') {
    root.classList.add('obsidian')
  } else if (theme === 'system') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      root.classList.add('dark')
    }
  }
}

export default function BlogSettings() {
  const [open, setOpen] = useState(false)
  const [theme, setTheme] = useState<Theme>('system')
  const [fontSize, setFontSize] = useState(16)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const t = (localStorage.getItem('theme') as Theme) ?? 'system'
    const fs = parseInt(localStorage.getItem('fontSize') ?? '16', 10)
    setTheme(t)
    setFontSize(fs)
    document.documentElement.style.setProperty('--blog-font-size', fs + 'px')
  }, [])

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    if (open) document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [open])

  function handleThemeChange(t: Theme) {
    setTheme(t)
    applyTheme(t)
    localStorage.setItem('theme', t)
  }

  function handleFontSizeChange(fs: number) {
    setFontSize(fs)
    document.documentElement.style.setProperty('--blog-font-size', fs + 'px')
    localStorage.setItem('fontSize', String(fs))
  }

  return (
    <div className="relative" ref={panelRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="p-1.5 rounded-sm text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
        title="Settings"
        aria-label="Blog settings"
      >
        <Settings size={16} />
      </button>

      <Presence show={open}>{() => (
        <div className="anim-menu absolute right-0 top-8 z-50 w-52 bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl p-3 text-sm">
          <h3 className="font-semibold mb-3 text-[var(--fg)]">Settings</h3>

          <div className="mb-3">
            <label className="block text-[var(--icon-muted)] mb-1 text-xs">Theme</label>
            <select
              value={theme}
              onChange={(e) => handleThemeChange(e.target.value as Theme)}
              className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1 text-[var(--fg)]"
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="obsidian">Obsidian</option>
              <option value="sepia">Sepia</option>
              <option value="high-contrast">High Contrast</option>
            </select>
          </div>

          <div>
            <label className="block text-[var(--icon-muted)] mb-1 text-xs">Font size</label>
            <select
              value={fontSize}
              onChange={(e) => handleFontSizeChange(parseInt(e.target.value, 10))}
              className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1 text-[var(--fg)]"
            >
              {[12, 14, 16, 18, 20].map((s) => (
                <option key={s} value={s}>{s}px</option>
              ))}
            </select>
          </div>
        </div>
      )}</Presence>
    </div>
  )
}

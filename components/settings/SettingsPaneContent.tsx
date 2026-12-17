'use client'

import { usePluginStore } from '@/lib/plugins/registry'
import { signOut, useSession } from '@/lib/authClient'
import { useCapabilities } from '@/lib/backend/context'
import { X, ImageIcon, Trash2, KeyRound, History, Laptop, ShieldCheck, Plug } from 'lucide-react'
import MediaManager from '@/components/media/MediaManager'
import UserManagement from '@/components/admin/UserManagement'
import { useVaultStore } from '@/store/vaultStore'

type Theme = 'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian'

interface Props {
  theme: Theme
  setTheme: (t: Theme) => void
  fontSize: number
  setFontSize: (n: number) => void
  spellCheckEnabled: boolean
  setSpellCheckEnabled: (v: boolean) => void
  showMediaManager: boolean
  setShowMediaManager: (v: boolean) => void
  onClose: () => void
  onOpenBlogConfig: () => void
  onOpenRecycleBin: () => void
  onOpenApiKeys: () => void
  onOpenMcp: () => void
  onOpenActivity: () => void
  onOpenDevices: () => void
  onOpenVaultSecurity: () => void
}

export default function SettingsPaneContent({
  theme, setTheme, fontSize, setFontSize,
  spellCheckEnabled, setSpellCheckEnabled,
  showMediaManager, setShowMediaManager,
  onClose, onOpenBlogConfig, onOpenRecycleBin, onOpenApiKeys, onOpenMcp, onOpenActivity,
  onOpenDevices, onOpenVaultSecurity,
}: Props) {
  // Only an account that has actually created a vault has devices/rotation
  // to manage — a plaintext-vault user (no .vault.json) sees neither section,
  // same opt-in-per-user philosophy as the rest of the E2EE design.
  const { data: session } = useSession()
  const hasVault = useVaultStore((s) => s.vault !== null)
  const pluginSections = usePluginStore((s) => s.settings)
  const caps = useCapabilities()
  // A vault stuck in `running` means notes exist in the old form — either an
  // enrollment never finished or a disable was interrupted. Say so here rather
  // than leave a half-encrypted vault to be discovered by accident.
  // Also flagged: switched back from server-managed but the key the server
  // held hasn't been rotated away yet.
  const unfinishedConversion = useVaultStore(
    (s) =>
      s.vault?.enrollment.state === 'running' ||
      (s.vault?.serverAccessRevokedAtGen !== undefined && s.vault.gen <= s.vault.serverAccessRevokedAtGen),
  )
  const resetVaultSkip = useVaultStore((s) => s.resetVaultSkip)
  if (showMediaManager) {
    return <MediaManager onBack={() => setShowMediaManager(false)} />
  }

  return (
    <div className="p-4 text-sm">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-semibold">Settings</h3>
        <button onClick={onClose} className="p-1 rounded-md hover:bg-[var(--tab-hover)] text-[var(--icon)] hover:text-[var(--fg)]" title="Close">
          <X size={16} />
        </button>
      </div>

      {/* Sections plugins add (the desktop app's Local mode and Desktop settings); the web app has none yet. */}
      {pluginSections.map((section) => (
        <div key={section.id} className="mb-3" data-testid={`host-section-${section.id}`}>
          {section.render()}
        </div>
      ))}

      <div className="mb-3">
        <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Theme</label>
        <select
          value={theme}
          onChange={(e) => setTheme(e.target.value as Theme)}
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-md px-2 py-1.5"
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
          <option value="obsidian">Obsidian</option>
          <option value="sepia">Sepia</option>
          <option value="high-contrast">High Contrast</option>
        </select>
      </div>

      <div className="mb-3">
        <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Font size</label>
        <select
          value={fontSize}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10)
            setFontSize(v)
            localStorage.setItem('fontSize', String(v))
          }}
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-md px-2 py-1.5"
        >
          {[12, 14, 16, 18].map((s) => (
            <option key={s} value={s}>{s}px</option>
          ))}
        </select>
      </div>

      <div className="mb-3">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={spellCheckEnabled}
            onChange={(e) => {
              const v = e.target.checked
              setSpellCheckEnabled(v)
              localStorage.setItem('spellCheckEnabled', String(v))
            }}
          />
          <span>Spell check</span>
        </label>
      </div>

      {caps.publish && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Blog</label>
          <div className="flex flex-col gap-1.5">
            <button
              onClick={() => { onOpenBlogConfig(); onClose() }}
              className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
            >
              <span>Configure Blog</span>
              <span className="text-[var(--icon-muted)]">→</span>
            </button>
          </div>
        </div>
      )}

      {caps.media && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Media</label>
          <button
            onClick={() => setShowMediaManager(true)}
            className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              <ImageIcon size={12} />
              Manage Media
            </span>
            <span className="text-[var(--icon-muted)]">→</span>
          </button>
        </div>
      )}

      {caps.recycle && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Recycle Bin</label>
          <button
            onClick={() => { onOpenRecycleBin(); onClose() }}
            className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              <Trash2 size={12} />
              Open Recycle Bin
            </span>
            <span className="text-[var(--icon-muted)]">→</span>
          </button>
        </div>
      )}

      <div className="mb-3 pt-3 border-t border-[var(--border)]">
        <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Activity</label>
        <button
          onClick={() => { onOpenActivity(); onClose() }}
          className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
        >
          <span className="flex items-center gap-1.5">
            <History size={12} />
            Recent changes
          </span>
          <span className="text-[var(--icon-muted)]">→</span>
        </button>
      </div>

      {caps.vault && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">API Keys</label>
          <button
            onClick={() => { onOpenApiKeys(); onClose() }}
            className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              <KeyRound size={12} />
              Manage API Keys
            </span>
            <span className="text-[var(--icon-muted)]">→</span>
          </button>
        </div>
      )}

      {caps.vault && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">MCP</label>
          <button
            onClick={() => { onOpenMcp(); onClose() }}
            className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              <Plug size={12} />
              Connect coding agents
            </span>
            <span className="text-[var(--icon-muted)]">→</span>
          </button>
        </div>
      )}

      {caps.vault && hasVault && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Vault</label>
          <div className="flex flex-col gap-1.5">
            <button
              onClick={() => { onOpenDevices(); onClose() }}
              className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
            >
              <span className="flex items-center gap-1.5">
                <Laptop size={12} />
                Devices
              </span>
              <span className="text-[var(--icon-muted)]">→</span>
            </button>
            <button
              onClick={() => { onOpenVaultSecurity(); onClose() }}
              className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
            >
              <span className="flex items-center gap-1.5">
                <ShieldCheck size={12} />
                Vault Security
              </span>
              {unfinishedConversion ? (
                <span className="text-warning">Action needed →</span>
              ) : (
                <span className="text-[var(--icon-muted)]">→</span>
              )}
            </button>
          </div>
        </div>
      )}

      {caps.vault && !hasVault && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Vault</label>
          <button
            onClick={() => { resetVaultSkip(); onClose() }}
            className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
          >
            <span className="flex items-center gap-1.5">
              <ShieldCheck size={12} />
              Enable encryption
            </span>
            <span className="text-[var(--icon-muted)]">→</span>
          </button>
        </div>
      )}

      <UserManagement />

      {session?.user?.email && (
        <div className="mb-3 pt-3 border-t border-[var(--border)]">
          <div className="mb-2 min-w-0" data-testid="settings-account">
            {session.user.name && (
              <div className="text-sm font-medium truncate" title={session.user.name} data-testid="settings-user-name">
                {session.user.name}
              </div>
            )}
            <div className="text-[var(--icon-muted)] text-xs truncate" title={session.user.email}>
              {session.user.email}
            </div>
          </div>
          <button
            onClick={() => signOut({ callbackUrl: '/login' })}
            className="w-full text-xs py-1.5 px-2 rounded-md hover:bg-danger/10 text-danger border border-danger/30"
          >
            Sign out
          </button>
        </div>
      )}

      <div className="pt-3 border-t border-[var(--border)] text-xs text-muted text-center">
        tinker-note<br />v{__APP_VERSION__}
      </div>
    </div>
  )
}

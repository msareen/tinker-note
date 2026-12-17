'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, Check, Puzzle, Search, ShieldCheck, X } from 'lucide-react'
import { backend } from '@/lib/activeBackend'
import {
  actionsFor, describePermission, filterCatalog, listCatalog, needsPermissionConfirm,
  type CatalogAction, type CatalogEntry,
} from '@/lib/plugins/catalog'
import { usePluginStore } from '@/lib/plugins/registry'
import { usePageStore } from '@/store/pageStore'
import { useToast } from '@/store/toastStore'
import { changePluginState, usePluginStatesStore } from './pluginStateHost'
import { Presence } from '@/lib/presence'

const LABEL: Record<CatalogAction, string> = { install: 'Install', enable: 'Enable', disable: 'Disable', remove: 'Remove' }

function statusOf(e: CatalogEntry): { text: string; tone: string } {
  if (e.core) return { text: 'Built in · always on', tone: 'text-[var(--muted)]' }
  if (e.status === 'unavailable') return { text: `Unavailable: ${e.note ?? 'not supported here'}`, tone: 'text-[var(--muted)]' }
  if (e.status === 'error') return { text: `Failed to start${e.note ? `: ${e.note}` : ''}`, tone: 'text-danger' }
  if (e.state === 'removed') return { text: 'Not installed', tone: 'text-[var(--muted)]' }
  if (e.state === 'disabled') return { text: 'Installed · off', tone: 'text-[var(--muted)]' }
  return { text: 'Installed · on', tone: 'text-accent' }
}

/** Installing shows what the plugin may do and asks first, so the trust decision is explicit even for built-ins. */
function InstallDialog({ entry, onConfirm, onCancel }: { entry: CatalogEntry; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="anim-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-black/40" role="dialog" aria-modal="true" aria-label={`Install ${entry.name}`}>
      <div className="anim-pop w-[26rem] max-w-[92vw] rounded-lg border border-[var(--border)] bg-[var(--bg)] p-4 shadow-xl" data-testid="plugin-install-dialog">
        <h3 className="text-sm font-semibold mb-1">Install {entry.name}?</h3>
        <p className="text-xs text-[var(--muted)] mb-3">This plugin will be able to:</p>
        <ul className="mb-3 space-y-1.5">
          {entry.permissions.map((p) => (
            <li key={p} className="flex items-start gap-2 text-sm" data-testid={`permission-${p}`}>
              <ShieldCheck size={14} className="mt-0.5 shrink-0 text-accent" />
              {describePermission(p)}
            </li>
          ))}
        </ul>
        <p className="text-xs text-[var(--muted)] mb-4">
          A plugin runs as part of the app and can use what it is given. {entry.name} is published with Tinker Note by {entry.author}.
        </p>
        <div className="flex justify-end gap-2">
          <button className="px-3 py-1.5 text-xs rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)]" onClick={onCancel} data-testid="plugin-install-cancel">Cancel</button>
          <button className="px-3 py-1.5 text-xs rounded-md bg-[var(--accent)] text-[var(--accent-fg)]" onClick={onConfirm} data-testid="plugin-install-confirm">Install</button>
        </div>
      </div>
    </div>
  )
}

/** Removing asks one more thing: whether the plugin's saved data goes too (kept by default). */
function RemoveDialog({ entry, canDeleteData, onConfirm, onCancel }: { entry: CatalogEntry; canDeleteData: boolean; onConfirm: (deleteData: boolean) => void; onCancel: () => void }) {
  const [deleteData, setDeleteData] = useState(false)
  return (
    <div className="anim-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-black/40" role="dialog" aria-modal="true" aria-label={`Remove ${entry.name}`}>
      <div className="anim-pop w-[26rem] max-w-[92vw] rounded-lg border border-[var(--border)] bg-[var(--bg)] p-4 shadow-xl" data-testid="plugin-remove-dialog">
        <h3 className="text-sm font-semibold mb-2">Remove {entry.name}?</h3>
        <p className="text-xs text-[var(--muted)] mb-3">It stops running and leaves your ribbon. You can install it again any time.</p>
        {canDeleteData && (
          <label className="flex items-start gap-2 text-sm mb-4 cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} data-testid="plugin-remove-delete-data" />
            <span>
              Also delete the data it saved in this vault
              <span className="block text-xs text-[var(--muted)]">Leave this off to keep it for if you reinstall.</span>
            </span>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button className="px-3 py-1.5 text-xs rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)]" onClick={onCancel} data-testid="plugin-remove-cancel">Cancel</button>
          <button className="px-3 py-1.5 text-xs rounded-md bg-danger text-white" onClick={() => onConfirm(deleteData)} data-testid="plugin-remove-confirm">Remove</button>
        </div>
      </div>
    </div>
  )
}

function Card({ entry, busy, onAction }: { entry: CatalogEntry; busy: boolean; onAction: (a: CatalogAction) => void }) {
  const status = statusOf(entry)
  const actions = actionsFor(entry)
  return (
    <li className="rounded-lg border border-[var(--border)] p-3.5 bg-[var(--sidebar-bg)]" data-testid={`plugin-card-${entry.id}`} data-state={entry.state} data-status={entry.status}>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 shrink-0 rounded-md p-2 bg-[var(--bg)] text-accent"><Puzzle size={18} /></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h3 className="text-sm font-semibold">{entry.name}</h3>
            <span className="text-xs text-[var(--muted)]">v{entry.version} · {entry.author}</span>
          </div>
          {entry.description && <p className="text-sm text-[var(--muted)] mt-0.5">{entry.description}</p>}
          <p className={`text-xs mt-1.5 ${status.tone}`} data-testid={`plugin-status-${entry.id}`}>{status.text}</p>
          {entry.permissions.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {entry.permissions.map((p) => (
                <li key={p} className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                  <ShieldCheck size={11} /> {describePermission(p)}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {actions.map((a) => (
            <button
              key={a}
              disabled={busy}
              onClick={() => onAction(a)}
              data-testid={`plugin-action-${entry.id}-${a}`}
              className={`px-3 py-1.5 text-xs rounded-md disabled:opacity-50 ${
                a === 'install' || a === 'enable' ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'border border-[var(--border)] hover:bg-[var(--tab-hover)]'
              }`}
            >
              {LABEL[a]}
            </button>
          ))}
        </div>
      </div>
    </li>
  )
}

/** Browse, install, switch off and remove the plugins this app ships with. The catalog is fixed: nothing is downloaded. */
export default function MarketplacePage() {
  const records = usePluginStore((s) => s.records)
  const states = usePluginStatesStore((s) => s.states)
  const close = usePageStore((s) => s.close)
  const toast = useToast()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ entry: CatalogEntry; action: 'install' | 'remove' } | null>(null)

  const entries = useMemo(() => listCatalog(records, states), [records, states])
  const shown = useMemo(() => filterCatalog(entries, query), [entries, query])
  const canDeleteData = backend().capabilities.pluginData

  async function run(entry: CatalogEntry, action: CatalogAction, opts?: { deleteData?: boolean }) {
    setBusy(true)
    setError(null)
    try {
      await changePluginState(entry.id, action, opts)
      toast.info(`${entry.name}: ${action === 'install' ? 'installed' : action === 'remove' ? 'removed' : action === 'enable' ? 'enabled' : 'disabled'}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.')
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  function onAction(entry: CatalogEntry, action: CatalogAction) {
    if (needsPermissionConfirm(action, entry)) setConfirm({ entry, action: 'install' })
    else if (action === 'remove') setConfirm({ entry, action: 'remove' })
    else void run(entry, action)
  }

  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="marketplace">
      <div className="flex items-center gap-3 px-5 py-3 border-b border-[var(--border)]">
        <Puzzle size={18} className="text-accent" />
        <h2 className="text-base font-semibold mr-auto">Plugins</h2>
        <button className="p-1.5 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)]" onClick={close} title="Close" aria-label="Close plugins" data-testid="marketplace-close">
          <X size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 py-4">
          <p className="text-sm text-[var(--muted)] mb-3">
            These plugins come with Tinker Note. Installing one switches it on for this vault, on every device you sign in on.
          </p>
          <div className="relative mb-4">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--icon-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search plugins"
              aria-label="Search plugins"
              data-testid="marketplace-search"
              className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] pl-8 pr-3 py-1.5 text-sm outline-hidden focus:border-[var(--accent)]"
            />
          </div>
          {error && (
            <p className="mb-3 flex items-start gap-2 text-xs text-danger" role="alert" data-testid="marketplace-error">
              <AlertTriangle size={14} className="mt-px shrink-0" /> {error}
            </p>
          )}
          {shown.length === 0 ? (
            <p className="text-sm text-[var(--muted)] py-8 text-center" data-testid="marketplace-empty">
              {entries.length === 0 ? 'No plugins yet.' : `No plugin matches “${query}”.`}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {shown.map((e) => (
                <Card key={e.id} entry={e} busy={busy} onAction={(a) => onAction(e, a)} />
              ))}
            </ul>
          )}
          <p className="mt-5 flex items-center gap-1.5 text-xs text-[var(--muted)]"><Check size={12} /> Plugins you remove can be installed again; their saved data is kept unless you delete it.</p>
        </div>
      </div>
      <Presence value={confirm?.action === 'install' && confirm}>{(confirm) => (
        <InstallDialog entry={confirm.entry} onCancel={() => setConfirm(null)} onConfirm={() => void run(confirm.entry, 'install')} />
      )}</Presence>
      <Presence value={confirm?.action === 'remove' && confirm}>{(confirm) => (
        <RemoveDialog
          entry={confirm.entry}
          canDeleteData={canDeleteData && confirm.entry.permissions.includes('storage')}
          onCancel={() => setConfirm(null)}
          onConfirm={(deleteData) => void run(confirm.entry, 'remove', { deleteData })}
        />
      )}</Presence>
    </div>
  )
}

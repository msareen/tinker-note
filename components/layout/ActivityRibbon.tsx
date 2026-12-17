'use client'

import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  DndContext,
  MouseSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import PluginIcon from '@/components/plugins/PluginIcon'
import { useActiveBottomView } from '@/components/plugins/BottomPanelHost'
import { useActiveSidebarView } from '@/components/plugins/SidebarViewHost'
import { usePluginStore } from '@/lib/plugins/registry'
import { applySavedOrder, moveWithinGroup, nudgeWithinGroup } from '@/lib/plugins/ribbonOrder'
import type { RegisteredRibbonItem } from '@/lib/plugins/types'
import { useEditorStore } from '@/store/editorStore'
import { useBottomPanelStore } from '@/store/bottomPanelStore'
import { useRibbonStore } from '@/store/ribbonStore'
import { PAGE_RIBBON_ITEM, pageView, usePageStore, viewPage } from '@/store/pageStore'
import RibbonBadge, { withBadge } from './RibbonBadge'

type Group = 'top' | 'bottom'

interface ButtonProps {
  item: RegisteredRibbonItem
  active: boolean
  busy: boolean
  /** Where a drop indicator is drawn while another icon is dragged over this one. */
  indicator: 'before' | 'after' | null
  onSelect: () => void
  onNudge: (delta: -1 | 1) => void
}

function RibbonButton({ item, active, busy, indicator, onSelect, onNudge }: ButtonProps) {
  const data = { group: item.group }
  const drag = useDraggable({ id: item.qualifiedId, data })
  const drop = useDroppable({ id: item.qualifiedId, data })
  const ref = (node: HTMLButtonElement | null) => {
    drag.setNodeRef(node)
    drop.setNodeRef(node)
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    onNudge(e.key === 'ArrowUp' ? -1 : 1)
  }

  return (
    <button
      {...drag.attributes}
      {...drag.listeners}
      ref={ref}
      type="button"
      data-testid={`activity-${item.id}`}
      data-ribbon-item={item.qualifiedId}
      aria-pressed={active}
      aria-label={withBadge(item.title, item.badge)}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      title={withBadge(item.title, item.badge)}
      disabled={busy}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      style={{ transform: CSS.Translate.toString(drag.transform), zIndex: drag.isDragging ? 20 : undefined }}
      className={`group relative flex items-center justify-center w-12 h-11 transition-colors ${
        drag.isDragging ? 'opacity-60 cursor-grabbing' : ''
      } ${
        active
          ? 'text-[var(--accent)] cursor-default'
          : item.group === 'bottom'
            ? // Plugin management is drawn apart from the views above it, and from user settings.
              'text-[var(--accent)]'
            : 'text-[var(--icon)] hover:text-[var(--fg)]'
      }`}
    >
      {/* The active item carries the accent bar on its left edge, like VS Code's current view. */}
      {active && <span className="anim-grow-y absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-[var(--accent)]" />}
      {indicator && (
        <span
          aria-hidden
          data-testid="ribbon-drop-indicator"
          className={`absolute left-2 right-2 h-0.5 rounded-sm bg-[var(--accent)] ${indicator === 'before' ? 'top-0' : 'bottom-0'}`}
        />
      )}
      {/* Only the icon is dimmed at rest, so a badge stays at full strength. */}
      <span className={`relative flex transition-[opacity,scale] duration-150 group-active:scale-90 ${active ? '' : item.group === 'bottom' ? 'opacity-70 group-hover:opacity-100' : 'opacity-60 group-hover:opacity-100'}`}>
        <PluginIcon icon={item.icon} strokeWidth={active ? 2.2 : 1.8} />
      </span>
      <RibbonBadge badge={item.badge} className="top-1 right-1.5" />
    </button>
  )
}

/**
 * The narrow icon strip at the window's left edge, as in VS Code. Items come from the plugin
 * registry: a view button opens its view in the sidebar (and a second click on the open one
 * collapses the sidebar); a mode button just runs. Icons can be dragged to a new place within
 * their group, or moved with Alt+Up/Down; the order is remembered.
 */
export default function ActivityRibbon() {
  const ribbon = usePluginStore((s) => s.ribbon)
  const order = useRibbonStore((s) => s.order)
  const setOrder = useRibbonStore((s) => s.setOrder)
  const setActiveView = useRibbonStore((s) => s.setActiveView)
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen)
  const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen)
  const shownView = useActiveSidebarView()
  const views = usePluginStore((s) => s.views)
  const bottomOpen = useBottomPanelStore((s) => s.open)
  const toggleBottom = useBottomPanelStore((s) => s.toggle)
  const shownBottom = useActiveBottomView()
  const openPage = usePageStore((s) => s.page)
  const togglePage = usePageStore((s) => s.toggle)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState<{ activeId: string | null; overId: string | null }>({ activeId: null, overId: null })
  const justDragged = useRef(false)

  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }))

  const groups = useMemo(() => {
    const pick = (g: Group) => applySavedOrder(ribbon.filter((i) => i.group === g), order)
    return { top: pick('top'), bottom: pick('bottom') } satisfies Record<Group, RegisteredRibbonItem[]>
  }, [ribbon, order])

  if (ribbon.length === 0) return null

  const idsOf = (g: Group) => groups[g].map((i) => i.qualifiedId)
  const groupOf = (id: string | null): Group | undefined => ribbon.find((i) => i.qualifiedId === id)?.group

  const locationOf = (item: RegisteredRibbonItem) => views.find((v) => v.qualifiedId === item.view)?.location

  const isActive = (item: RegisteredRibbonItem) => {
    if (item.active === true) return true
    if (openPage && PAGE_RIBBON_ITEM[openPage] === item.qualifiedId) return true
    if (item.view === undefined) return false
    if (locationOf(item) === 'page') return pageView(openPage) === item.view
    return locationOf(item) === 'bottom'
      ? bottomOpen && shownBottom?.qualifiedId === item.view
      : sidebarOpen && shownView?.qualifiedId === item.view
  }

  async function select(item: RegisteredRibbonItem) {
    // A click that ends a drag is not a selection.
    if (justDragged.current || busy) return
    if (item.view && locationOf(item) === 'bottom') {
      toggleBottom(item.view)
    } else if (item.view && locationOf(item) === 'page') {
      togglePage(viewPage(item.view))
    } else if (item.view) {
      if (sidebarOpen && shownView?.qualifiedId === item.view) {
        setSidebarOpen(false)
      } else {
        setActiveView(item.view)
        setSidebarOpen(true)
      }
    }
    if (item.onSelect && !item.active) {
      setBusy(true)
      try { await item.onSelect() } finally { setBusy(false) }
    }
  }

  function onDragStart(e: DragStartEvent) {
    setDrag({ activeId: String(e.active.id), overId: null })
  }
  function onDragOver(e: DragOverEvent) {
    const over = e.over ? String(e.over.id) : null
    // Only within a group: a different group's icon is not a drop target.
    setDrag((d) => ({ ...d, overId: over && groupOf(over) === groupOf(d.activeId) ? over : null }))
  }
  function onDragEnd(e: DragEndEvent) {
    const from = String(e.active.id)
    const to = e.over ? String(e.over.id) : null
    setDrag({ activeId: null, overId: null })
    justDragged.current = true
    setTimeout(() => { justDragged.current = false }, 0)
    const g = groupOf(from)
    if (!to || to === from || !g || groupOf(to) !== g) return
    setOrder(moveWithinGroup(order, idsOf(g), from, to))
  }

  const indicatorFor = (g: Group, id: string): 'before' | 'after' | null => {
    if (!drag.activeId || drag.overId !== id || drag.activeId === id) return null
    const ids = idsOf(g)
    return ids.indexOf(drag.activeId) < ids.indexOf(id) ? 'after' : 'before'
  }

  const renderGroup = (g: Group) =>
    groups[g].map((item) => (
      <RibbonButton
        key={item.qualifiedId}
        item={item}
        active={isActive(item)}
        busy={busy}
        indicator={indicatorFor(g, item.qualifiedId)}
        onSelect={() => void select(item)}
        onNudge={(delta) => setOrder(nudgeWithinGroup(order, idsOf(g), item.qualifiedId, delta))}
      />
    ))

  return (
    <nav
      aria-label="Activity"
      data-testid="activity-ribbon"
      className="flex flex-col items-center py-2 w-12 shrink-0 border-r border-[var(--border)] bg-[var(--sidebar-bg)]"
    >
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd}>
        <div className="flex flex-col items-center gap-1">{renderGroup('top')}</div>
        <div className="flex-1" />
        {groups.bottom.length > 0 && (
          <div className="flex flex-col items-center gap-1 pt-2 border-t border-[var(--border)]">{renderGroup('bottom')}</div>
        )}
      </DndContext>
    </nav>
  )
}

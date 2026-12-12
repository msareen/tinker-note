/**
 * The user's saved ribbon order: a flat list of qualified ids. It is deliberately forgiving:
 *  - ids of plugins that are not registered right now (disabled, unavailable here) stay in the
 *    list, so switching a plugin off and on again restores its position;
 *  - a newly registered id that was never saved lands after every saved one, by its own `order`;
 *  - groups (top/bottom) are sorted independently, so one list serves both.
 */

interface Orderable {
  qualifiedId: string
  order: number
}

/** `items` sorted by the saved list first, then (for ids never saved) by `order` and id. */
export function applySavedOrder<T extends Orderable>(items: T[], saved: string[]): T[] {
  const rank = new Map<string, number>()
  saved.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i)
  })
  return [...items].sort((a, b) => {
    const ra = rank.get(a.qualifiedId)
    const rb = rank.get(b.qualifiedId)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return a.order - b.order || a.qualifiedId.localeCompare(b.qualifiedId)
  })
}

/**
 * The new saved list after dragging `fromId` onto `toId`. `visibleIds` is the group as the user
 * sees it now (already ordered). Only the slots those ids occupy are rewritten, so ids that are
 * not visible, and the other group's ids, keep their places in the list.
 */
export function moveWithinGroup(saved: string[], visibleIds: string[], fromId: string, toId: string): string[] {
  const from = visibleIds.indexOf(fromId)
  const to = visibleIds.indexOf(toId)
  if (from === -1 || to === -1 || from === to) return normalise(saved, visibleIds)

  const next = [...visibleIds]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)

  const full = normalise(saved, visibleIds)
  const visible = new Set(visibleIds)
  let k = 0
  return full.map((id) => (visible.has(id) ? next[k++] : id))
}

/** `saved` without duplicates, with any visible id it lacks appended in the order shown. */
function normalise(saved: string[], visibleIds: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of saved) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const id of visibleIds) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/** Drops `id` one place up (-1) or down (+1) within its group; returns the list unchanged at an edge. */
export function nudgeWithinGroup(saved: string[], visibleIds: string[], id: string, delta: -1 | 1): string[] {
  const i = visibleIds.indexOf(id)
  const target = visibleIds[i + delta]
  if (i === -1 || target === undefined) return normalise(saved, visibleIds)
  return moveWithinGroup(saved, visibleIds, id, target)
}

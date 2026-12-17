import type { RibbonBadge as Badge } from '@/lib/plugins/types'

/** The count a plugin puts on its ribbon icon (`RibbonItemHandle.setBadge`), top right of the icon. */
export default function RibbonBadge({ badge, className = '' }: { badge: Badge | undefined; className?: string }) {
  if (!badge || badge.count <= 0) return null
  return (
    <span
      aria-hidden
      data-testid="ribbon-badge"
      data-tone={badge.tone ?? 'accent'}
      className={`pointer-events-none absolute min-w-4 h-4 px-1 rounded-full text-[10px] font-semibold leading-4 text-center text-white tabular-nums ring-2 ring-[var(--sidebar-bg)] ${className}`}
      style={{ background: badge.tone === 'danger' ? 'var(--color-danger, #ef4444)' : 'var(--accent)' }}
    >
      {badge.count > 99 ? '99+' : badge.count}
    </span>
  )
}

/** The item's name with its badge, for `aria-label` and the hover title. */
export function withBadge(title: string, badge: Badge | undefined): string {
  if (!badge || badge.count <= 0) return title
  return `${title} (${badge.label ?? badge.count})`
}

export interface Bounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}
export interface Display {
  x: number
  y: number
  width: number
  height: number
}

export const DEFAULT_BOUNDS: Bounds = { width: 1280, height: 820 }
const MIN_W = 640
const MIN_H = 420

/**
 * Restores saved bounds only if the window would still be reachable: a
 * monitor that was unplugged since the last run must not strand the window
 * off screen.
 */
export function sanitizeBounds(saved: Partial<Bounds> | null | undefined, displays: Display[]): Bounds {
  if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') return { ...DEFAULT_BOUNDS }
  const width = Math.max(MIN_W, Math.round(saved.width))
  const height = Math.max(MIN_H, Math.round(saved.height))
  const out: Bounds = { width, height, maximized: saved.maximized === true }
  if (typeof saved.x === 'number' && typeof saved.y === 'number') {
    const visible = displays.some((d) => saved.x! + 80 < d.x + d.width && saved.x! + width - 80 > d.x && saved.y! >= d.y - 8 && saved.y! + 40 < d.y + d.height)
    if (visible) {
      out.x = Math.round(saved.x)
      out.y = Math.round(saved.y)
    }
  }
  return out
}

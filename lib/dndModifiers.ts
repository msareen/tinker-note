import type { Modifier } from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'

// Centers the drag overlay on the pointer instead of dnd-kit's default, which
// pins the overlay to the dragged element's top-left. With a full-width row
// grabbed anywhere but its top-left corner, that default makes the ghost label
// float away from the cursor/finger by the initial grab offset — the "gap
// between the ghost and where I'm actually dragging" confusion. Apply this on
// the <DragOverlay> (not the DndContext) so only the ghost moves, not the row.
export const snapCenterToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!draggingNodeRect || !activatorEvent) return transform
  const coords = getEventCoordinates(activatorEvent)
  if (!coords) return transform
  const offsetX = coords.x - draggingNodeRect.left
  const offsetY = coords.y - draggingNodeRect.top
  return {
    ...transform,
    x: transform.x + offsetX - draggingNodeRect.width / 2,
    y: transform.y + offsetY - draggingNodeRect.height / 2,
  }
}

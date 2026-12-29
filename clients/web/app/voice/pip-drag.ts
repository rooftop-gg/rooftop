// Retain the drop point while the stage hides and recreates the miniature.
// CSS keeps it reachable across window resizes and orientation changes.
let position: { x: number; y: number } | undefined

export function enablePipDrag(el: HTMLElement, onReturn: () => void): void {
  const place = (point: { x: number; y: number }): void => {
    el.style.setProperty('--pip-x', `${point.x}px`)
    el.style.setProperty('--pip-y', `${point.y}px`)
    el.classList.add('placed')
  }
  if (position) place(position)
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined
  let suppressClick = false
  el.addEventListener('pointerdown', (ev) => {
    if (drag || !ev.isPrimary || ev.button !== 0 || (ev.target as Element).closest('button')) return
    suppressClick = false
    const rect = el.getBoundingClientRect()
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, left: rect.left, top: rect.top, moved: false }
    el.setPointerCapture(ev.pointerId)
  })
  el.addEventListener('pointermove', (ev) => {
    if (!drag || drag.id !== ev.pointerId) return
    const dx = ev.clientX - drag.x
    const dy = ev.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 6) return
    drag.moved = true
    el.classList.add('dragging')
    place({ x: drag.left + dx, y: drag.top + dy })
  })
  const finish = (ev: PointerEvent): void => {
    if (!drag || drag.id !== ev.pointerId) return
    if (drag.moved) {
      const rect = el.getBoundingClientRect()
      position = { x: rect.left, y: rect.top }
      place(position)
      suppressClick = true
    }
    drag = undefined
    el.classList.remove('dragging')
  }
  el.addEventListener('pointerup', finish)
  el.addEventListener('pointercancel', finish)
  el.addEventListener('lostpointercapture', finish)
  el.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('button')) return
    if (!suppressClick || ev.detail === 0) onReturn()
    suppressClick = false
  })
}

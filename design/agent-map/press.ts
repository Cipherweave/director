// A drag that selected text is not a press. Words left selected elsewhere never block one.
let from = { x: 0, y: 0 }
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (e) => {
      from = { x: e.clientX, y: e.clientY }
    },
    true
  )
}
export const picked = (e: { detail: number; clientX: number; clientY: number }) =>
  e.detail > 0 &&
  Math.abs(e.clientX - from.x) + Math.abs(e.clientY - from.y) > 4 &&
  !!getSelection()?.toString()

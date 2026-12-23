import { useEffect } from 'react'
import { held, onMac } from './mac-keys'
import { getPrefs, setZoom, stepZoom, zoomOf, type PanelId } from './panel-prefs'

const where: [string, PanelId][] = [
  ['.sys-c', 'limits'],
  ['.sys-a', 'sys'],
  ['.am-list', 'list'],
  ['.am-toolbar, .am-tree', 'map'],
  ['.chat', 'chat']
]
/** The panel a part of the page belongs to. */
export function panelAt(el: EventTarget | null): PanelId | undefined {
  if (!(el instanceof Element)) {
    return
  }
  return where.find(([css]) => el.closest(css))?.[1]
}
function change(id: PanelId, way: 1 | -1 | 0) {
  const now = zoomOf(getPrefs(), id)
  setZoom(id, stepZoom(now, way))
}
const free = () => !!document.querySelector('.settings-page, dialog[open]')
/**
 * Ctrl + and Ctrl - and Ctrl 0 and Ctrl + wheel change the text size of the panel under the mouse.
 * They are taken first, so a terminal never receives them: the program inside sees nothing.
 */
export function usePanelKeys() {
  useEffect(() => {
    let under: { x: number; y: number } | null = null
    let sum = 0
    const move = (e: PointerEvent) => (under = { x: e.clientX, y: e.clientY })
    const key = (e: KeyboardEvent) => {
      if (!(held(e) || (e.metaKey && !onMac())) || e.altKey || free()) {
        return
      }
      const way = '=+'.includes(e.key) ? 1 : '-_'.includes(e.key) ? -1 : e.key === '0' ? 0 : 2
      const id = under && panelAt(document.elementFromPoint(under.x, under.y))
      if (way === 2 || e.key.length !== 1 || !id) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      change(id, way)
    }
    const wheel = (e: WheelEvent) => {
      const id = panelAt(e.target)
      if (!e.ctrlKey || !id || free()) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      sum += e.deltaY
      if (Math.abs(sum) >= 50) {
        change(id, sum < 0 ? 1 : -1)
        sum = 0
      }
    }
    addEventListener('pointermove', move, true)
    addEventListener('pointerdown', move, true)
    addEventListener('keydown', key, true)
    addEventListener('wheel', wheel, { capture: true, passive: false })
    return () => {
      removeEventListener('pointermove', move, true)
      removeEventListener('pointerdown', move, true)
      removeEventListener('keydown', key, true)
      removeEventListener('wheel', wheel, true)
    }
  }, [])
}

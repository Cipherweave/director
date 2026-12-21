import { useSyncExternalStore } from 'react'

export const PANELS = [
  { id: 'chat', label: 'Chat and terminal' },
  { id: 'map', label: 'Agent map' },
  { id: 'list', label: 'Checklist' },
  { id: 'sys', label: 'Computer' },
  { id: 'limits', label: 'Limits' }
] as const
export type PanelId = (typeof PANELS)[number]['id']
export const STEPS = [70, 80, 90, 100, 110, 125, 150, 175, 200]
export type PanelPrefs = { big: PanelId | ''; zoom: Partial<Record<PanelId, number>> }

const ids = PANELS.map((p) => p.id as string)
/** What a stored value may be: anything else is dropped, never trusted. */
export function parsePrefs(text: string | null): PanelPrefs {
  const out: PanelPrefs = { big: '', zoom: {} }
  try {
    const raw = JSON.parse(text || '{}')
    if (typeof raw.big === 'string' && ids.includes(raw.big)) {
      out.big = raw.big as PanelId
    }
    for (const id of ids) {
      const z = raw.zoom?.[id]
      if (STEPS.includes(z) && z !== 100) {
        out.zoom[id as PanelId] = z
      }
    }
  } catch {
    // A damaged value is the same as none.
  }
  return out
}
/** One step up or down the list; 0 goes back to 100. */
export function stepZoom(now: number, way: 1 | -1 | 0) {
  if (!way) {
    return 100
  }
  const i = STEPS.indexOf(now)
  const from = i < 0 ? STEPS.indexOf(100) : i
  return STEPS[Math.max(0, Math.min(STEPS.length - 1, from + way))]
}

const key = 'director-panels'
const listeners = new Set<() => void>()
let state: PanelPrefs | undefined
function stored() {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function read() {
  state ??= parsePrefs(stored())
  return state
}
/** The text size of one panel as a percent. */
export const zoomOf = (p: PanelPrefs, id: PanelId) => p.zoom[id] ?? 100
function paint(p: PanelPrefs) {
  if (typeof document === 'undefined') {
    return
  }
  const root = document.documentElement
  const vars = { chat: '--zc', map: '--zm', list: '--zl', sys: '--zs', limits: '--zk' } as const
  for (const { id } of PANELS) {
    root.style.setProperty(vars[id], String(zoomOf(p, id) / 100))
  }
  root.dataset.big = p.big
}
export function setPrefs(next: PanelPrefs) {
  state = next
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // Storage that is full or switched off: the choice holds until the window closes.
  }
  paint(next)
  listeners.forEach((f) => f())
}
export function setZoom(id: PanelId, percent: number) {
  const prefs = read()
  const zoom = { ...prefs.zoom }
  if (percent === 100) {
    delete zoom[id]
  } else {
    zoom[id] = percent
  }
  setPrefs({ ...prefs, zoom })
}
export const setBig = (big: PanelId | '') => setPrefs({ ...read(), big })
export const getPrefs = read
export function subscribe(f: () => void) {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const usePanelPrefs = () => useSyncExternalStore(subscribe, read)
if (typeof document !== 'undefined') {
  paint(read())
}

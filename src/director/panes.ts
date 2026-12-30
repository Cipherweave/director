import { useLayoutEffect } from 'react'
import { getPrefs, setBig, subscribe } from './panel-prefs'

const initial = { chat: 40, list: 33.333, strip: 0 }
const limit = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
/** How far each line may move, in percent of the row; the pixel floors in place() and the grid keep every panel whole. */
export const range = { chat: [15, 75], list: [15, 70] } as const
/** What a panel set to large shows: the other panels give way to it, nothing else changes. */
export function large(big: string, v: typeof initial, tall: number) {
  const out = { ...v }
  if (big === 'chat') {
    out.chat = 70
  } else if (big === 'map') {
    out.chat = range.chat[0]
    out.list = range.list[0]
  } else if (big === 'list') {
    out.chat = range.chat[0]
    out.list = 70
  } else if (big === 'sys' || big === 'limits') {
    out.strip = tall
    out.list = big === 'limits' ? 70 : range.list[0]
  }
  return out
}
export function usePanes(stripKey: string) {
  useLayoutEffect(() => {
    const main = document.querySelector('main')!
    const team = main.querySelector<HTMLElement>('.am-team')!
    const list = team.querySelector<HTMLElement>('.am-list')!
    const sys = team.querySelector<HTMLElement>('.sys')!
    const storage = 'director-panes'
    const v = { ...initial }
    try {
      Object.assign(v, JSON.parse(localStorage.getItem(storage) || '{}'))
    } catch {
      // Fall back to the drawing's proportions.
    }
    function place() {
      const t = team.getBoundingClientRect(),
        l = list.getBoundingClientRect(),
        s = sys.getBoundingClientRect()
      if (t.width) {
        team.style.setProperty(
          '--list',
          String(limit(shown().list, 30600 / t.width, 100 - 37600 / t.width))
        )
      }
      a.style.cssText = `left:${t.left}px;top:${t.top}px;height:${t.height}px`
      b.style.cssText = `left:${l.left}px;top:${t.top}px;height:${t.height}px`
      c.style.cssText = `left:${t.left}px;top:${s.top}px;width:${t.width}px`
      team.style.setProperty('--sysh', `${sys.offsetHeight / (innerWidth >= 2300 ? 1.2 : 1)}px`)
    }
    const shown = () => {
      const big = getPrefs().big
      return big ? large(big, v, Math.floor(team.clientHeight * 0.8)) : v
    }
    function put() {
      const e = shown()
      main.dataset.cut = ''
      team.dataset.cut = ''
      main.style.setProperty('--chat', String(e.chat))
      team.toggleAttribute('data-tall', !!e.strip)
      team.style.setProperty('--strip', `${e.strip}px`)
      place()
    }
    // Moving a line while a panel is large keeps what is on the screen and ends "large".
    function adopt() {
      if (getPrefs().big) {
        Object.assign(v, shown())
        setBig('')
      }
    }
    function handle(k: keyof typeof v, label: string) {
      const el = document.createElement('div')
      const y = k === 'strip'
      const axis = y ? 'y' : 'x'
      el.className = `drag ${axis}`
      el.tabIndex = 0
      el.setAttribute('role', 'separator')
      el.setAttribute('aria-label', label)
      el.setAttribute('aria-orientation', y ? 'horizontal' : 'vertical')
      document.body.append(el)
      function set(n: number) {
        adopt()
        v[k] = y
          ? Math.round(limit(n, 48, team.clientHeight * 0.8))
          : k === 'chat'
            ? limit(n, ...range.chat)
            : limit(n, ...range.list)
        put()
      }
      function save() {
        localStorage.setItem(storage, JSON.stringify(v))
      }
      el.onpointerdown = (e) => {
        if (e.button) {
          return
        }
        e.preventDefault()
        el.setPointerCapture(e.pointerId)
        el.dataset.on = ''
        document.body.dataset.drag = axis
      }
      el.onpointermove = (e) => {
        if (!el.hasPointerCapture(e.pointerId)) {
          return
        }
        const m = main.getBoundingClientRect(),
          t = team.getBoundingClientRect()
        set(
          y
            ? t.bottom - e.clientY
            : k === 'chat'
              ? ((e.clientX - m.left) / m.width) * 100
              : ((t.right - e.clientX) / t.width) * 100
        )
      }
      el.onlostpointercapture = () => {
        delete el.dataset.on
        delete document.body.dataset.drag
        save()
      }
      el.ondblclick = () => {
        adopt()
        v[k] = initial[k]
        put()
        save()
      }
      el.onkeydown = (e) => {
        const way =
          e.key === (y ? 'ArrowUp' : 'ArrowLeft')
            ? -1
            : e.key === (y ? 'ArrowDown' : 'ArrowRight')
              ? 1
              : 0
        if (!way) {
          return
        }
        e.preventDefault()
        set(
          y
            ? (shown().strip || sys.getBoundingClientRect().height) - way * 16
            : shown()[k] + way * (k === 'chat' ? 1.5 : -1.5)
        )
        save()
      }
      return el
    }
    const a = handle('chat', 'Chat and agent map'),
      b = handle('list', 'Agent map and checklist'),
      c = handle('strip', 'Computer and limits')
    put()
    const observer = new ResizeObserver(place)
    for (const el of [team, list, sys]) {
      observer.observe(el)
    }
    addEventListener('resize', place)
    const off = subscribe(put)
    return () => {
      off()
      observer.disconnect()
      removeEventListener('resize', place)
      a.remove()
      b.remove()
      c.remove()
      delete document.body.dataset.drag
    }
  }, [stripKey])
}

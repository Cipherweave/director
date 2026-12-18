import { useLayoutEffect } from 'react'

const initial = { chat: 40, list: 33.333, strip: 0 }
const limit = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export function usePanes() {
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
          String(limit(v.list, 30600 / t.width, 100 - 37600 / t.width))
        )
      }
      a.style.cssText = `left:${t.left}px;top:${t.top}px;height:${t.height}px`
      b.style.cssText = `left:${l.left}px;top:${t.top}px;height:${t.height}px`
      c.style.cssText = `left:${t.left}px;top:${s.top}px;width:${t.width}px`
      team.style.setProperty('--sysh', `${sys.offsetHeight / (innerWidth >= 2300 ? 1.2 : 1)}px`)
    }
    function put() {
      main.dataset.cut = ''
      team.dataset.cut = ''
      main.style.setProperty('--chat', String(v.chat))

      team.toggleAttribute('data-tall', !!v.strip)
      team.style.setProperty('--strip', `${v.strip}px`)
      place()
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
        v[k] = y
          ? Math.round(limit(n, 48, team.clientHeight * 0.8))
          : k === 'chat'
            ? limit(n, 22, 62)
            : limit(n, 18, 60)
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
            ? (v.strip || sys.getBoundingClientRect().height) - way * 16
            : v[k] + way * (k === 'chat' ? 1.5 : -1.5)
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
    return () => {
      observer.disconnect()
      removeEventListener('resize', place)
      a.remove()
      b.remove()
      c.remove()
      delete document.body.dataset.drag
    }
  }, [])
}

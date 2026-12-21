import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followEnd, type Follow } from './follow'

/** A box of 400 px with a longer page in it, as far as the rule looks at one. */
class Box extends EventTarget {
  at = 0
  scrollHeight = 2000
  clientHeight = 400
  parentElement = null
  selection: { isCollapsed: boolean; anchorNode: unknown } = { isCollapsed: true, anchorNode: null }
  ownerDocument = Object.assign(new EventTarget(), {
    hidden: false,
    body: {},
    getSelection: () => this.selection
  })
  contains(node: unknown) {
    return node === this
  }
  get scrollTop() {
    return this.at
  }
  set scrollTop(top: number) {
    this.at = Math.min(Math.max(0, top), this.scrollHeight - this.clientHeight)
  }
  to(top: number) {
    this.scrollTop = top
    this.dispatchEvent(new Event('scroll'))
  }
  get below() {
    return this.scrollHeight - this.scrollTop - this.clientHeight
  }
  send(name: string, more: object = {}, target: EventTarget = this) {
    target.dispatchEvent(Object.assign(new Event(name), more))
  }
}

let box: Box
let follow: Follow
let away: boolean[]
let clock = 10000
let last = 0
let frames: Map<number, () => void>
/** Draws so many frames; the event of a move comes one frame after it, as in a browser. */
function draw(count: number) {
  for (let i = 0; i < count; i++) {
    const now = [...frames.values()]
    frames.clear()
    now.forEach((act) => act())
    box.dispatchEvent(new Event('scroll'))
  }
}
const grow = (by = 32) => {
  clock += 5000
  box.scrollHeight += by
  follow.end()
}
const wheel = (by: number) => {
  box.send('wheel', { deltaY: by })
  box.to(Math.min(Math.max(0, box.scrollTop + by), box.scrollHeight - box.clientHeight))
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  frames = new Map()
  vi.stubGlobal('requestAnimationFrame', (act: () => void) => frames.set(++last, act) && last)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  box = new Box()
  away = []
  follow = followEnd(box as unknown as HTMLElement, (now) => away.push(now))
  follow.end()
})
afterEach(() => {
  follow.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Chat never pulls him down while he reads', () => {
  it('follows at the end, by a row or by a lot', () => {
    for (const by of [1, 32, 900]) {
      grow(by)
      expect(box.below).toBe(0)
    }
    expect(away).toEqual([])
  })
  it.each([2, 4, 100, 700])('lets go at a wheel of %i px, and stays there whatever comes', (by) => {
    wheel(-by)
    const at = box.scrollTop
    for (let i = 0; i < 20; i++) {
      grow()
    }
    expect(box.scrollTop).toBe(at)
    expect(away).toEqual([true])
  })
  it('lets go before the first pixel has moved, and stops a glide that still runs', () => {
    box.scrollHeight += 300
    follow.end(true)
    draw(2)
    const at = box.scrollTop
    expect(box.below).toBeGreaterThan(2)
    box.send('wheel', { deltaY: -1 })
    draw(5)
    grow()
    expect(box.scrollTop).toBe(at)
  })
  it('does not take the late event of its own move to the end for his return', () => {
    box.scrollHeight += 100
    follow.end()
    box.send('wheel', { deltaY: -100 })
    draw(1)
    box.to(box.scrollTop - 100)
    grow()
    expect(box.below).toBe(132)
  })
  it('glides after what comes and never falls far behind', () => {
    for (let i = 0; i < 40; i++) {
      box.scrollHeight += 60
      follow.end(true)
      draw(7)
      expect(box.below).toBeLessThan(10)
    }
    draw(8)
    expect(box.below).toBe(0)
  })
  it('lets go for keys, the scrollbar and marked text', () => {
    box.send('keydown', { key: 'PageUp' })
    box.to(box.scrollTop - 360)
    const keys = box.scrollTop
    grow()
    expect(box.scrollTop).toBe(keys)
    follow.resume()
    box.send('pointerdown', { button: 0 })
    box.to(box.scrollTop - 200)
    grow()
    box.send('pointerup', {}, box.ownerDocument)
    grow()
    expect(box.below).toBe(264)
    follow.resume()
    box.send('pointerdown', { button: 0 })
    box.selection = { isCollapsed: false, anchorNode: box }
    box.send('pointermove')
    box.send('pointerup', {}, box.ownerDocument)
    grow()
    expect(box.below).toBe(32)
  })
  it('holds still under a pressed button, and goes on after a plain click', () => {
    box.send('pointerdown', { button: 0 })
    grow()
    expect(box.below).toBe(32)
    box.send('pointerup', {}, box.ownerDocument)
    expect(box.below).toBe(0)
  })
  it('takes it up again at the very end, by the button and by his own message, not near the end', () => {
    wheel(-300)
    wheel(290)
    grow()
    expect(box.below).toBe(42)
    wheel(42)
    grow()
    expect(box.below).toBe(0)
    wheel(-300)
    follow.resume()
    grow()
    expect(box.below).toBe(0)
    expect(away).toEqual([true, false, true, false])
  })
  it('does not take a page that got shorter for a move of his', () => {
    clock += 5000
    box.scrollHeight -= 60
    box.to(box.scrollHeight - box.clientHeight)
    grow()
    expect(box.below).toBe(0)
    // Above a fold closes, below a row comes, in one frame: the browser moves the page itself.
    clock += 5000
    box.scrollHeight += 2
    box.to(box.scrollTop - 30)
    follow.end()
    expect(box.below).toBe(0)
  })
})

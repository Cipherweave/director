import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { screenTail } from './screen-tail'

const start =
  '\u001b[?25h\u001b[?2004h\u001b[?1004h\u001b[?1049h\u001b[?1000h\u001b[?1002h\u001b[?1003h\u001b[?1006h'
const shows = async (text: string) => {
  const term = new Terminal({ cols: 80, rows: 24, scrollback: 10000, allowProposedApi: true })
  await new Promise<void>((done) => term.write(text, done))
  return {
    mouse: term.modes.mouseTrackingMode,
    paste: term.modes.bracketedPasteMode,
    screen: term.buffer.active.type,
    lines: term.buffer.active.length
  }
}

describe('a terminal opened after its program wrote a lot', () => {
  it('still knows that the program draws the whole screen and takes the wheel', async () => {
    for (const size of [1, 7, 900]) {
      const tail = screenTail(5000, 5000)
      const all = start + '\u001b[5;1HWorking\u001b[K'.repeat(2000)
      for (let i = 0; i < all.length; i += size) {
        tail.feed(all.slice(i, i + size))
      }
      expect(tail.cut()).toBe(true)
      expect(tail.text().length).toBeLessThan(7000)
      const seen = await shows(tail.text())
      expect(seen).toMatchObject({ mouse: 'any', paste: true, screen: 'alternate' })
    }
  })
  it('follows what the program switched off again', async () => {
    const tail = screenTail(2000, 2000)
    tail.feed(`${start}\u001b[?1003l\u001b[?1002l\u001b[?1000l\u001b[?1049l`)
    tail.feed('plain line\r\n'.repeat(1000))
    expect(await shows(tail.text())).toMatchObject({ mouse: 'none', screen: 'normal' })
  })
  it('keeps at least ten thousand lines of a program that prints', async () => {
    const tail = screenTail()
    for (let i = 0; i < 120; i++) {
      tail.feed(
        `${i} a line of an ordinary length as a program prints it, with some words\r\n`.repeat(1000)
      )
    }
    expect(tail.cut()).toBe(true)
    expect((await shows(tail.text())).lines).toBeGreaterThanOrEqual(10000)
  })
  it('is the text itself while nothing was cut', () => {
    const tail = screenTail()
    tail.feed(`${start}Hello`)
    expect([tail.cut(), tail.text()]).toEqual([false, `${start}Hello`])
  })
})

import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import {
  closeTerminal,
  leaveTerminal,
  openTerminal,
  terminalDrawn,
  toTerminal
} from './terminal-feed'
import { screenTail } from './screen-tail'

function windowWith(sent: string[]) {
  return {
    isDestroyed: () => false,
    webContents: { send: (_: string, _id: string, text: string) => sent.push(text) }
  } as unknown as BrowserWindow
}
it('sends the first part at once, and what came meanwhile together when that is drawn', () => {
  const sent: string[] = []
  const win = windowWith(sent)
  openTerminal(win, 'a')
  for (const text of ['one ', 'two ', 'three']) {
    toTerminal('a', text)
  }
  expect(sent).toEqual(['one '])
  terminalDrawn('a')
  expect(sent).toEqual(['one ', 'two three'])
  terminalDrawn('a')
  toTerminal('a', '!')
  expect(sent).toEqual(['one ', 'two three', '!'])
  closeTerminal('a')
})
it('never keeps more than a terminal opened later gets, and then starts on an empty screen', () => {
  const sent: string[] = []
  const win = windowWith(sent)
  const redraw = vi.fn()
  openTerminal(win, 'b', { redraw })
  toTerminal('b', 'first')
  const part = `${'x'.repeat(1023)}\n`
  for (let i = 0; i < 20 * 1024; i++) {
    toTerminal('b', part)
  }
  toTerminal('b', 'the end')
  expect(sent).toHaveLength(1)
  terminalDrawn('b')
  expect(sent[1].startsWith('\u001bc')).toBe(true)
  expect(sent[1].endsWith('the end')).toBe(true)
  expect(sent[1].length).toBeLessThan(8 * 1024 * 1024)
  expect(redraw).toHaveBeenCalledOnce()
  closeTerminal('b')
})
it('begins anew for a window that was loaded again, whatever was not answered', () => {
  const sent: string[] = []
  const win = windowWith(sent)
  openTerminal(win, 'c')
  toTerminal('c', 'never answered')
  toTerminal('c', 'waits')
  openTerminal(win, 'c', {}, { text: '', as: { agent: 'x' } })
  toTerminal('c', 'whole screen')
  expect(sent).toEqual(['never answered', '', 'whole screen'])
  closeTerminal('c')
})
const MODES = '\u001b[?1049h\u001b[?1000h\u001b[?2004h'
it('says the modes again after a cut, whether the terminal keeps its text itself or not', () => {
  for (const own of [true, false]) {
    const sent: string[] = []
    const win = windowWith(sent)
    const tail = screenTail()
    openTerminal(win, 'd', own ? { text: tail.text } : {})
    const write = (text: string) => (tail.feed(text), toTerminal('d', text))
    // The modes went to the window long before: only what keeps all of it knows them.
    write(MODES)
    terminalDrawn('d')
    write('first')
    for (let i = 0; i < 9 * 1024; i++) {
      write(`${'x'.repeat(1023)}\n`)
    }
    terminalDrawn('d')
    expect(sent).toHaveLength(3)
    expect(sent[2]).toBe(`\u001bc${tail.text()}`)
    for (const mode of ['1049', '1000', '2004']) {
      expect(sent[2].slice(0, 100)).toContain(`\u001b[?${mode}h`)
    }
    leaveTerminal('d')
  }
})
it('sends and keeps nothing for a terminal that left the window, until it opens again', () => {
  const sent: string[] = []
  const win = windowWith(sent)
  openTerminal(win, 'e')
  toTerminal('e', 'shown')
  leaveTerminal('e')
  toTerminal('e', 'hidden')
  terminalDrawn('e')
  toTerminal('e', 'hidden')
  expect(sent).toEqual(['shown'])
  openTerminal(win, 'e')
  toTerminal('e', 'back')
  expect(sent).toEqual(['shown', 'back'])
  // A window that ended had all of them.
  leaveTerminal()
  toTerminal('e', 'hidden')
  expect(sent).toEqual(['shown', 'back'])
})
it('sends what still waits when the program ends', () => {
  const sent: string[] = []
  const win = windowWith(sent)
  openTerminal(win, 'f')
  toTerminal('f', 'working')
  toTerminal('f', ', the last words')
  closeTerminal('f')
  expect(sent).toEqual(['working', ', the last words'])
  closeTerminal('f')
  expect(sent).toHaveLength(2)
})

import { describe, expect, it } from 'vitest'
import { copyRequest, unwrapped } from './copied-text'
import { terminalReply } from './terminal-dialog'

const esc = String.fromCharCode(27)
describe('a program asks for a copy', () => {
  it('gives its text, also beyond plain letters', () => {
    expect(copyRequest(`c;${Buffer.from('déjà vu · 3 €\nnext').toString('base64')}`)).toBe(
      'déjà vu · 3 €\nnext'
    )
  })
  it('gives nothing for a request to read the clipboard or for broken data', () => {
    for (const data of ['c;?', 'c;', '', 'c;%%%', 'abc']) {
      expect(copyRequest(data)).toBe('')
    }
  })
})
describe('a selection without the line breaks of the window', () => {
  it('joins a paragraph the program wrapped at the edge', () => {
    const text = [
      '● The quick summary of this review is',
      '  that every public page was measured',
      '  twice.'
    ].join('\n')
    expect(unwrapped(text, 40)).toBe(
      '● The quick summary of this review is that every public page was measured twice.'
    )
  })
  it('keeps list items, short lines, blank lines, code and drawn tables', () => {
    for (const text of [
      '- one\n- two',
      'npm run build\nnpm test',
      'first paragraph that nearly fills it all\n\nsecond',
      '- a first point that fills this whole row\n- second point',
      '│ name                        │ value   │\n│ next                        │ value   │',
      'if (a) {\n  return somethingLongEnough\n}'
    ]) {
      expect(unwrapped(text, 42)).toBe(text)
    }
  })
  it('knows where on the first row the selection began, and drops spaces at line ends', () => {
    expect(unwrapped('measured at the widest\n  size', 40, 16)).toBe('measured at the widest size')
    expect(unwrapped('measured at the widest\n  size', 40, 0)).toBe(
      'measured at the widest\n  size'
    )
    expect(unwrapped('one   \ntwo\u00a0 ', 40)).toBe('one\ntwo')
  })
})
describe('the mouse over a program that follows it', () => {
  it('is never taken for typing', () => {
    expect(terminalReply(`${esc}[<35;12;4M`)).toBe(true)
    expect(terminalReply(`${esc}[<0;12;4M${esc}[<0;12;4m`)).toBe(true)
    expect(terminalReply(`${esc}[A`)).toBe(false)
    expect(terminalReply('hello')).toBe(false)
  })
})

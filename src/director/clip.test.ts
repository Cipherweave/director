import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ clipboard: { writeText: vi.fn() }, Menu: {} }))
import { clipboard } from 'electron'
import { clip, menuItems } from './clip'

describe('the right click menu', () => {
  const labels = (c: Parameters<typeof menuItems>[0]) => menuItems(c).map((i) => i.label)
  it('offers Copy for a selection, the two link items on a link, Paste where one can type', () => {
    expect(labels({ text: 'npm test' })).toEqual(['Copy'])
    expect(labels({ link: 'https://example.com/a' })).toEqual(['Copy link', 'Open link'])
    expect(labels({ paste: true })).toEqual(['Paste'])
    expect(labels({ text: 'x', link: 'https://example.com', paste: true })).toEqual([
      'Copy',
      'Copy link',
      'Open link',
      'Paste'
    ])
    expect(labels({})).toEqual([])
  })
  it('copies through the app, and leaves every other command alone', () => {
    const win = {} as never
    expect(clip({ action: 'copy', text: 'a link' }, win, () => undefined)).toBe(true)
    expect(clipboard.writeText).toHaveBeenCalledWith('a link')
    expect(clip({ action: 'send', text: 'x' }, win, () => undefined)).toBe(false)
  })
})

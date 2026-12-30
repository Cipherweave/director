import { operation } from './stall-watch'
// Copy and paste go through the app itself, so they work in every pane: the Terminal, the Chat,
// a code block. The right click menu is the system's own.
import { hiddenLaunch } from './data-root'
import { clipboard, Menu, type BrowserWindow } from 'electron'
import type { Command } from './shared'

type Item = { label: string; act: 'copy' | 'copyLink' | 'openLink' | 'paste' }

/** What a right click offers: Copy for a selection, the link's two, Paste where one can type. */
export function menuItems(c: Pick<Command, 'text' | 'link' | 'paste'>): Item[] {
  return [
    ...(c.text ? [{ label: 'Copy', act: 'copy' as const }] : []),
    ...(c.link
      ? [
          { label: 'Copy link', act: 'copyLink' as const },
          { label: 'Open link', act: 'openLink' as const }
        ]
      : []),
    ...(c.paste ? [{ label: 'Paste', act: 'paste' as const }] : [])
  ]
}

/** Handles "copy" and "menu"; says whether the command was one of the two. */
export function clip(c: Command, win: BrowserWindow, open: (url: string) => unknown) {
  if (hiddenLaunch()) return c.action === 'copy' || c.action === 'menu'
  if (c.action === 'copy') {
    if (c.text) {
      operation('clipboard', () => clipboard.writeText(c.text!))
    }
    return true
  }
  if (c.action !== 'menu') {
    return false
  }
  const acts = {
    copy: () => operation('clipboard', () => clipboard.writeText(c.text ?? '')),
    copyLink: () => operation('clipboard', () => clipboard.writeText(c.link ?? '')),
    openLink: () => void open(c.link ?? ''),
    paste: () => win.webContents.paste()
  }
  const items = menuItems(c)
  if (items.length) {
    Menu.buildFromTemplate(items.map((i) => ({ label: i.label, click: acts[i.act] }))).popup({
      window: win
    })
  }
  return true
}

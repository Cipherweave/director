import type { TerminalStart } from './terminal-grid'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Command } from './shared'
import type { Update } from './window-changes'
contextBridge.exposeInMainWorld('director', {
  path: (file: File) => webUtils.getPathForFile(file),
  command: (c: Command) => ipcRenderer.invoke('director', c),
  fault: (kind: 'window error' | 'window rejection') =>
    ipcRenderer.send('director-window-fault', kind),
  keep: () => ipcRenderer.send('director-window-keep'),
  output: (cb: (id: string, text: string, start?: TerminalStart) => void) => {
    const listener = (_: unknown, id: string, text: string, start?: TerminalStart) =>
      cb(id, text, start)
    ipcRenderer.on('terminal', listener)
    return () => ipcRenderer.removeListener('terminal', listener)
  },
  maximized: (cb: (v: boolean) => void) => {
    const listener = (_e: unknown, v: boolean) => cb(v)
    ipcRenderer.on('maximized', listener)
    return () => ipcRenderer.removeListener('maximized', listener)
  },
  subscribe: (cb: (update: Update) => void) => {
    const listener = (_: unknown, update: Update) => cb(update)
    ipcRenderer.on('view', listener)
    return () => ipcRenderer.removeListener('view', listener)
  }
})

if (process.platform === 'win32') {
  window.addEventListener('DOMContentLoaded', () => {
    document.documentElement.dataset.windows = 'true'
  })
  ipcRenderer.on('frame', (_, inset: string) =>
    document.documentElement.style.setProperty('--frame', inset)
  )
}
if (process.platform === 'darwin') {
  // 'window' leaves room for the system's own three buttons, which full screen hides.
  let state = 'window'
  const show = () => (document.documentElement.dataset.mac = state)
  window.addEventListener('DOMContentLoaded', show)
  ipcRenderer.on('full', (_, full: boolean) => {
    state = full ? 'full' : 'window'
    show()
  })
}

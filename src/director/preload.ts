import type { TerminalStart } from './terminal-grid'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Command, View } from './shared'
contextBridge.exposeInMainWorld('director', {
  path: (file: File) => webUtils.getPathForFile(file),
  command: (c: Command) => ipcRenderer.invoke('director', c),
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
  subscribe: (cb: (v: View) => void) => {
    const listener = (_: unknown, v: View) => cb(v)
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

import { contextBridge, ipcRenderer } from 'electron'
import type { Command, View } from './shared'
contextBridge.exposeInMainWorld('director', {
  command: (c: Command) => ipcRenderer.invoke('director', c),
  subscribe: (cb: (v: View) => void) => {
    const listener = (_: unknown, v: View) => cb(v)
    ipcRenderer.on('view', listener)
    return () => ipcRenderer.removeListener('view', listener)
  }
})

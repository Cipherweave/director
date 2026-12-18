import { contextBridge, ipcRenderer } from 'electron'
import type { Command, View } from './shared'
contextBridge.exposeInMainWorld('director', {
  command: (c: Command) => ipcRenderer.invoke('director', c),
  output: (cb: (id: string, text: string) => void) => {
    const listener = (_: unknown, id: string, text: string) => cb(id, text)
    ipcRenderer.on('terminal', listener)
    return () => ipcRenderer.removeListener('terminal', listener)
  },
  caption: (cb: (state: number) => void) => {
    const listener = (_: unknown, state: number) => cb(state)
    ipcRenderer.on('caption', listener)
    return () => ipcRenderer.removeListener('caption', listener)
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

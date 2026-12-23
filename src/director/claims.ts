// Paths. One file has one key however it is written: C:\ and /mnt/c, upper and lower case on
// Windows, a path from inside a folder.
import { homedir } from 'node:os'
import { posix } from 'node:path'
import { ubuntuShare } from './ubuntu'

/** A path as this app opens it: on Windows also one inside Ubuntu, in Ubuntu also one on C:. */
export function hostPath(text: string, win = process.platform === 'win32') {
  const path = normal(text)
  if (win) {
    return path.startsWith('/') && !path.startsWith('//')
      ? ubuntuShare(path)
      : path.replaceAll('/', '\\')
  }
  return path.replace(/^([A-Z]):/, (_, d: string) => `/mnt/${d.toLowerCase()}`)
}
export const local = { home: homedir(), mac: process.platform === 'darwin' }

const isPath = (entry: string) => /^(?:[A-Z]:\/|\/)/.test(entry)
/** One spelling: C:/x for a Windows drive, /x inside Ubuntu, no dots, no slash at the end. */
export function normal(text: string, folder = '/', home = local.home): string {
  let p = text.replace(/^\\\\\?\\(UNC\\)?/i, (_, unc) => (unc ? '\\\\' : ''))
  const drive = /^[a-z]:/i.test(folder)
  if (drive || /^(?:[a-z]:(?:[\\/]|$)|\\\\)/i.test(p)) {
    p = p.replaceAll('\\', '/')
  }
  p = p.replace(/^\/\/wsl(?:\.localhost|\$)\/Ubuntu(?=\/|$)/i, '') || '/'
  if (drive) {
    p = p.replace(/^\/(?:cygdrive\/)?([a-z])(?=\/|$)/i, '$1:')
    p = /^\/(?!\/)/.test(p) ? folder.slice(0, 2) + p : p
  }
  p = p.replace(/^~(?=\/|$)/, () => normal(home))
  if (!/^(?:[a-z]:(?:\/|$)|\/)/i.test(p)) {
    p = `${normal(folder, '/', home)}/${p}`
  }
  p = p.replace(/^\/mnt\/([a-z])(?=\/|$)/, '$1:')
  const root = /^(?:[a-z]:|\/(?=\/[^/]))/i.exec(p)?.[0] ?? ''
  const rest = posix.normalize(`/${p.slice(root.length)}`.replace(/^\/+/, '/'))
  return root.toUpperCase() + (rest === '/' ? rest : rest.replace(/\/$/, ''))
}

/** The spelling an agent or git beside it uses: /mnt/c/x when its own folder starts with a slash. */
export const native = (path: string, beside: string) =>
  beside.startsWith('/') && !beside.startsWith('//') ? hostPath(path, false) : path
/** Only for comparing. A name counts the same however its spaces and capitals are written. */
export function key(entry: string, mac = local.mac) {
  const text = isPath(entry) ? normal(entry).normalize('NFC') : entry
  if (!isPath(text)) {
    return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
  }
  if (/^(?:[A-Z]:|\/\/)/.test(text)) {
    return text.toLowerCase().replace(/[. ]+(?=\/|$)/g, '')
  }
  return mac ? text.toLowerCase() : text
}
export function inside(path: string, folder: string, mac = local.mac) {
  const [p, f] = [key(path, mac), key(folder, mac)]
  return p === f || (isPath(folder) && p.startsWith(f.endsWith('/') ? f : `${f}/`))
}

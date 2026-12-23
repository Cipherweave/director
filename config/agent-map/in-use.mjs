import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative } from 'node:path'

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Matches the folder or anything in it, written in full, from ~ or $HOME, or as a Windows path. */
export function mentions(text, folder) {
  const short = relative(homedir(), folder)
  // Outside the home folder without its drive, which has two names: C: and /mnt/c.
  const away = short.startsWith('..') || isAbsolute(short)
  const name = (
    away ? folder.replace(/^(?:\/mnt\/[a-z](?=\/)|[A-Za-z]:)?[\\/]/, '') : short
  ).replaceAll('\\', '/')
  return new RegExp(`/${escape(name)}(?![\\w-]|\\.\\w)`).test(text.replaceAll(/\\+/g, '/'))
}

/** Linux: whether a program runs from, works in, has open or was started with this folder. */
export function inUse(folder) {
  if (process.platform !== 'linux') {
    return false
  }
  const read = (get) => {
    try {
      return get()
    } catch {
      return '' // It ended, or belongs to another user.
    }
  }
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .some((pid) => {
      const at = `/proc/${pid}`
      const seen = [
        ...['cwd', 'exe'].map((name) => read(() => readlinkSync(`${at}/${name}`))),
        ...['cmdline', 'environ', 'maps'].map((name) =>
          read(() => readFileSync(`${at}/${name}`, 'utf8'))
        ),
        ...(read(() => readdirSync(`${at}/fd`)) || []).map((fd) =>
          read(() => readlinkSync(`${at}/fd/${fd}`))
        )
      ]
      return mentions(seen.join('\n').replaceAll('\0', '\n'), folder)
    })
}

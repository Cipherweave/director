import { realpath, readlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { editLocated, hostPath, normal, key } from './claims'
import { locating } from './claim-locate'
import type { Board, Chat } from './shared'

export async function locateAsync(text: string, folder: string) {
  const steps = locating(text, folder, homedir(), normal)
  let step = steps.next()
  while (!step.done) {
    const { kind, path } = step.value
    const found = await (
      kind === 'real' ? realpath(hostPath(path)) : readlink(hostPath(path))
    ).catch(() => undefined)
    step = steps.next(found)
  }
  return step.value
}
export async function editAsync(
  boards: () => Board[],
  n: Chat,
  file: string,
  folder: string,
  now: number
) {
  const [path, home] = await Promise.all([locateAsync(file, folder), locateAsync(folder, '/')])
  return editLocated(boards(), n, path, home, now, process.platform === 'darwin')
}

export async function readListAsync(text: string, folder: string) {
  const { readList, local } = await import('./claims')
  const names = readList(text, folder, { ...local, real: () => undefined, link: () => undefined })
  const found = await Promise.all(
    names.map(async (name) => {
      if (!/^(?:[A-Z]:\/|\/)/.test(name)) {
        const path = await realpath(hostPath(`${folder}/${name}`)).catch(() => undefined)
        return path ? locateAsync(path, folder) : name
      }
      return locateAsync(name, folder)
    })
  )
  return found.filter((name, i) => found.findIndex((other) => key(other) === key(name)) === i)
}

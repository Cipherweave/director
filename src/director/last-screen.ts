import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileWork, writeLatest } from './file-writer'

const MOST = 512 * 1024
const SAFE = /^[\w-]{1,80}$/

export function lastScreens(root: string) {
  const folder = join(root, 'screens')
  const file = (id: string) => join(folder, `${id}.ansi`)
  const kept = new Map<string, string>()
  return {
    async keep(id: string | undefined, text = '') {
      if (!id || !SAFE.test(id) || !text || text.length > MOST) {
        return
      }
      if (kept.get(id) === text) {
        return
      }
      kept.set(id, text)
      await writeLatest(file(id), text).catch(() => kept.delete(id))
    },
    async read(id = '') {
      if (!SAFE.test(id)) {
        return ''
      }
      let text = ''
      await fileWork(file(id), async () => {
        text = await readFile(file(id), 'utf8')
      }).catch(() => {})
      return text
    },
    async only(ids: string[]) {
      const names = new Set(ids.map((id) => `${id}.ansi`))
      for (const id of [...kept.keys()]) {
        if (!ids.includes(id)) {
          kept.delete(id)
        }
      }
      const found = await readdir(folder).catch(() => [])
      await Promise.all(
        found
          .filter((name) => name.endsWith('.ansi') && !names.has(name))
          .map((name) =>
            fileWork(join(folder, name), () => rm(join(folder, name), { force: true })).catch(
              () => {}
            )
          )
      )
    }
  }
}

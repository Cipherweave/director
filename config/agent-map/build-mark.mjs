// The mark a tool writes into a folder it makes. A clean-up deletes no folder without it.
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const MARK = '.director-made'

/** Call it only for a folder this tool has just made. */
export function mark(folder, tool) {
  const made = { tool, folder: realpathSync(folder) }
  writeFileSync(join(folder, MARK), `${JSON.stringify(made)}\n`, { flag: 'wx' })
}

/** True when this tool marked this very folder. `madeAt` is its path before the tool renamed it. */
export function marked(folder, tool, madeAt = folder) {
  try {
    const file = join(folder, MARK)
    if (!lstatSync(folder).isDirectory() || !lstatSync(file).isFile()) {
      return false
    }
    const made = JSON.parse(readFileSync(file, 'utf8'))
    const own = join(realpathSync(dirname(madeAt)), basename(madeAt))
    return made.tool === tool && made.folder === own
  } catch {
    return false
  }
}

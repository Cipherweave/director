// The mark a tool writes into a folder it makes. A clean-up deletes no folder without it.
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export const MARK = '.director-made'

/** Call it only for a folder this tool has just made. `more` is noted beside it. */
export function mark(folder, tool, more) {
  const made = { ...more, tool, folder: realpathSync(folder), id: lstatSync(folder).ino }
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
    const parent = realpathSync(dirname(madeAt))
    // A folder renamed where it stands keeps its number on the disk; a copy of it has another.
    const renamed = dirname(made.folder) === parent && made.id === lstatSync(folder).ino
    return made.tool === tool && (made.folder === join(parent, basename(madeAt)) || renamed)
  } catch {
    return false
  }
}

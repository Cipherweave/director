import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mark, marked } from './build-mark.mjs'
import { inUse } from './in-use.mjs'

const TOOL = 'test-folder'
const remove = (folder) =>
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })

function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code !== 'ESRCH'
  }
}

// A run that was killed could not tidy up: the next one with the same prefix does it.
function sweep(prefix, base) {
  for (const name of readdirSync(base)) {
    const pid =
      name.startsWith(prefix) && /^p(\d+)-[\w-]{6}(\.old)?$/.exec(name.slice(prefix.length))
    if (!pid || running(Number(pid[1]))) {
      continue
    }
    const folder = join(base, name)
    const old = pid[2] ? folder : `${folder}.old`
    try {
      // The name alone never allows it. A folder renamed here keeps the mark of its first path.
      if (!marked(folder, TOOL, pid[2] ? folder.slice(0, -pid[2].length) : folder)) {
        console.error(`Left ${folder}: not marked as made here; a person has to look at it`)
        continue
      }
      if (inUse(folder)) {
        continue
      }
      // Windows refuses the rename while a program still has a file open in it.
      if (folder !== old) {
        renameSync(folder, old)
      }
      remove(old)
    } catch (e) {
      console.error(`Left the old test folder ${folder}: ${e.message}`)
    }
  }
}

export function removeAtExit(folder) {
  process.once('exit', () => {
    try {
      remove(folder)
    } catch (e) {
      console.error(`Could not remove the test folder ${folder}: ${e.message}`)
      process.exitCode ||= 1
    }
  })
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129]
  ]) {
    process.once(signal, () => process.exit(code))
  }
}

/** A new temporary folder that goes when this program ends, also after a failure. */
export function testFolder(prefix, base = tmpdir()) {
  sweep(prefix, base)
  const folder = mkdtempSync(join(base, `${prefix}p${process.pid}-`))
  mark(folder, TOOL)
  removeAtExit(folder)
  return folder
}

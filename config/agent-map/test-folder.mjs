import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARK, mark, marked } from './build-mark.mjs'
import { inUse } from './in-use.mjs'
import { gone, self } from './who-runs.mjs'

const TOOL = 'test-folder'
const remove = (folder) =>
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })

// A run that was killed could not tidy up: the next one with the same prefix does it.
function sweep(prefix, base) {
  for (const name of readdirSync(base)) {
    const pid =
      name.startsWith(prefix) && /^p(\d+)-[\w-]{6}(\.old)?$/.exec(name.slice(prefix.length))
    if (!pid) {
      continue
    }
    const folder = join(base, name)
    let owner = {}
    try {
      owner = JSON.parse(readFileSync(join(folder, MARK), 'utf8'))
    } catch {
      // Without a mark it stays, and is told of below.
    }
    if (!gone({ start: owner.start, space: owner.space, pid: Number(pid[1]) })) {
      continue
    }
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
  mark(folder, TOOL, self())
  removeAtExit(folder)
  return folder
}

/**
 * One folder for all a run makes: the temporary folder of this program and of every one it starts.
 * The name is short, because the address of a socket in it holds 103 characters at most.
 */
export function runFolder() {
  if (process.env.DIRECTOR_RUN_FOLDER === tmpdir()) {
    return tmpdir()
  }
  const folder = testFolder('dt-')
  for (const name of ['TMPDIR', 'TMP', 'TEMP', 'DIRECTOR_RUN_FOLDER']) {
    process.env[name] = folder
  }
  return folder
}

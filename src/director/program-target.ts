import * as fs from 'node:fs'
import { join } from 'node:path'
import { resolveWindowsCmdShim } from '../packages/process-host/src/windows-cmd-shim-resolution'
import type { Program } from './shared'

export function nodeVersionPaths(home: string) {
  const versions = join(home, '.nvm', 'versions', 'node')
  try {
    return fs
      .readdirSync(versions)
      .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((name) => join(versions, name, 'bin'))
  } catch {
    return []
  }
}

export function findProgram(
  agent: Program,
  paths: string[],
  foreign: RegExp,
  environment: () => NodeJS.ProcessEnv
) {
  for (const dir of paths) {
    for (const ext of process.platform === 'win32' ? ['.exe', '.cmd'] : ['']) {
      const file = join(dir, agent + ext)
      try {
        if (!fs.statSync(file).isFile() || foreign.test(fs.realpathSync(file))) {
          continue
        }
        fs.accessSync(file, fs.constants.X_OK)
        if (ext === '.cmd') {
          const shim = resolveWindowsCmdShim(file, environment())
          if (
            !shim ||
            [shim.program, ...shim.prefixArgs].some((p) => foreign.test(fs.realpathSync(p)))
          ) {
            continue
          }
          return shim
        }
        return { program: file, prefixArgs: [] }
      } catch {
        continue
      }
    }
  }
  return undefined
}

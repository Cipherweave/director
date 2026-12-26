import { runProcess } from '@director/process-host'
import { join } from 'node:path'

const MARK = 'director-path:'
const FRESH_MS = 60000
let last: { at: number; dirs: Promise<string[]> } | undefined

/** Where programs usually are on a Mac, besides the folders every Unix has. */
export const macFolders = (home: string) => [
  ...['.claude/local', '.bun/bin', '.volta/bin', 'Library/pnpm'].map((dir) => join(home, dir)),
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin'
]

/** The folders in the answer, whatever the person's own startup files print around it. */
export function readPath(output: string) {
  const line = output.split(/\r?\n/).findLast((l) => l.startsWith(MARK))
  return line ? line.slice(MARK.length).split(':').filter(Boolean) : []
}

/**
 * Where the person's own terminal finds programs. An app opened from Finder gets only the system's
 * folders, so their login shell is asked. Without an answer the usual folders still count.
 */
export function macPath(env = process.env) {
  if (!last || Date.now() - last.at > FRESH_MS) {
    const dirs = runProcess({
      program: env.SHELL || '/bin/zsh',
      args: ['-ilc', `echo; printf ${MARK}; /usr/bin/printenv PATH`],
      env: { ...env, DISABLE_AUTO_UPDATE: 'true' },
      timeoutMs: 5000,
      // Without a terminal of its own an interactive shell could stop the app's.
      detached: true
    }).then(
      (r) => readPath(r.stdout),
      () => []
    )
    last = { at: Date.now(), dirs }
  }
  return last.dirs
}

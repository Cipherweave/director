import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
export const put = (folder: string, name: string, text = 'x\n') => {
  mkdirSync(dirname(join(folder, name)), { recursive: true })
  writeFileSync(join(folder, name), text)
}
/** The test's own git, which can only work inside the temporary folder. */
export const testGit = (dir: string, folder: string, ...args: string[]) => {
  if (!folder.startsWith(dir)) {
    throw new Error('outside the test folder')
  }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const me = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always']
  return execFileSync('git', [...me, ...args], { cwd: folder, env, stdio: 'pipe' })
    .toString()
    .trim()
}

/** A copy as earlier versions of the app made them. */
export function oldCopy(dir: string, repo: string, base: string, name: string) {
  const branch = `director-${name}`
  const folder = join(base, name)
  testGit(dir, repo, 'worktree', 'add', '-q', '-b', branch, folder)
  return { folder, copy: { folder, branch, from: repo, at: Date.now() } }
}

import { execFileSync } from 'node:child_process'

export function buildIdentity(version) {
  const git = (...args) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  try {
    const dirty = !!git('status', '--porcelain', '--untracked-files=normal')
    const lines = git('log', '--max-count=2000', '--format=%H %D', 'HEAD').split('\n')
    const commits = lines.map((s) => s.split(' ')[0]).filter((s) => /^[a-f0-9]{40}$/.test(s))
    const versions = lines.flatMap((s) =>
      [...s.matchAll(/(?:^|, | )tag: ([^,]+)/g)].map((m) => m[1])
    )
    return {
      version,
      commit: commits[0] ?? '',
      commits: dirty ? [] : commits,
      versions: dirty ? [] : versions,
      dirty
    }
  } catch {
    return { version, commit: '', commits: [], versions: [], dirty: true }
  }
}

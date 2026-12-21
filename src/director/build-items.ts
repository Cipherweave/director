import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { confirmationOwner } from './item-state'
import type { View } from './shared'

export type Build = {
  version: string
  commit: string
  commits: string[]
  versions: string[]
  dirty: boolean
}
export function packagedBuild(file = join(__dirname, 'build.json')): Build | undefined {
  try {
    const b = JSON.parse(readFileSync(file, 'utf8'))
    if (
      typeof b.version !== 'string' ||
      typeof b.commit !== 'string' ||
      !Array.isArray(b.commits) ||
      !Array.isArray(b.versions)
    ) {
      return
    }
    return {
      version: b.version,
      commit: b.commit,
      dirty: b.dirty !== false,
      commits: b.commits.filter((s: unknown) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)),
      versions: b.versions.filter((s: unknown) => typeof s === 'string')
    }
  } catch {}
}
function contains(b: Build, name: string) {
  if ([b.version, ...b.versions].includes(name)) {
    return true
  }
  return (
    !b.dirty &&
    /^[a-f0-9]{7,40}$/i.test(name) &&
    new Set(b.commits.filter((c) => c.startsWith(name.toLowerCase()))).size === 1
  )
}

export function installedBuilds(views: View[], build?: Build) {
  if (!build) {
    return 0
  }
  let changed = 0
  for (const { board } of views) {
    for (const c of board.areas.flatMap((a) => a.checks)) {
      if (!c.builtIn || c.state === 'done') {
        continue
      }
      const here = contains(build, c.builtIn)
      if (c.installedIn && !here) {
        Object.assign(c, {
          installedIn: undefined,
          reached: undefined,
          ready: true,
          progress: `Build ${c.builtIn} is not in this installed version.`,
          revision: c.revision + 1,
          updated: Date.now()
        })
        changed++
      } else if (
        here &&
        !c.installedIn &&
        c.ready &&
        c.checked &&
        !c.waits &&
        !c.after &&
        !c.question
      ) {
        const installedIn = (!build.dirty && build.commit) || build.version
        Object.assign(c, {
          state: 'open',
          ready: undefined,
          installedIn,
          proof: undefined,
          completed: undefined,
          reached: `Installed in ${installedIn}.`,
          progress: `Installed. ${confirmationOwner(board, c).name} confirms with proof.`,
          revision: c.revision + 1,
          updated: Date.now()
        })
        changed++
      }
    }
  }
  return changed
}

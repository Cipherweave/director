import { launchProgram, stopProgram, targetFor, windows } from './runtime'
import {
  claudeVersionReaches,
  parseClaudeCliVersionOutput
} from '../main/claude/cli-capabilities/claude-hook-event-versions'

/**
 * Claude tells the lines of its answer while it writes them since 2.1.152. A Claude before 2.1.101
 * drops ALL settings over one hook name it does not know, so only a known version is asked.
 */
const FIRST = '2.1.152'
const asked = new Map<string, Promise<boolean>>()
const able = new Set<string>()
const place = (folder: string) =>
  windows && folder.startsWith('/') ? 'ubuntu' : (targetFor('claude')?.program ?? '')

function version(folder: string) {
  const child = launchProgram(folder, 'claude', ['--version'], 'list')
  return new Promise<string>((resolve) => {
    let out = ''
    const timer = setTimeout(finish, 5000)
    function finish() {
      clearTimeout(timer)
      stopProgram(child)
      resolve(out)
    }
    child.on('error', finish).on('close', finish)
    child.stderr.resume()
    child.stdin.on('error', () => undefined)
    child.stdin.end()
    child.stdout.on('data', (d) => (out = (out + d).slice(0, 4096)))
  })
}

/** Asks this Claude once for its version. One that gives none is asked again at the next start. */
export async function inspectDisplay(folder: string) {
  const key = place(folder)
  if (!key) {
    return
  }
  let pending = asked.get(key)
  if (!pending) {
    pending = (async () => {
      const found = parseClaudeCliVersionOutput(await version(folder))
      if (claudeVersionReaches(found, FIRST)) {
        able.add(key)
      }
      return !!found
    })().catch(() => false)
    asked.set(key, pending)
  }
  if (!(await pending)) {
    asked.delete(key)
  }
}

export const showsMessages = (folder: string) => able.has(place(folder))

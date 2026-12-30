import { hiddenLaunch } from './data-root'
import { runProcess } from '@director/process-host'
import { createHash, randomUUID } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root, shellEnvironment, targetFor, windows } from './runtime'
import type { Program } from './shared'

export const nativeCheck =
  windows &&
  hiddenLaunch() &&
  /director-check=[0-9a-f]{32}$/.test(root) &&
  process.argv.includes('--director-native-check')

type Info = { flags?: Set<string>; version?: string }
const inspected = new Map<string, Promise<Info>>()
const info = new Map<Program, Info>()
export async function inspectNative(folder: string, agent: Program) {
  if (!windows || folder.startsWith('/') || (agent !== 'claude' && !nativeCheck)) {
    return
  }
  const target = targetFor(agent)
  if (!target) {
    return
  }
  const key = JSON.stringify([target.program, ...target.prefixArgs])
  let pending = inspected.get(key)
  if (!pending) {
    const read = async (flag: string) => {
      const result = await runProcess({
        program: target.program,
        args: [...target.prefixArgs, flag],
        cwd: folder,
        env: target.env ?? shellEnvironment().base,
        timeoutMs: 5000
      }).catch(() => undefined)
      return result?.code === 0 ? result.stdout : ''
    }
    pending = (async () => {
      const help = agent === 'claude' ? await read('--help') : ''
      const flags = helpFlags(help)
      const version = nativeCheck
        ? (await read('--version')).match(/\d+\.\d+\.\d+/)?.[0]
        : undefined
      return { flags, version }
    })()
    inspected.set(key, pending)
  }
  info.set(agent, await pending)
}

/**
 * The options a program's help names. Claude spells some in camel case (--allowedTools): read
 * them whole, or Director leaves its own tool out of every native Windows launch.
 */
export function helpFlags(help: string) {
  return /usage:/i.test(help) && help.includes('--help')
    ? new Set(help.match(/--[a-zA-Z][a-zA-Z-]*/g))
    : undefined
}

export function nativeInfo(agent: Program) {
  return info.get(agent)
}

/** What each file holds since the app started: the same words are not written again at every start. */
const held = new Map<string, string>()
export function hookFile(settings: string, context: boolean, stream = false, manager?: string) {
  const suffix = manager ? `-${createHash('sha256').update(manager).digest('hex')}` : ''
  const file = join(
    root,
    `claude${stream ? '-stream' : context ? '-context' : ''}-hooks${suffix}.json`
  )
  if (held.get(file) === settings) {
    return file
  }
  const tmp = join(root, `${randomUUID()}.tmp`)
  writeFileSync(tmp, settings, { flag: 'wx', mode: 0o600 })
  renameSync(tmp, file)
  held.set(file, settings)
  return file
}

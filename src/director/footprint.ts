import { slug } from './channel'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { root, terminalHome, windows } from './runtime'

async function size(path: string, budget: { left: number }): Promise<number> {
  if (--budget.left < 0) {
    throw new Error('Too many entries')
  }
  const stat = await lstat(path)
  if (stat.isSymbolicLink()) {
    return 0
  }
  if (stat.isFile()) {
    return stat.nlink === 1 ? stat.size : 0
  }
  if (!stat.isDirectory()) {
    return 0
  }
  let total = 0
  for (const name of await readdir(path)) {
    total += await size(join(path, name), budget)
  }
  return total
}
async function copies() {
  const dir = windows ? dirname(root) : join(terminalHome, '.cache')
  let total = 0
  const budget = { left: 25000 }
  for (const name of await readdir(dir)) {
    if (!/^director-check\.[a-zA-Z0-9]{8}$/.test(name)) {
      continue
    }
    const path = join(dir, name)
    if (path === dirname(root) || !(await lstat(path)).isDirectory()) {
      continue
    }
    const marker = join(path, '.director-install')
    if (
      !(await lstat(marker).catch(() => undefined))?.isFile() ||
      (await readFile(marker, 'utf8')).trim() !== `${slug}.private.v1`
    ) {
      continue
    }
    total += await size(path, budget)
  }
  return total
}
type Reading = { at: number; data?: number; tests?: number }
let next = 0
let change: string | undefined
let cachedData: number | undefined
export function measuredDirectorData() {
  return cachedData === undefined ? undefined : { path: root, bytes: cachedData }
}
async function sample(at: number) {
  const path = join(root, 'sizes.json')
  const now: Reading = {
    at,
    data: await size(root, { left: 10000 }).catch(() => undefined),
    tests: await copies().catch(() => undefined)
  }
  cachedData = now.data
  const prior: Reading[] = await readFile(path, 'utf8')
    .then((s) => JSON.parse(s))
    .catch(() => [])
  const recent = prior.filter((p) => p.at <= at && at - p.at < 86400000).slice(-96)
  const deltas = []
  for (const k of ['data', 'tests'] as const) {
    const start = recent.find((p) => Number.isFinite(p[k]))?.[k]
    const end = now[k]
    if (start != null && end != null) {
      deltas.push({
        name: k === 'tests' ? 'Director test copies' : 'Director data',
        bytes: end - start
      })
    }
  }
  const top = deltas.sort((a, b) => Math.abs(b.bytes) - Math.abs(a.bytes))[0]
  const mb = top && Math.round(Math.abs(top.bytes) / 1048576)
  change = mb
    ? `${top.name} ${top.bytes > 0 ? 'grew' : 'shrank'} by ${mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`} in the past 24 hours`
    : undefined
  if (!recent.length || at - recent.at(-1)!.at >= 900000) {
    await writeFile(path, JSON.stringify([...recent, now]), { mode: 0o600 })
  }
}
export function footprint(at: number) {
  if (at >= next) {
    next = at + 60000
    void sample(at).catch(() => {
      change = undefined
    })
  }
  return change
}

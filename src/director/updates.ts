// An update carries the list of the items that go out with it. The app package has that list in
// release.json; the first start of the new version ticks exactly those, and no other.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sameName } from '../shared/agent-map/layers'
import { installedBuilds, packagedBuild } from './build-items'
import { released } from './read-apply'
import type { flags } from './commands'
import type { Board, Chat, View } from './shared'

const NEXT = 'next'
export type Package = { name: string; items: { id: string; text: string }[] }

const waiting = (board: Board, name: string) =>
  board.areas
    .flatMap((a) => a.checks)
    .filter((c) => c.ready && c.state !== 'done' && c.release && sameName(c.release, name))

/** The list of an update, or that it is out: `checklist --release NAME`, `--out NAME --proof`. */
export function updates(board: Board, n: Chat, arg: ReturnType<typeof flags>) {
  const out = arg('out', false)
  if (out) {
    return released(board, out, `${n.name}: “${arg('proof')}”`, Date.now())
  }
  const name = arg('release')
  if (arg('take', false) === NEXT) {
    for (const c of waiting(board, NEXT)) {
      c.release = name
      c.revision++
    }
  }
  return {
    name,
    items: waiting(board, name).map(({ id, text }) => ({ id, text })),
    noUpdateNamed: waiting(board, NEXT).map((c) => c.text)
  }
}

export function packaged(file = join(__dirname, 'release.json')): Package | undefined {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8'))
    const items = Array.isArray(p?.items)
      ? p.items.filter((x: { id?: unknown }) => typeof x?.id === 'string')
      : []
    return typeof p?.name === 'string' && items.length ? { name: p.name, items } : undefined
  } catch {}
}

/** The person has the new version now, and with it what it carries. */
export function installed(views: View[], carried = packaged(), build = packagedBuild()) {
  const candidates = installedBuilds(views, build)
  if (!carried) {
    return candidates
  }
  const how = `Update ${carried.name} installed.`
  const ids = carried.items.map((x) => x.id)
  return (
    candidates + views.flatMap((v) => released(v.board, carried.name, how, Date.now(), ids)).length
  )
}

// Which chat has a work copy as its place: on the open boards, on those of closed tabs, and on those
// of a second Director beside this one.
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { inside } from './claims'
import { locateAsync } from './claims-async'
import { mac, root, windows } from './runtime'
import type { Board, Chat } from './shared'

/** An open tab: a chat without a folder of its own stands in that of its tab. */
export type OpenTab = Board & { folder?: string }

/** The saved boards no open tab here stands for: closed tabs, and all of another Director. */
async function savedElsewhere(boards: Board[]) {
  const files = async (data: string, mine: boolean) => {
    const open = new Set(mine ? boards.map((b) => `run-${b.run}.json`) : [])
    const names = await readdir(data).catch((e: NodeJS.ErrnoException) => {
      if (!mine && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) {
        return []
      }
      throw e
    })
    return (
      names
        .filter((name) =>
          /^run-[0-9a-f-]{36}\.json$/i.test(name)
            ? !open.has(name)
            : !mine && /^director\.json(\.changes)?$/.test(name)
        )
        // What changed since the store was written is read before it: nothing falls in between.
        .sort((a, b) => b.length - a.length)
        .map((name) => join(data, name))
    )
  }
  // As data-root.ts places them.
  const channels =
    windows || mac
      ? ['Director', 'Director Dev']
      : ['director', 'director-dev', 'director-appimage', 'director-dev-appimage']
  const others = channels
    .map((name) => join(dirname(dirname(root)), name, 'data'))
    .filter((data) => data !== join(root))
  const all = [await files(root, true)]
  for (const data of others) {
    all.push(await files(data, false))
  }
  return all.flat()
}
const KEY = Buffer.from('"folder"')
/** Every place a saved board gives a chat. Cut out as bytes: a board can have many megabytes. */
function placesIn(saved: Buffer) {
  const found: string[] = []
  for (let at = saved.indexOf(KEY); at >= 0; at = saved.indexOf(KEY, at + 1)) {
    const value = saved.toString('utf8', at + KEY.length, at + KEY.length + 16_384)
    const text = /^\s*(?::|\],)\s*("(?:[^"\\]|\\.)*")/.exec(value)?.[1]
    if (text) {
      found.push(JSON.parse(text) as string)
    }
  }
  return found
}

/** Who on a saved board that is not open here has the copy as its place. */
export async function savedUse(boards: Board[], folder: string) {
  const text = Buffer.from(JSON.stringify(folder).slice(1, -1))
  const places = new Map<string, string>()
  try {
    for (const file of await savedElsewhere(boards)) {
      const saved = await readFile(file)
      // Cut short: what is missing could name it.
      const whole = file.endsWith('.changes') ? /\]\n$/ : /\}\s*$/
      if (!whole.test(saved.toString('latin1', Math.max(0, saved.length - 64)))) {
        return 'a saved board could not be read in full'
      }
      const who = dirname(file) === join(root) ? 'a closed tab' : 'another Director'
      if (saved.includes(text)) {
        return `${who} names it`
      }
      placesIn(saved).forEach((place) => places.set(place, who))
    }
  } catch {
    return 'the closed tabs could not be read'
  }
  for (const [place, who] of places) {
    if (place && inside(await locateAsync(place, '/'), folder)) {
      return `${who} names it`
    }
  }
}
/** Who on an open board has it. Each place is asked once: this is the very last question too. */
export async function openUse(boards: OpenTab[], n: Chat, folder: string) {
  const known = new Map<string, boolean>()
  const isThere = async (place?: string) => {
    if (place && !known.has(place)) {
      known.set(place, inside(await locateAsync(place, '/'), folder))
    }
    return !!place && known.get(place)!
  }
  for (const tab of boards) {
    for (const c of tab.nodes) {
      if (!c.archived && (c.id === n.id || (await isThere(c.folder)))) {
        return `${c.name} still uses it`
      }
    }
    if (await isThere(tab.folder)) {
      return 'an open tab has it as its folder'
    }
  }
}

// The background commands an agent had running when its session was cut off. Its program forgets
// them, so it would wait for an end that never comes: the app tells it which ones they were.
// Only the agent reads this; it is no message of a person and never stands in Chat.
import { untagged } from './quoted'
import type { Hook } from './program-events'
import type { Chat } from './shared'

const MOST = 20
const LONG = 240
const line = (text = '') => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > LONG ? `${flat.slice(0, LONG)}…` : flat
}

/** What `heavy ... -- npm test` starts, as its host names it. Only that is saved: a line may hold a password. */
export const heavyPrograms = (command = '') =>
  Array.from(command.matchAll(/\bheavy\b[^;&|\n]*?\s--\s+["']?([^\s"';&|]+)/g), (m) =>
    m[1]
      .split(/[\\/]/)
      .at(-1)!
      .toLowerCase()
      .replace(/\.exe$/, '')
      .slice(0, 60)
  )

/** Remembers what runs under it now. To be called before its rows leave the map. */
export function noteCutOff(nodes: Chat[], n: Chat) {
  const owner = (row: Chat) => {
    let up = nodes.find((x) => x.id === row.parent)
    for (let i = 0; up?.observed && i < 16; i++) {
      const id: string | null | undefined = up.parent
      up = nodes.find((x) => x.id === id)
    }
    return up
  }
  const open = nodes.filter(
    (x) => x.observed && !x.archived && !x.retired && x.state === 'Working' && owner(x) === n
  )
  if (open.length) {
    const programs = [...new Set(open.flatMap((x) => heavyPrograms(x.command)))]
    if (programs.length) {
      n.stepsCut = { at: Date.now(), programs: programs.slice(-20) }
    }
    n.cutOff = [
      ...(n.cutOff ?? []),
      ...open.map((x) => ({ name: line(x.name), command: line(x.command) || undefined }))
    ].slice(-100)
  }
}

/** The saved report stays pending until its hook reply leaves the socket. */
export function cutOffText(list: NonNullable<Chat['cutOff']>) {
  if (!list.length) {
    return
  }
  const rows = list
    .slice(0, MOST)
    .map((c) => `- ${c.name}${c.command && c.command !== c.name ? `: ${c.command}` : ''}`)
  const more = list.length - rows.length
  return untagged(
    [
      'These ran in the background for you and were cut off. They are not running now and will not report:',
      ...rows,
      ...(more ? [`- and ${more} more`] : []),
      'Check what each one left behind before you start it again.'
    ].join('\n')
  )
}

const sending = new WeakSet<Chat>()

export function withCutOff<T extends { start: (f: Hook) => string | undefined }>(
  n: Chat,
  turns: T,
  update: () => void = () => undefined
): T {
  return {
    ...turns,
    start: (f?: Hook) => {
      if (!f || n.reloading) {
        return
      }
      let report: string | undefined
      if (f?.delivered && !f.agent_id && !n.reloading && n.cutOff?.length && !sending.has(n)) {
        const batch = n.cutOff.slice()
        report = cutOffText(batch)
        sending.add(n)
        f.delivered((sent) => {
          sending.delete(n)
          if (sent) {
            n.cutOff = n.cutOff?.filter((row) => !batch.includes(row))
            if (!n.cutOff?.length) {
              n.cutOff = undefined
            }
            update()
          }
        })
      }
      return [report, turns.start(f)].filter(Boolean).join('\n\n') || undefined
    }
  }
}

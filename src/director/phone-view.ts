import { finishStatus } from './manager-finish'
import { waitsFor } from './waits-for'
import { asksOnly } from './wait-for'
import { shownMark, stepWords, type RowMark } from '../shared/agent-map/layers'
import type { ItemMark } from '../shared/agent-map/types'
import { readBoardFacts } from './board-index'
import { itemMark } from './item-state'
import { modelLabel, type Chat, type View } from './shared'
import { shown } from './writer'
import { areaName, called } from '../shared/agent-map/names'

export type PhoneMessage = {
  key: string
  you: boolean
  note?: boolean
  text: string
  at?: number
  files?: string[]
  /** Sent, but the agent has not taken it yet. */
  waits?: boolean
}
export type PhoneView = {
  team: { id: string; name: string; depth: number; model: string; mark: RowMark; line: string }[]
  list: {
    id: string
    name: string
    done: number
    items: { id: string; text: string; mark: ItemMark; note?: string; reason?: string }[]
  }[]
  chat?: { id: string; messages: PhoneMessage[]; working: boolean; asks: boolean }
}
const MOST = 60
const LONGEST = 20000
function chat(n: Chat): NonNullable<PhoneView['chat']> {
  const said = n.messages
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => !m.tool && !m.command && m.text && shown(m, n.name))
    .slice(-MOST)
  const waiting = [...(n.outgoing ? [n.outgoing] : []), ...(n.queued ?? [])].filter(
    (m) => m.from === 'You'
  )
  const entry = (m: Chat['messages'][number], key: string): PhoneMessage => ({
    key,
    you: m.from === 'You',
    note: m.note,
    text: m.text.length > LONGEST ? `${m.text.slice(0, LONGEST)}…` : m.text,
    at: m.at,
    files: m.files?.map((f) => f.name)
  })
  return {
    id: n.id,
    working: n.state === 'Working',
    asks: !!n.question || n.state === 'Waiting for you',
    messages: [
      ...said.map(({ m, i }) => entry(m, m.key ?? `m${i}`)),
      ...waiting.map((m, i) => ({ ...entry(m, `w${i}`), waits: true }))
    ]
  }
}
/** What a phone draws of a Director: names, marks and the words of the one chat it has open. */
export function phoneView(view: View, open?: string): PhoneView {
  const { board } = view
  const here = board.nodes.filter((n) => !n.archived && !n.removed && !n.helper)
  const ids = new Set(here.map((n) => n.id))
  const team: PhoneView['team'] = []
  const walk = (parent: string | undefined, depth: number) => {
    for (const n of here) {
      const above = n.parent && ids.has(n.parent) ? n.parent : undefined
      if (above === parent && depth < 16) {
        const waits = waitsFor(board, n)
        const mark = shownMark({ ...n, waits: waits?.short })
        const line = (
          (mark === 'working' ? undefined : waits?.why) ??
          finishStatus(board, n) ??
          stepWords(n)?.line ??
          n.line
        ).slice(0, 200)
        team.push({ id: n.id, name: called(n), depth, model: modelLabel(n.model), mark, line })
        walk(n.id, depth + 1)
      }
    }
  }
  const list = readBoardFacts(board, () => {
    walk(undefined, 0)
    return board.areas.map((area) => {
      const items = area.checks.map((c) => ({
        id: c.id,
        text: c.text,
        mark: itemMark(board, area, c),
        note: c.progress,
        reason: c.failed ?? c.question ?? (asksOnly(board, c) ? `Asks: ${c.waits}` : c.waits)
      }))
      const left = items.filter((c) => c.mark !== 'done')
      return {
        id: area.id,
        name: areaName(area, board.nodes),
        done: items.length - left.length,
        items: left
      }
    })
  })
  const node = here.find((n) => n.id === open)
  return { team, list, chat: node && chat(node) }
}

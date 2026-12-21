import { writeFile } from 'node:fs/promises'
import { retryFile } from './file-writer'
import { join } from 'node:path'
import { providerPath } from './runtime'
import { buildHandover } from './handover-data'
import { conversation } from './transcript-turns'
import { assignments, challenge, duties, type notesOf } from './readback'
import type { Chat, View } from './shared'
import { isDeepStrictEqual } from 'node:util'

export async function record(
  view: View,
  n: Chat,
  root: string,
  next: string,
  notes: NonNullable<ReturnType<typeof notesOf>>,
  model?: string
) {
  const folder = n.folder || view.folder
  const source = n.interactive ? await conversation(n, folder).catch(() => undefined) : undefined
  const chat = n.messages
    .filter((m) => !m.tool && !m.note && !m.speed && m.text.trim())
    .map(({ from, text, at }) => ({ from, text, at }))
  const all = source?.turns.length ? source.turns : chat
  const asked = all.findLastIndex((t) => t.text === duties)
  const turns = asked === -1 ? all : all.slice(0, asked)
  const file = join(root, `handover-${next}.json`)
  const history = join(root, `history-${next}.json`)
  const settings = { mode: 0o600, flag: 'wx', flush: true }
  const facts = assignments(view.board, n)
  const confirmation = next
  const payload = buildHandover({
    node: n,
    nodes: view.board.nodes,
    areas: view.board.areas,
    folder,
    model: model ?? n.reported?.model ?? n.model,
    turns,
    first: source?.first,
    earlier: source?.earlier,
    notes: JSON.stringify(notes),
    transcript: source?.transcript,
    fullHistory: providerPath(folder, history),
    confirmation
  })
  const goal = chat.find((t) => t.from !== n.name)?.text.slice(0, 1500) ?? payload.goal
  const check = challenge(confirmation, facts, notes, goal)
  await retryFile(() =>
    writeFile(history, JSON.stringify({ turns, checklist: view.board.areas }), settings)
  )
  await retryFile(() => writeFile(file, JSON.stringify({ ...payload, facts, notes }), settings))
  return { ...check, unchanged: () => isDeepStrictEqual(facts, assignments(view.board, n)) }
}

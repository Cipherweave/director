// After a start every agent rests until somebody writes to it. This page says who was in the middle of
// something as the app closed, for the one who writes. The app itself never reads it.
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { itemOwner } from './item-state'
import type { View } from './shared'

export const PAGE = 'working-at-close.txt'
const flat = (text = '') => text.replace(/\s+/g, ' ').trim().slice(0, 200)

export function workingAtClose(views: View[], now = new Date()) {
  const lines = views.flatMap((view) =>
    view.board.nodes
      .filter((n) => !n.observed && !n.helper && !n.archived && !n.removed && !n.retired)
      .filter((n) => ['Working', 'Waiting for you'].includes(n.state) || n.question || n.outgoing)
      .map((n) => {
        const over = view.board.nodes.find((x) => x.id === n.parent)
        const row = view.board.areas
          .flatMap((a) => a.checks.map((c) => ({ a, c })))
          .find(({ a, c }) => c.state === 'doing' && itemOwner(view.board, a, c) === n)?.c.text
        return [
          `- ${flat(n.name)} (${n.agent === 'claude' ? 'Claude' : 'GPT'}${over ? `, under ${flat(over.name)}` : ''})`,
          n.state === 'Waiting for you' || n.question ? 'asked something' : 'was working',
          row && `row: ${flat(row)}`,
          n.conversation && `chat ${n.conversation}`
        ]
          .filter(Boolean)
          .join('; ')
      })
  )
  return `Closed ${now.toLocaleString('en-US')}. In the middle of work: ${lines.length || 'nobody'}.\n${lines.join('\n')}\n`
}

export function keepWorkingAtClose(root: string, views: View[]) {
  try {
    const path = join(root, PAGE)
    writeFileSync(`${path}.new`, workingAtClose(views), { mode: 0o600 })
    renameSync(`${path}.new`, path)
  } catch {
    // Closing goes on without it.
  }
}

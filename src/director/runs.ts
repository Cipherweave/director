import { readFile, readdir } from 'node:fs/promises'
import { writeLatest } from './file-writer'
import { join } from 'node:path'
import { saveBoard, type View, type Board } from './shared'
import { root } from './runtime'
import { chooseFolder } from './setup'
const valid = /^[0-9a-f-]{36}$/i
const file = (id: string) => join(root, `run-${id}.json`)
import type { BrowserWindow } from 'electron'
export async function read(id: string, view: View, win: BrowserWindow): Promise<View | undefined> {
  if (!valid.test(id)) {
    throw new Error('Invalid run')
  }
  const saved = JSON.parse(await readFile(file(id), 'utf8'))
  if (!saved.board && saved.run === id) {
    const target = {
      ...view,
      folder: '',
      selected: undefined,
      plan: undefined,
      board: { run: id, nodes: [], areas: [] }
    }
    await chooseFolder(target, win, '')
    return target.folder ? { ...target, board: saved } : undefined
  }
  if (saved.board.run !== id) {
    throw new Error('Invalid run')
  }
  return saved
}
function packed(view: View) {
  return {
    ...view,
    available: [],
    quotas: undefined,
    plan: undefined,
    blocked: undefined,
    setupNotice: undefined,
    launchError: undefined,
    board: saveBoard(view.board)
  }
}
export async function archive(view: View) {
  if (valid.test(view.board.run)) {
    await save(file(view.board.run), { ...view, closedAt: Date.now() })
  }
}
export function stateData(view: View, others?: View[], active?: string, order?: string[]) {
  return { ...packed(view), others: others?.map(packed), active, order }
}
export function save(path: string, view: View, others?: View[], active?: string, order?: string[]) {
  return writeLatest(path, JSON.stringify(stateData(view, others, active, order)), true)
}
export async function runs(view: View) {
  const rows = []
  for (const name of await readdir(root)) {
    const id = name.match(/^run-([0-9a-f-]{36})\.json$/i)?.[1]
    if (!id || id === view.board.run) {
      continue
    }
    try {
      const raw = JSON.parse(await readFile(file(id), 'utf8'))
      const board: Board = raw.board ?? raw
      const first = board.nodes[0]
      if ((first || raw.terminal) && board.run === id) {
        rows.push({
          id,
          name: raw.terminal
            ? `Terminal · ${raw.folder}`
            : first.messages[0]?.text.split(/\s+/).slice(0, 9).join(' ') ||
              `Director · ${raw.folder || ''}`,
          date: raw.closedAt ?? first.start,
          count: board.nodes.length,
          legacy: !raw.board
        })
      }
    } catch {
      continue
    }
  }
  return rows.sort((a, b) => b.date - a.date)
}

import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { saveBoard, type View, type Board } from './shared'
import { root } from './runtime'
import { restore, chooseFolder } from './setup'
const valid = /^[0-9a-f-]{36}$/i
const file = (id: string) => join(root, `run-${id}.json`)
import type { BrowserWindow } from 'electron'
async function read(id: string, view: View, win: BrowserWindow): Promise<View | undefined> {
  if (!valid.test(id)) {
    throw new Error('Invalid run')
  }
  const saved = JSON.parse(readFileSync(file(id), 'utf8'))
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
export function save(path: string, view: View) {
  writeFileSync(
    `${path}.next`,
    JSON.stringify({
      ...view,
      available: [],
      quotas: undefined,
      plan: undefined,
      board: saveBoard(view.board)
    }),
    { mode: 0o600, flush: true }
  )
  renameSync(`${path}.next`, path)
}
export function runs(view: View) {
  const rows = []
  for (const name of readdirSync(root)) {
    const id = name.match(/^run-([0-9a-f-]{36})\.json$/i)?.[1]
    if (!id || id === view.board.run) {
      continue
    }
    try {
      const raw = JSON.parse(readFileSync(file(id), 'utf8'))
      const board: Board = raw.board ?? raw
      const first = board.nodes[0]
      if (first && board.run === id) {
        rows.push({
          id,
          name: first.messages[0]?.text.split(/\s+/).slice(0, 9).join(' ') || 'Director',
          date: first.start,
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
export async function switchRun(view: View, win: BrowserWindow, id?: string) {
  let target: View
  if (id) {
    const raw = await read(id, view, win)
    if (!raw) {
      return false
    }
    target = { ...raw, theme: view.theme, unknownTheme: view.unknownTheme }
  } else {
    target = {
      ...view,
      selected: undefined,
      plan: undefined,
      board: { nodes: [], areas: [], run: randomUUID() }
    }
  }
  if (view.board.nodes.length && valid.test(view.board.run)) {
    save(file(view.board.run), view)
  }
  await restore(target)
  Object.assign(view, { plan: undefined, wsl: false }, target)
  return true
}

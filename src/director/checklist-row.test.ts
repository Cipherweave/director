import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Task } from '../../design/agent-map/Task'
import { mapBoard } from './board'
import { item } from './keep-list-fixture'
import { phoneView } from './phone-view'
import type { Board, View } from './shared'
import type { MapCheck } from '../shared/agent-map/types'

const row = (fields: Partial<MapCheck> = {}) => {
  const check = item('Read the draft', fields)
  const board: Board = {
    run: 'test',
    nodes: [],
    areas: [{ id: 'area', name: 'Draft', checks: [check] }]
  }
  const mapped = mapBoard(board, 3000).areas[0].checks[0]
  const html = renderToStaticMarkup(
    createElement(Task, { item: mapped, state: mapped.mark, open: false, onOpen: () => {} })
  )
  const phone = phoneView({ board } as View).list[0].items[0]
  return { html, mapped, phone }
}
const ended = { who: 'Old helper', what: 'stopped working', at: 2000 } as const

it('shows nothing on a row but its sign and its name; the note is in the details', () => {
  const progress = 'The draft is ready for another read. '.repeat(20).trim()
  const { html, mapped, phone } = row({
    progress,
    said: 1000,
    last: ended,
    waits: 'Review',
    started: 900
  })
  const seen = html.replace(/<[^>]*>/g, '').trim()
  expect(seen).toBe('Read the draft')
  expect(mapped.detail.now).toBe(progress)
  expect(mapped.facts?.old).toBe(1000)
  expect(phone).toMatchObject({ note: progress, reason: 'Review' })
})

it('uses an empty ring for a started row', () => {
  const { html } = row({ started: 1000 })
  expect(html).toMatch(/data-started="true"[^>]*><\/span>/)
  const css = readFileSync('design/agent-map/marks.css', 'utf8')
  expect(css).toMatch(/\.am-chk\[data-started='true'\]\s*\{[^}]*border-radius: 50%;/)
  expect(css).not.toContain("[data-started='true']::before")
})

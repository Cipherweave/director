import { describe, expect, it, vi } from 'vitest'
import { recordProgress, progressText } from './progress-note'
import { buildHandover } from './handover-data'
import { reloadGate } from './reload-wait'
import { saveBoard } from './shared'
import type { Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 1,
    depth: parent ? 1 : 0,
    messages: [],
    ...extra
  }) as Chat

describe('the progress note', () => {
  it('keeps done, next and blockers short and bounded', () => {
    const n = node('h', 'd')
    for (let i = 0; i < 30; i++) {
      recordProgress(n, { done: `step ${i} ${'x'.repeat(500)}` })
    }
    recordProgress(n, { next: 'wire the footer' })
    recordProgress(n, { blocker: 'needs the key' })
    expect(n.progress!.done.length).toBeLessThanOrEqual(12)
    expect(n.progress!.done.at(-1)).toMatch(/^step 29/)
    expect(n.progress!.done.every((d) => d.length <= 300)).toBe(true)
    expect(progressText(n)).toMatch(/Next: wire the footer/)
    expect(progressText(n)).toMatch(/Blocked: needs the key/)
  })
  it('a finished step clears the blocker that it overcame only when told', () => {
    const n = node('h', 'd')
    recordProgress(n, { blocker: 'needs the key' })
    recordProgress(n, { blocker: null })
    expect(n.progress!.blockers).toEqual([])
  })
  it('survives a save', () => {
    const n = node('h', 'd')
    recordProgress(n, { next: 'a' })
    const saved = saveBoard({ nodes: [n], areas: [] } as never)
    expect(saved.nodes[0].progress?.next).toBe('a')
  })
  it('is in the handover for the fresh session', () => {
    const n = node('h', 'd')
    recordProgress(n, { done: 'built rows', next: 'test rows' })
    const h = buildHandover({
      node: n,
      nodes: [n],
      areas: [],
      folder: '/w',
      turns: [],
      notes: '',
      fullHistory: '/h',
      confirmation: 'c'
    })
    expect(h.progressNote).toMatch(/built rows/)
    expect(h.progressNote).toMatch(/Next: test rows/)
  })
})

describe('no chat is reloaded by itself', () => {
  const make = (health: Chat['health']) => {
    const helper = node('h', 'd', { ready: true, interactive: true, health })
    const view = { board: { nodes: [node('d', null), helper], areas: [] } } as unknown as View
    const reload = vi.fn()
    const gate = reloadGate(
      view,
      reload,
      () => false,
      () => undefined
    )
    return { helper, gate, reload }
  }
  it('leaves an idle chat alone after compactions, failures and reopened rows', () => {
    const { gate, reload, helper } = make({ compactions: 9, failed: 9, reopened: 9 })
    gate.tick()
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    expect(helper.reloadWhenFree).toBeUndefined()
  })
  it('still reloads it when asked', () => {
    const { gate, reload, helper } = make({ compactions: 9 })
    gate.request(helper)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

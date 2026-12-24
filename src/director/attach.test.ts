import { describe, expect, it, vi } from 'vitest'

vi.mock('./capacity', () => ({ checkStart: async () => ({ memory: 1 }) }))
vi.mock('./workers', () => ({
  makeChat: (name: string, agent: string, model: string, parent?: { id: string }) => ({
    id: `id-${name}`,
    parent: parent?.id ?? null,
    name,
    agent,
    model,
    state: 'Starting',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: []
  })
}))
import { attachChat, attachable, detachChat, watchTabs } from './attach'
import type { Chat, View } from './shared'

const SESSION = '0f9d2c1a-1111-4222-8333-444455556666'
function tab(extra: Partial<Chat>[] = []) {
  const director = {
    id: 'd',
    parent: null,
    name: 'Director',
    agent: 'claude',
    state: 'Idle',
    depth: 0,
    messages: [],
    folder: '/demo/project'
  }
  return {
    folder: '/demo/project',
    available: ['claude'],
    board: { run: 'r', areas: [], nodes: [director, ...extra] }
  } as unknown as View
}

describe('an existing chat as a manager', () => {
  it('opens the session under the Director with its own id and sends it nothing', async () => {
    const view = tab()
    const launched: [string, string, boolean | undefined, string | undefined][] = []
    const r = await attachChat(
      view,
      (n, text, returning) => launched.push([n.name, text, returning, n.conversation]),
      ' Research ',
      SESSION.toUpperCase()
    )
    expect(launched).toEqual([['Research', '', true, SESSION]])
    const m = view.board.nodes[1]
    expect([
      m.parent,
      m.kept,
      m.attached,
      m.interactive,
      m.folder,
      m.outgoing,
      m.messages.length
    ]).toEqual(['d', true, true, true, '/demo/project', undefined, 0])
    expect(view.board.areas.map((a) => [a.name, a.manager])).toEqual([['Research', m.id]])
    expect(r).toEqual({ manager: m.id, session: SESSION })
  })
  it('takes the checklist section of the same name instead of making a second one', async () => {
    const view = tab()
    view.board.areas.push({ id: 'a', name: 'research', manager: undefined, checks: [] })
    await attachChat(view, () => undefined, 'Research', SESSION)
    expect(view.board.areas.map((a) => [a.name, a.manager])).toEqual([['research', 'id-Research']])
  })
  it('refuses a session open in another tab', async () => {
    const other = tab([{ id: 'x', name: 'X', conversation: SESSION } as Chat])
    watchTabs(() => [other])
    await expect(attachChat(tab(), () => undefined, 'Research', SESSION)).rejects.toThrow(
      'already open'
    )
    watchTabs(() => [])
  })
  it('refuses a wrong id, a missing folder, a taken name, and a session that is open in any tab', () => {
    const view = tab()
    expect(() => attachable(view, [], 'Research', 'not-an-id')).toThrow('enter a Claude session ID')
    expect(() => attachable({ ...view, folder: '' } as View, [], 'Research', SESSION)).toThrow(
      'original folder'
    )
    expect(() => attachable(view, [], '', SESSION)).toThrow('Enter a name')
    expect(() => attachable(view, [], ' you ', SESSION)).toThrow('Enter a name')
    expect(() => attachable(view, [], 'director', SESSION)).toThrow('Choose another name')
    const other = tab([{ id: 'x', name: 'X', conversation: SESSION } as Chat])
    expect(() => attachable(view, [other], 'Research', SESSION)).toThrow('already open')
    watchTabs(() => [other])
    // One that was closed earlier can be attached again.
    const closed = tab([{ id: 'x', name: 'X', conversation: SESSION, archived: true } as Chat])
    expect(attachable(view, [closed], 'Research', SESSION).id).toBe(SESSION)
  })
})

describe('detach', () => {
  const manager = (extra: Partial<Chat> = {}) =>
    ({
      id: 'm',
      parent: 'd',
      name: 'Research',
      agent: 'claude',
      state: 'Idle',
      kept: true,
      conversation: SESSION,
      depth: 1,
      messages: [],
      ...extra
    }) as Chat
  it('closes the manager here and hands back its session for a tab of its own', () => {
    const view = tab([
      manager(),
      { id: 'h', parent: 'm', name: 'Helper', state: 'Done', messages: [] } as unknown as Chat
    ])
    view.board.areas.push({ id: 'a', name: 'Research', manager: 'm', checks: [] }, {
      id: 'b',
      name: 'Kept',
      manager: 'm',
      checks: [{ id: '1' }]
    } as never)
    const closed: string[] = []
    expect(detachChat(view, view.board.nodes[1], (n) => closed.push(n.name))).toBe(SESSION)
    expect(closed).toEqual(['Helper', 'Research'])
    expect(view.board.nodes.slice(1).map((n) => [n.archived, n.conversation])).toEqual([
      [true, undefined],
      [true, undefined]
    ])
    expect(view.board.areas.map((a) => [a.name, a.manager])).toEqual([['Kept', undefined]])
  })
  it('waits for a working manager or helper, and is only for a manager with a session', () => {
    expect(() => detachChat(tab(), manager({ state: 'Working' }), () => undefined)).toThrow(
      'It is working'
    )
    const busy = tab([
      manager(),
      { id: 'h', parent: 'm', state: 'Working', messages: [] } as unknown as Chat
    ])
    expect(() => detachChat(busy, busy.board.nodes[1], () => undefined)).toThrow(
      'helpers are still working'
    )
    expect(() => detachChat(tab(), manager({ conversation: undefined }), () => undefined)).toThrow(
      'Only a manager'
    )
    expect(() => detachChat(tab(), undefined, () => undefined)).toThrow('Only a manager')
  })
})

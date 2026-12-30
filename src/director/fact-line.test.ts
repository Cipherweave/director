// The app's own line of fact: after an update, to a Codex chat whose turn the update cut off, once.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fake, node, reopened, start, by, prompt } from './comeback-fixture'
import { phoneView } from './phone-view'
import { rooms } from './room-state'
import type { Chat } from './shared'

const LINE =
  'From Director, the app, not from a person: Director was updated, and this chat was cut off in the middle of its work. You can go on where you stopped.'

beforeEach(() => {
  vi.useFakeTimers()
  process.env.APP_BUILD_STAMP = 'same'
  Object.assign(fake, { starts: [], asked: [], helper: '', have: ['claude', 'codex'] })
})
afterEach(() => {
  rooms.reading(Date.now() + 3600000, [])
  vi.useRealTimers()
})

const codex = (extra: Partial<Chat> = {}) => ({ agent: 'codex', ...extra }) as Partial<Chat>
async function open(nodes: Chat[], before?: string) {
  const view = reopened(nodes)
  const { done, tabs } = await start([view], undefined, before)
  await vi.advanceTimersByTimeAsync(90000)
  await done
  for (const n of view.board.nodes) {
    if (fake.starts.some((s) => s.id === n.id)) prompt(n.id)
  }
  await vi.advanceTimersByTimeAsync(5000)
  return { view, host: tabs[0].host }
}

it('is written once to every Codex chat an update cut off: the leading one, a manager, a helper', async () => {
  const { view } = await open(
    [
      node('Director', null, codex({ state: 'Working' })),
      node('Garden', 'Director', codex({ state: 'Working' })),
      node('Pond', 'Garden', codex({ state: 'Working' })),
      node('Shed', 'Director', codex()),
      node('Barn', 'Director', { state: 'Working' })
    ],
    'old'
  )
  expect(fake.asked).toEqual(['Director', 'Garden', 'Pond'].map((id) => `${id}: ${LINE}`))
  // In the chat it stands under the app's name, never as the person's own words.
  expect(by(view, 'Garden').outgoing).toMatchObject({ from: 'Director app', text: LINE })

  // Opened again, the same version or a newer one: at rest by now, it is told nothing more.
  for (const before of ['same', 'old']) {
    const nodes = view.board.nodes.map(
      (n) => ({ ...n, state: 'Idle', outgoing: undefined }) as Chat
    )
    Object.assign(fake, { starts: [], asked: [] })
    await open(nodes, before)
    expect(fake.asked).toEqual([])
  }
})

it.each(['same', undefined])('is not written without an update (%s)', async (before) => {
  await open(
    [node('Director', null), node('Garden', 'Director', codex({ state: 'Working' }))],
    before
  )
  expect(fake.asked).toEqual([])
})

it('is not written to one that was stopped, paused, at a question or in a permission request', async () => {
  await open(
    [
      node('Director', null),
      node('Esc', 'Director', codex({ state: 'Idle', broken: true })),
      node('Paused', 'Director', codex({ state: 'Paused', held: true, cut: true })),
      node('Asked', 'Director', codex({ state: 'Waiting for you', question: true })),
      node('Allow', 'Director', codex({ state: 'Waiting for you' })),
      node('Lost', 'Director', codex({ state: 'Paused', cut: 'question' }))
    ],
    'old'
  )
  expect(fake.asked).toEqual([])
})

it('is not written into a new chat that took the place of a lost one', async () => {
  await open(
    [
      node('Director', null),
      node('Garden', 'Director', codex({ state: 'Working', conversation: undefined }))
    ],
    'old'
  )
  expect(fake.asked).toEqual([])
})

it('says so in the chat when it could not be sent', async () => {
  const view = reopened([
    node('Director', null),
    node('Garden', 'Director', codex({ state: 'Working' }))
  ])
  const { done } = await start([view], undefined, 'old')
  await vi.advanceTimersByTimeAsync(90000)
  await done
  const n = by(view, 'Garden')
  expect(n.queued).toMatchObject([{ text: LINE, from: 'Director app' }])
  fake.starts.findLast((s) => s.id === 'Garden')!.receive({ failure: 'It exited with code 1.' })
  expect(fake.asked).toEqual([])
  expect(n.queued ?? []).toEqual([])
  expect(n.messages.filter((m) => m.note).map((m) => m.text)).toContain(`Not sent: ${LINE}`)
})

it('reaches the leading chat after its Reload too, and a helper', async () => {
  const { view, host } = await open([
    node('Director', null),
    node('Garden', 'Director'),
    node('Pond', 'Garden')
  ])
  for (const n of view.board.nodes) {
    n.queued = [{ text: 'The reload is finished.', from: 'Director app', at: 1, fact: true }]
    host.deliver(n)
  }
  expect(fake.asked).toEqual(
    ['Director', 'Garden', 'Pond'].map((id) => `${id}: The reload is finished.`)
  )
})

it('stays in Chat and on the phone as a note of the app, never as words of the person or the agent', async () => {
  const { view } = await open(
    [node('Director', null), node('Garden', 'Director', codex({ state: 'Working' }))],
    'old'
  )
  const n = by(view, 'Garden')
  fake.starts.findLast((s) => s.id === 'Garden')!.receive({ user: LINE })
  expect(n.outgoing).toBeUndefined()
  expect(n.messages.at(-1)).toMatchObject({ from: 'Director app', text: LINE, note: true })
  expect(phoneView(view, 'Garden').chat!.messages.at(-1)).toMatchObject({
    you: false,
    note: true,
    text: LINE
  })
})

it('waits again when Codex had no room for it, and still goes in once', async () => {
  const { view } = await open([node('Director', null, codex({ state: 'Working' }))], 'old')
  const n = by(view, 'Director')
  const { receive } = fake.starts.at(-1)!
  receive({ lost: 'once' })
  expect(n.queued).toMatchObject([{ text: LINE, fact: true }])
  receive({ screenState: 'ready' })
  await vi.advanceTimersByTimeAsync(5000)
  expect(fake.asked).toEqual([`Director: ${LINE}`, `Director: ${LINE}`])
  expect(n.queued ?? []).toEqual([])
})

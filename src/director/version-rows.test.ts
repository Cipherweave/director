// A built row that only an update can show names its version, rests until that version is live, and
// is then named to its manager. The app ticks none of them.
import { expect, it } from 'vitest'
import { itemWords } from '../shared/agent-map/layers'
import { checklist } from './checklist'
import { flags } from './commands'
import { item, setup } from './keep-list-fixture'
import { finishHook, wakeManagers } from './manager-finish'
import type { Board, Chat } from './shared'

const run = (board: Board, n: Chat, ...args: string[]) =>
  checklist(board, n, flags(args)) as Record<string, unknown>
const built = (name: string) => ['--ready', name, '--release', '1.4', '--proof', 'Tried in a trial']
const stop = (s: ReturnType<typeof setup>, now?: number) => {
  s.m.state = 'Idle'
  return finishHook(s.board, s.m, { hook_event_name: 'Stop', background_count: 0 }, now)
}

it('a row marked built without a version is asked for one, a helper is not', () => {
  const [cake, pie] = [item('Cake'), item('Pie')]
  const s = setup([cake, pie])
  expect(run(s.board, s.m, '--ready', 'Cake').message).toContain('--release "version"')
  expect(run(s.board, s.h, '--ready', 'Pie').message).toBeUndefined()
  expect(run(s.board, s.m, '--ready', 'Cake', '--release', '1.4').message).toContain('--proof')
  expect(s.mark(cake)).toBe('ready')
  expect(run(s.board, s.m, ...built('Cake')).message).toContain('--live yes')
  expect(s.mark(cake)).toBe('update')
  expect(itemWords('update', cake)).toBe('Waits for version 1.4')
})

it('it rests until its version is live; one without a version or a proof does not', () => {
  const [cake, pie, tea] = [item('Cake'), item('Pie'), item('Tea')]
  const s = setup([cake, pie, tea])
  run(s.board, s.m, ...built('Cake'))
  run(s.board, s.m, '--ready', 'Pie')
  run(s.board, s.m, '--ready', 'Tea', '--release', '1.4')
  const said = stop(s)
  expect(said).not.toContain('Cake')
  expect(said).toContain('Pie')
  expect(said).toContain('Tea')
})

it('once the version is live exactly its rows are named to their manager, once, and none is ticked', () => {
  const [cake, pie] = [item('Cake'), item('Pie')]
  const s = setup([cake, pie])
  run(s.board, s.m, ...built('Cake'))
  run(s.board, s.m, '--ready', 'Pie', '--release', '1.5', '--proof', 'Tried')
  const sent: string[] = []
  const look = (now: number) =>
    wakeManagers(
      s.board,
      () => true,
      (_, text) => !!sent.push(text),
      now
    )
  const now = Date.now()
  expect(stop(s, now)).toBeUndefined()
  look(now)
  expect(sent).toEqual([])
  expect(run(s.board, s.d, '--release', '1.4', '--live', 'yes')).toMatchObject({
    name: '1.4',
    live: [{ text: 'Cake' }],
    items: []
  })
  look(now + 1000)
  look(now + 2000)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('"Cake"')
  expect(sent[0]).toContain('1.4 is live')
  expect(sent[0]).not.toContain('Pie')
  expect(cake).toMatchObject({ state: 'open', ready: true, installedIn: '1.4' })
  expect(s.mark(cake)).toBe('confirm')
  expect(s.mark(pie)).toBe('update')
  expect(stop(s, now + 3000)).toContain('Cake')
  run(s.board, s.m, '--done', 'Cake', '--proof', 'Seen live')
  expect(s.mark(cake)).toBe('done')
  expect(stop(s, now + 4000)).toBeUndefined()
})

it('a later version on the same row lets it rest again', () => {
  const cake = item('Cake')
  const s = setup([cake])
  run(s.board, s.m, ...built('Cake'))
  run(s.board, s.d, '--release', '1.4', '--live', 'yes')
  run(s.board, s.m, '--ready', 'Cake', '--progress', 'Looking')
  expect(s.mark(cake)).toBe('confirm')
  expect(stop(s)).toContain('Cake')
  run(s.board, s.m, '--ready', 'Cake', '--release', '1.5', '--proof', 'Repaired')
  expect(cake.installedIn).toBeUndefined()
  expect(stop(s)).toBeUndefined()
})

// Seen on 1 January 2027: the version was live, the row waited for the person's yes, and the list
// said "Waits for its version". Nobody saw that an answer was missing.
it.each([{}, { installedIn: '1.4' }])(
  'shows a wait for the person before the version %j',
  (live) => {
    for (const state of ['open', 'doing'] as const) {
      const built = { state, ready: true, release: '1.4', checked: 'Tests green', ...live }
      const asks = item('Mail', { ...built, waits: 'Sam: yes to switching it on' })
      const other = item('Shop', { ...built, waits: 'Wedding: check the build' })
      const { board, mark } = setup([asks, other])
      Object.assign(board, { person: 'Sam' })
      expect(mark(asks)).toBe('asks')
      expect(mark(other)).toBe('installedIn' in live ? 'confirm' : 'update')
    }
  }
)

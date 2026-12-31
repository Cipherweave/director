import { mapBoard as beforeMap } from './fixtures/board-before'
import { mapBoard } from './board'
import { expect, test, vi } from 'vitest'
import { readBoard } from './board-index'
import * as before from './fixtures/item-state-before'
import * as after from './item-state'
import { board as fixture } from './small-board-fixture'

test('indexed ownership and marks match the previous rules through random changes', () => {
  vi.useFakeTimers()
  vi.setSystemTime(10000000)
  let seed = 2048
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  for (let round = 0; round < 80; round++) {
    const board = fixture(
      Array.from({ length: 14 }, (_, i) => ({
        id: `row-${i}`,
        text: `Task ${i}`,
        state: ['open', 'doing', 'done'][random(3)] as 'open',
        assignee: `h${random(12)}`,
        given: [`h${random(12)}`, `h${random(12)}`],
        updated: random(5),
        ready: random(9) === 0 ? true : undefined,
        started: random(3) ? 1 : undefined,
        paused: random(6) === 0,
        waits: ['', 'Person: question', 'until 2099-01-01', 'helper: answer'][random(4)]
      })),
      Array.from({ length: 12 }, (_, i) => ({
        id: `h${i}`,
        name: `Worker ${i}`,
        parent: i ? `h${Math.floor((i - 1) / 2)}` : 'm',
        kept: random(3) === 0,
        state: ['Working', 'Idle', 'Done', 'Paused'][random(4)] as 'Working',
        archived: random(4) === 0,
        removed: random(7) === 0,
        retired: random(8) === 0,
        question: random(6) === 0,
        askedAt: 100,
        workingItem: random(3) ? undefined : `row-${random(14)}`
      }))
    )
    board.nodes.forEach((n, i) => {
      n.name ??= `Agent ${i}`
    })
    for (let change = 0; change < 10; change++) {
      const n = board.nodes[random(board.nodes.length)]
      n.archived = !n.archived
      n.state = ['Working', 'Idle', 'Done'][random(3)] as 'Working'
      const row = board.areas[0].checks[random(14)]
      row.state = ['open', 'doing', 'done'][random(3)] as 'open'
      row.assignee = `h${random(12)}`
      readBoard(board, () => {
        // Waits, linked helpers and row activity have their own projection tests.
        const plain = <
          T extends {
            nodes: object[]
            areas: { checks: { detail: object }[] }[]
          }
        >({
          nodes,
          ...rest
        }: T) => ({
          ...rest,
          areas: rest.areas.map((a) => ({
            ...a,
            checks: a.checks.map((c) => ({
              ...c,
              facts: undefined,
              asksOnly: undefined,
              detail: { ...c.detail, linked: undefined }
            }))
          })),
          nodes: nodes.map((n) => ({
            ...n,
            waits: undefined,
            waitsFor: undefined,
            item: undefined,
            linkedItems: undefined
          }))
        })
        expect(plain(mapBoard(board, Date.now()))).toEqual(plain(beforeMap(board, Date.now())))
        for (const area of board.areas)
          for (const item of area.checks) {
            expect(after.itemOwner(board, area, item)?.id).toBe(
              before.itemOwner(board, area, item)?.id
            )
            expect(after.itemMark(board, area, item)).toBe(before.itemMark(board, area, item))
            expect(after.waiter(board, item)?.id).toBe(before.waiter(board, item)?.id)
            expect(after.givenTo(board, item).map((n) => n.id)).toEqual(
              before.givenTo(board, item).map((n) => n.id)
            )
          }
        for (const n of board.nodes) {
          expect(after.atWork(board, n.id)).toBe(before.atWork(board, n.id))
          expect(after.openItems(board, n).map((c) => c.id)).toEqual(
            before.openItems(board, n).map((c) => c.id)
          )
        }
      })
      // A separate call after an in-place mutation must see it, even in this same JS turn.
      row.state = 'done'
      expect(after.itemMark(board, board.areas[0], row)).toBe('done')
    }
  }
  vi.useRealTimers()
})

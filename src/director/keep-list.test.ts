import { describe, expect, it, vi } from 'vitest'
import { BEGUN, UNREAD } from './keep-list'
import { mapBoard } from './board'
import { handIn, turnEnded } from './task'
import { teamNote } from './team-note'
import { turnNote } from './turn-note'
import type { Chat } from './shared'
import { NOW, item, row, setup } from './keep-list-fixture'

describe('the checklist follows from what the agents answer', () => {
  it('ticks what was checked and is with the person, and gives the proof and its time', async () => {
    const cake = item('Order the cake', { given: ['Ana'] })
    const { h, turn, board } = setup([cake])
    const at = await turn(
      h,
      'Wedding',
      'Order the cake.',
      'The cake is ordered. I compared date and address. The bakery has confirmed it.',
      {
        items: [
          row(1, 'finished', 'The cake is ordered', {
            checked: 'I compared date and address',
            reached: 'The bakery has confirmed it'
          })
        ]
      }
    )
    expect(cake).toMatchObject({ state: 'done', updated: at })
    expect(cake.proof).toBe('Ana: “I compared date and address” · “The bakery has confirmed it”')
    expect(mapBoard(board, 1).areas[0].checks[0]).toMatchObject({ mark: 'done' })
  })
  it('never ticks on words that are not in the answer', async () => {
    const cake = item('Order the cake', { given: ['Ana'] })
    const { h, turn } = setup([cake])
    await turn(h, 'Wedding', 'Order the cake.', 'I am looking at two bakeries.', {
      items: [
        row(1, 'finished', 'It is ordered', { checked: 'Checked it', reached: 'It is there' })
      ]
    })
    expect(cake).toMatchObject({ state: 'open', revision: 0 })
  })
  it('knows words again that were copied without the marks around them', async () => {
    const tags = item('Price tags', { given: ['Ana'] })
    const { h, turn } = setup([tags])
    await turn(
      h,
      'Wedding',
      'Write the tags.',
      '`tags.txt` is in `/home/me/work/`, with five breads. I read it back: **all five** have a price.',
      {
        items: [
          row(1, 'finished', 'tags.txt is in /home/me/work/, with five breads', {
            checked: 'I read it back: all five have a price',
            reached: 'tags.txt is in /home/me/work/, with five breads'
          })
        ]
      }
    )
    expect(tags.state).toBe('done')
  })
  it('takes the only question of an answer when the reader forgets its words, never one of two', async () => {
    const bus = item('Book the bus')
    const { m, turn, ask } = setup([bus])
    const forgot = { items: [row(1, 'asks', '')] }
    await turn(m, 'You', 'Book it.', 'At 8 or at 9? And for how many people?', forgot)
    expect(bus.question).toBeUndefined()
    ask.mockClear()
    await turn(m, 'You', 'Book it.', 'Two buses are free. Should it leave at 8 or at 9?', forgot)
    expect(bus.question).toBe('Should it leave at 8 or at 9?')
    expect(ask).toHaveBeenCalledTimes(1)
  })
  it('never shows as a question what only says where the work is', async () => {
    const sign = item('Write the sign')
    const { m, turn } = setup([sign])
    const there = 'The sign is in sign.txt.'
    await turn(m, 'You', 'Write it.', `${there} Please confirm the hours.`, {
      items: [row(1, 'asks', there, { reached: there })]
    })
    expect(sign.question).toBeUndefined()
  })
  it('says by name who looks at finished work, and ticks when that one passes it on', async () => {
    const cards = item('Write the cards', { given: ['Ana'] })
    const { h, m, turn, mark, board } = setup([cards])
    await turn(h, 'Wedding', 'Write them.', 'All 40 cards are written, they are in cards.pdf.', {
      items: [row(1, 'finished', 'All 40 cards are written', { reached: 'they are in cards.pdf' })]
    })
    expect(mark(cards)).toBe('doing')
    expect(mapBoard(board, 1).areas[0].checks[0]).toMatchObject({ checker: 'Wedding' })
    expect(turnNote(board, m, true)).toContain(
      'Finished, waits for your check:\n- Write the cards, by Ana'
    )
    await turn(m, 'Team', 'News.', 'The cards are in cards.pdf, take a look.', {
      items: [row(1, 'finished', 'The cards are', { reached: 'in cards.pdf' })]
    })
    expect(cards.state).toBe('done')
  })
  it('asks the person once, on top, until the agent works again after the answer', async () => {
    const bus = item('Book the bus')
    const { m, turn, mark, board, keeper } = setup([bus])
    const answer = 'Two buses are free. Should it leave at 8 or at 9?'
    await turn(m, 'Director', 'Book it.', answer, {
      items: [row(1, 'asks', 'Should it leave at 8 or at 9?')]
    })
    expect([mark(bus), bus.question]).toEqual(['asks', 'Should it leave at 8 or at 9?'])
    expect(turnNote(board, m, true)).toContain(
      'waits for the person: “Should it leave at 8 or at 9?”'
    )
    m.messages.push({ from: 'You', text: 'At 9', at: NOW } as Chat['messages'][0])
    m.state = 'Working'
    keeper.tick(NOW)
    expect([mark(bus), bus.question]).toEqual(['doing', undefined])
  })
  it('asks on top too while its program shows a question box, and no longer', () => {
    const bus = item('Book the bus', { state: 'doing', assignee: 'Wedding' })
    const { m, mark, board } = setup([bus])
    Object.assign(m, { state: 'Waiting for you', question: true, askedAt: Date.now() - 1000 })
    expect(mark(bus)).not.toBe('asks')
    m.askedAt = Date.now() - 5000
    expect(mark(bus)).toBe('asks')
    expect(mapBoard(board, 1).areas[0].checks[0]).toMatchObject({ waitsIn: 'Wedding' })
    Object.assign(m, { state: 'Working', question: false })
    expect(mark(bus)).toBe('doing')
  })
  it('opens a ticked item again when it fails later, with the words that say so', async () => {
    const form = item('Contact form', { state: 'done', completed: NOW - 3600000, proof: 'x' })
    const { d, turn } = setup([form])
    await turn(d, 'You', 'The form is broken again.', 'I will have it looked at.', {
      items: [row(1, 'failed', 'The form is broken again')]
    })
    expect(form).toMatchObject({
      state: 'open',
      proof: undefined,
      progress: 'Failed later: “The form is broken again”'
    })
  })
  it('lets a mark of this very turn stand', async () => {
    const menu = item('Menu', { state: 'doing', assignee: 'Wedding', marked: NOW, updated: NOW })
    const { m, turn } = setup([menu])
    await turn(m, 'Director', 'The menu.', 'The menu is finished. I read it twice. It is here.', {
      items: [row(1, 'finished', 'The menu is finished', { checked: 'I read it twice' })]
    })
    expect(menu.state).toBe('doing')
  })
  it('leaves the list alone and tells the parent when nothing fits', async () => {
    const bus = item('Book the bus', { given: ['Ana'] })
    const { h, m, turn, board } = setup([bus])
    h.task = { state: 'handed in', at: NOW }
    await turn(h, 'Wedding', 'Book it.', 'I repaired the printer.', {
      items: [],
      loose: 'I repaired the printer.'
    })
    expect(bus.revision).toBe(0)
    h.result!.at = NOW - 60000
    h.read!.answer = h.result!.at
    expect(teamNote(board, m, NOW)?.text).toContain(
      'Fits no item of the list: “I repaired the printer.”'
    )
  })
  it('adds what the person asked for while the Director works on it, once', async () => {
    const { d, keeper, board, ask } = setup()
    d.messages.push({
      from: 'You',
      text: 'Find a band and write the invitations.',
      at: NOW - BEGUN
    } as Chat['messages'][0])
    ask.mockResolvedValueOnce({
      text: JSON.stringify({
        items: [],
        new: [
          { text: 'Find a band', section: 'Wedding', state: 'working', words: 'Find a band' },
          { text: 'Write the invitations', section: 'Wedding', state: 'working' }
        ]
      }),
      spent: { in: 1, out: 1 }
    })
    keeper.tick(NOW)
    await vi.waitFor(() => expect(board.areas[0].checks.length).toBe(2))
    expect(board.areas[0].checks.map((c) => c.text)).toEqual([
      'Find a band',
      'Write the invitations'
    ])
    keeper.tick(NOW + 5000)
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('an answer that is not read yet', () => {
  it('never shows its item as left alone, or as waiting for a check', () => {
    const cake = item('Cake', { state: 'doing', assignee: 'Ana', given: ['Ana'] })
    const { h, board, mark } = setup([cake])
    h.result = { text: 'Done.', at: NOW } as Chat['result']
    turnEnded(board, h)
    expect(mark(cake)).toBe('doing')
    handIn(board, h, 'The cake is ordered.')
    expect([mark(cake), cake.ready, cake.waits]).toEqual([
      'doing',
      undefined,
      'Owner: check reported work'
    ])
    expect(teamNote(board, board.nodes[1], NOW + 10000)?.text ?? '').not.toContain('finished')
  })
  it('is read once more at once when the reader slips, and never a third time', async () => {
    const cake = item('Cake', { given: ['Ana'] })
    const { h, ask, turn } = setup([cake])
    const slip = { items: [row(1, 'finished', '')] }
    ask.mockResolvedValueOnce({ text: 'not {json', spent: { in: 1, out: 1 } })
    await turn(h, 'Wedding', 'Cake.', 'The cake is ordered.', {
      items: [row(1, 'finished', 'The cake is ordered')]
    })
    expect([ask.mock.calls.length, cake.ready, cake.waits]).toEqual([
      2,
      undefined,
      'Owner: check reported work'
    ])
    ask.mockResolvedValue({ text: JSON.stringify(slip), spent: { in: 1, out: 1 } })
    await turn(h, 'Wedding', 'And?', 'The cake is here.')
    expect(ask).toHaveBeenCalledTimes(4)
  })
  it('is read after a restart', async () => {
    const cake = item('Cake', { given: ['Ana'] })
    const { h, keeper, ask } = setup([cake])
    h.state = 'Done'
    h.archived = true
    h.result = { text: 'The cake is ordered.', at: NOW - 3600000 } as Chat['result']
    ask.mockResolvedValueOnce({
      text: JSON.stringify({ items: [row(1, 'finished', 'The cake is ordered')] }),
      spent: { in: 1, out: 1 }
    })
    keeper.tick(NOW)
    await vi.waitFor(() =>
      expect(cake).toMatchObject({ waits: 'Owner: check reported work', updated: NOW - 3600000 })
    )
  })
  it('gives its first sentence when the reader fails, tries three times more, then says so', async () => {
    const cake = item('Cake', { given: ['Ana'] })
    const { h, keeper, ask, turn } = setup([cake])
    await turn(h, 'Wedding', 'Cake.', 'Two bakeries have answered so far. More tomorrow.')
    expect(cake).toMatchObject({
      state: 'open',
      progress: 'Two bakeries have answered so far. More tomorrow.'
    })
    keeper.tick(NOW)
    expect(ask).toHaveBeenCalledTimes(1)
    for (const _ of [1, 2, 3, 4]) {
      keeper.tick(Date.now() + 400000)
      await vi.waitFor(() => expect(keeper.busy()).toBe(0))
    }
    expect([ask.mock.calls.length, h.loose]).toEqual([4, UNREAD])
  })
  it('costs nothing when the person switched it off', () => {
    const { h, view, keeper, ask } = setup([item('Cake', { given: ['Ana'] })])
    h.result = { text: 'x', at: NOW } as Chat['result']
    h.reading = 'waits'
    view.settings = { ...view.settings!, keepList: false }
    keeper.tick(NOW)
    expect([ask.mock.calls.length, h.reading]).toEqual([0, undefined])
  })
})

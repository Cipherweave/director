import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { waitingText, type KeeperList, type Tell } from './keeper'

// The Go part writes this file and its test holds it to it (tell_test.go).
const sample: { tell: Tell; list: KeeperList } = JSON.parse(
  readFileSync('config/agent-map/host/keeper/testdata/tell.json', 'utf8')
)

it('says what a start waits for and since when', () => {
  expect(waitingText(sample.tell)).toMatch(/^Waiting for free Windows memory, since \d/)
  expect(
    waitingText({ ...sample.tell, short: undefined, note: 'Waiting for an earlier request' })
  ).toMatch(/^Waiting for an earlier request, since /)
  expect(waitingText({ ...sample.tell, state: 'running' })).toBe('')
})

it('has every row, also the one nobody can read', () => {
  expect(sample.list.rows.map((r) => [r.id, r.state, !!r.unsure])).toEqual([
    ['a1', 'running', false],
    ['b2', 'waiting', false],
    ['c3', undefined, true]
  ])
  expect(sample.list.rows[0].held).toEqual({
    'windows memory': 209715200,
    'windows promise': 272629760
  })
})

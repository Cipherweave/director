import { expect, it } from 'vitest'
import { taskName } from './read-apply'

it.each([
  'start a crew to wrap up the boxes PLEASE',
  'THE KETTLE BOILS AND COOLS WITH THE KITCHEN LIGHT. SWAP THIS',
  'pls wahsh all of them',
  'the oven went cold again wtf now?? carry on',
  'HOW MANY BOXES???',
  'bro ask the baker to pause bro it is using a lot of flour',
  'MOVE THAT BENCH',
  'Why is the oven running at 90?',
  'No baking until Kim said OK in the note; mix the dough, say it is ready, then wait for it'
])('a chat line never becomes an item: %s', (line) => {
  expect(taskName(line)).toBe(false)
})

it.each([
  'Garden plan for neighbours without a shed',
  'First paper booklet and index',
  'Warmer kitchen on cold mornings'
])('a task name does: %s', (name) => {
  expect(taskName(name)).toBe(true)
})

import { expect, it } from 'vitest'
import { taskName } from './read-apply'

it.each([
  'launch a swarm to finish up the tasks PLEASE',
  'THE ANTIVIRUS STOPS AND STARTS WITH DIRECTOR APP. FIX THIS',
  'pls dleelte all of them',
  'the app got froze again wtf man?? continue',
  'HOW MUCH MOREE???',
  'bro tell the defender to stop bro its taking a lot of resoureces',
  'FIX THAT SHITTT',
  'Why my CPU is running at 100?',
  'No install until Sam said OK in chat; prepare the batch, report ready to install, then wait for it'
])('a chat line never becomes an item: %s', (line) => {
  expect(taskName(line)).toBe(false)
})

it.each([
  'Windows mode for friends without Ubuntu',
  'First public download and README',
  'Faster start on new computers'
])('a task name does: %s', (name) => {
  expect(taskName(name)).toBe(true)
})

import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import type { WebContents } from 'electron'
import { watchWindow } from './window-watch'

it('writes a frozen window, what it was running and how long it took to answer again', async () => {
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: {
      collectJavaScriptCallStack: async () =>
        'Error\n    at paint (map.js:10)\n    at tick (map.js:2)'
    }
  })
  const lines: string[] = []
  watchWindow(contents as unknown as WebContents, (line) => lines.push(line))
  contents.emit('unresponsive')
  await new Promise((resolve) => setTimeout(resolve, 20))
  contents.emit('responsive')
  expect(lines[0]).toBe('stall: window not responding')
  expect(lines[1]).toBe(
    'stall: window was running Error <     at paint (map.js:10) <     at tick (map.js:2)'
  )
  expect(lines[2]).toMatch(/^stall: window responding again after \d+ ms$/)
  contents.emit('responsive')
  expect(lines).toHaveLength(3)
})

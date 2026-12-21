import { expect, it } from 'vitest'
import { printedHistory } from './terminal-history'

it('carries printed lines through two Reloads without replaying controls or a live prompt', async () => {
  const first = printedHistory(
    'Résumé 123456789\r\n\x1b[31mSecond\x1b[0m\r\n\x1b]52;c;YWJj\x07Prompt\r\n',
    [10, 2]
  )
  const second = await printedHistory('Third\r\nNew prompt\r\n', [20, 2], first)
  expect(second).toBe('Résumé 123456789\r\nSecond\r\nThird')
})

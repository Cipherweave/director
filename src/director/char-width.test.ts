import { expect, it } from 'vitest'
import { cells } from './char-width'
import { usageScreen } from './usage-screen'

it.each([
  ['abc é', 5],
  ['e\u0301', 1],
  ['漢字', 4],
  ['😀', 2],
  ['✅ ok', 5],
  ['❤', 1],
  ['❤️', 2],
  ['👍🏽', 2],
  ['👩‍💻', 2],
  ['🇫🇷🇩🇪', 4],
  ['1️⃣ 12', 5],
  ['سلام', 4]
])('%s takes %i cells', (text, width) => {
  expect(cells(text)).toBe(width)
})

// Codex draws the words over its example and leaves out the second cell of an emoji. Seen on
// 2027-01-01: "Done 😀d and ✅d", and the message was never sent.
it('nothing of what stood there before shows through the second cell of an emoji', async () => {
  const parser = usageScreen()
  parser.resize(40, 3)
  const put = (ansi: string) => new Promise<void>((done) => parser.feed(Buffer.from(ansi), done))
  await put('› Ask Codex to do anything')
  await put('\x1b[1;3H😀\x1b[1;5H and ✅\x1b[1;12H 👍🏽\x1b[1;15H ok\x1b[K')
  expect(parser.text().trim()).toBe('› 😀 and ✅ 👍🏽 ok')
  expect(parser.solid().trim()).toBe('› 😀 and ✅ 👍🏽 ok')
  parser.dispose()
})

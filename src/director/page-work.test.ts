// What keeps a page still while nothing happens on it. Each of these once cost work for every picture
// or every message; the browser's own trace named them.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = (folder: string) =>
  readdirSync(new URL(folder, import.meta.url))
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(new URL(folder + name, import.meta.url), 'utf8'))
    .join('\n')
const all = css('./') + css('../../design/agent-map/')
/** The keyframes of every animation by name, and the names that run for ever. */
const frames = (name: string) =>
  all.match(new RegExp(`@keyframes ${name}\\s*\\{(?:[^{}]*\\{[^{}]*\\})*\\s*\\}`))?.[0] ?? ''

it('no style asks what is anywhere in the page, or in the chat', () => {
  const asked = all.match(
    /(?:^|[,\s}])(?:html|body|:root|#root|main|\.chat)[^\s,{]*:has\([^{]*\{/gm
  )
  expect(asked).toBeNull()
})
it('the sign of work moves by itself, without the page', () => {
  const sign = readFileSync(new URL('./working.css', import.meta.url), 'utf8')
  const moves = (name: string) =>
    [...frames(name).matchAll(/^\s+([a-z-]+):/gm)]
      .map((m) => m[1])
      .filter((p) => p !== 'animation-timing-function')
  for (const [, name] of sign.matchAll(/@keyframes (\w+)/g)) {
    expect(['transform', 'translate', 'opacity']).toEqual(expect.arrayContaining(moves(name)))
  }
  // Two on one property of one dot, and the browser draws neither by itself.
  for (const beat of ['workSide', 'workMiddle']) {
    expect(new Set(moves(beat))).toEqual(new Set(['transform']))
  }
  for (const once of ['workIn', 'workOut']) {
    expect(moves(once)).toEqual(['translate'])
  }
})
it('a part of the chat has the same edges in and out of sight', () => {
  const chat = readFileSync(new URL('./surface.css', import.meta.url), 'utf8')
  expect(chat).toMatch(/\.messages \.part \{[^}]*contain: content;/)
})

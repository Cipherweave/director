// Which item the words of an agent or the person mean.
import { todo } from './item-state'
import type { Board } from './shared'

const CLI = 'director orchestration checklist'
export const brief = (text: string, size: number) => {
  const line = text.replace(/["`$\\\s]+/g, ' ').trim()
  return line.length > size
    ? line.slice(0, line.lastIndexOf(' ', size) > 12 ? line.lastIndexOf(' ', size) : size)
    : line
}
const SHOWN = 8
export const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
/** The item these words mean. One clear best match, or a plain question with the choices. */
export function matching<T extends { text: string }>(items: T[], said: string, loose = true): T {
  const want = words(said)
  const list = items.map((item) => ({ item, text: words(item.text) }))
  for (const test of [
    (t: string) => t === want,
    (t: string) => t.startsWith(want) || want.startsWith(t),
    (t: string) => t.includes(want) || want.includes(t)
  ]) {
    const hit = list.filter((x) => x.text && want && test(x.text))
    if (hit.length === 1) {
      return hit[0].item
    }
  }
  const parts = [...new Set(want.split(' ').filter((w) => w.length > 2))]
  const score = (t: string) => {
    const have = new Set(t.split(' '))
    return parts.filter((w) => have.has(w)).length / Math.max(1, parts.length)
  }
  const ranked = list
    .map((x) => ({ ...x, score: score(x.text) }))
    .toSorted((a, b) => b.score - a.score)
  if (loose && ranked[0]?.score >= 0.5 && ranked[0].score > (ranked[1]?.score ?? 0)) {
    return ranked[0].item
  }
  const choices = items.slice(0, SHOWN).map((c) => `"${brief(c.text, 60)}"`)
  throw new Error(
    choices.length
      ? `No single item matches "${brief(said, 60)}". Open items: ${choices.join(', ')}.`
      : `No open item matches. Add it: ${CLI} --add "${brief(said, 60)}" --set doing.`
  )
}

/** The item these words mean, looked for in the own sections first (the Director may mean any). */
export function meant(reach: Board['areas'][], said: string) {
  const all = reach.map((areas) => areas.flatMap((a) => a.checks).filter((c) => !todo(c)))
  // Items still to do first: an older finished one with the same words is not meant.
  const look = (loose: boolean) =>
    all.map((list) => {
      const left = list.filter((c) => c.state !== 'done')
      return () => matching(left, said, loose)
    })
  const before = () => {
    const item = all.at(-1)!.findLast((c) => c.state === 'done' && words(c.text) === words(said))
    if (!item) {
      throw new Error('Not finished before.')
    }
    return item
  }
  let problem: unknown
  for (const find of [...look(false), before, ...look(true)]) {
    try {
      return find()
    } catch (err) {
      problem = err
    }
  }
  throw problem
}

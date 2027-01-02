import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { TAKES, knownOptions } from './commands'

// Found on 2 January 2027 before a release: the list refused --files and --reads at a start and --reason at a
// stop, which our own instructions name. No helper could have been started by them.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const COMMAND = /\b(?:manager|worker|agent)-[a-z]+\b/

/** Every option written after a command about an agent, up to the next command or the end of the sentence. */
function written(text: string) {
  const found: [string, string][] = []
  for (const line of text.split('\n')) {
    const starts = [...line.matchAll(new RegExp(COMMAND, 'g'))]
    starts.forEach((start, i) => {
      const rest = line.slice(start.index + start[0].length, starts[i + 1]?.index)
      for (const option of rest.split(/[.;:](?:\s|$)/)[0].matchAll(/--[a-z][a-z-]*/g)) {
        // --json is for every command and never reaches the list.
        if (option[0] !== '--json') {
          found.push([start[0], option[0]])
        }
      }
    })
  }
  return found
}
const verb = (op: string) => op.replace(/^\w+-/, '')

it.each(['./commands.ts', '../shared/agent-map/roles.ts'])(
  'takes every option that %s tells an agent to write',
  (path) => {
    const all = written(read(path)).filter(([op]) => verb(op) in TAKES)
    expect(all.length).toBeGreaterThan(5)
    for (const [op, option] of all) {
      expect(() => knownOptions(op, [option]), `${op} ${option}`).not.toThrow()
    }
  }
)
it('finds the options that were refused', () => {
  const all = [...written(read('./commands.ts')), ...written(read('../shared/agent-map/roles.ts'))]
  for (const pair of ['worker-start --files', 'worker-start --reads', 'worker-stop --reason']) {
    expect(all.map((x) => x.join(' '))).toContain(pair)
  }
})
it('takes every option the code of these commands reads, and all commands are in the list', () => {
  const reads = (path: string) =>
    [...read(path).matchAll(/\barg(?:\.all|\.given)?\(\s*'([a-z-]+)'/g)].map((x) => x[1])
  for (const name of [...reads('./workers.ts'), ...reads('./model-choices.ts')]) {
    expect(TAKES.start, name).toContain(name)
  }
  const controls = Object.entries(TAKES).flatMap(([op, names]) => (op === 'start' ? [] : names))
  for (const name of reads('./control.ts')) {
    expect(controls, name).toContain(name)
  }
  const verbs = /const verbs = \[([^\]]+)\]/.exec(read('./control.ts'))![1]
  expect([...verbs.matchAll(/'(\w+)'/g)].map((x) => x[1]).toSorted()).toEqual(
    Object.keys(TAKES)
      .filter((x) => x !== 'start')
      .toSorted()
  )
})
it('still refuses what does not exist', () => {
  expect(() => knownOptions('worker-start', ['--efort'])).toThrow('does not know --efort')
  expect(() => knownOptions('worker-stop', ['--effort'])).toThrow('does not know --effort')
})

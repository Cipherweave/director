import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as nodeFs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, changes, copyOf, type Step } from './state-changes'
import { journal } from './state-journal'
import { savedState, stateSaver } from './state-saver'

const disk = vi.hoisted(() => ({
  full: 0,
  hold: undefined as (() => Promise<void>) | undefined,
  before: undefined as (() => void) | undefined,
  /** The code this step fails with. 'renamed' fails although the file took its place. */
  fail: undefined as ((what: 'add' | 'write' | 'rename' | 'renamed' | 'rm') => string) | undefined
}))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof nodeFs>()
  const step = async () => {
    disk.before?.()
    await disk.hold?.()
  }
  const fail = (what: Parameters<NonNullable<typeof disk.fail>>[0], code = disk.fail?.(what)) => {
    if (code) {
      throw Object.assign(new Error(`${code}: ${what}`), { code })
    }
  }
  return {
    ...real,
    rename: async (from: string, to: string) => {
      await step()
      fail('rename')
      await real.rename(from, to)
      fail('renamed')
    },
    rm: async (path: string, options: object) => (fail('rm'), real.rm(path, options)),
    writeFile: async (path: string, data: AsyncIterable<Buffer>, options: object) => {
      async function* watched() {
        for await (const piece of data) {
          // Decided once: a test that ends its trouble meanwhile must not get half a piece and then all.
          const code = disk.fail?.('write')
          if (code) {
            yield piece.subarray(0, piece.length / 2)
            fail('write', code)
          }
          yield piece
          await step()
        }
      }
      return real.writeFile(path, typeof data === 'string' ? data : watched(), options)
    },
    open: async (...args: Parameters<typeof real.open>) => {
      await step()
      fail('add')
      const file = await real.open(...args)
      const write = file.write.bind(file) as (...a: unknown[]) => Promise<{ bytesWritten: number }>
      file.write = (async (data: Buffer, from: number, length: number, at: number) => {
        await step()
        if (disk.full > 0) {
          disk.full--
          await write(data, from, Math.floor(length / 2), at)
          throw Object.assign(new Error('ENOSPC: write'), { code: 'ENOSPC' })
        }
        return write(data, from, length, at)
      }) as unknown as typeof file.write
      return file
    }
  }
})

const dirs: string[] = []
function place(name = 'director.json') {
  const dir = mkdtempSync(join(tmpdir(), 'journal-'))
  dirs.push(dir)
  return join(dir, name)
}
afterEach(() => {
  Object.assign(disk, { full: 0, hold: undefined, before: undefined, fail: undefined })
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
const json = (v: unknown) => JSON.parse(JSON.stringify(v))
type Node = Record<string, unknown> & { messages: { text: string }[]; eventIds: string[] }
const made = (count = 20) => ({
  folder: '/work/demo',
  board: {
    run: 'r',
    areas: [],
    nodes: Array.from({ length: count }, (_, i): Node => ({
      id: `n${i}`,
      worked: 0,
      messages: [{ text: `Hello ${i}` }],
      eventIds: ['a', 'b', 'c']
    }))
  }
})
const small = (path: string) => `${path}.changes`

describe('the steps from one state to the next', () => {
  it('make exactly the new state, whatever changed', () => {
    let seed = 7
    const dice = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const value = (): unknown =>
      [1, Number.NaN, null, undefined, true, 'ä"\n\ud800', [], {}, [1, undefined], { a: { b: 2 } }][
        dice(10)
      ]
    const state = made() as Record<string, unknown> & ReturnType<typeof made>
    const kept = copyOf(state) as Record<string, unknown>
    const replayed = json(state)
    for (let round = 0; round < 1500; round++) {
      for (let i = dice(4); i >= 0; i--) {
        const { nodes } = state.board
        const n = nodes[dice(nodes.length)]
        const list = [n.messages, n.eventIds, nodes][dice(3)] as unknown[]
        const entry = () =>
          list === n.eventIds
            ? `e${dice(9)}`
            : list === nodes
              ? { id: `n${dice(99)}`, messages: [{ text: 'x' }], eventIds: [] }
              : { text: `${dice(5)}`, at: value() }
        ;[
          () => (n[`k${dice(6)}`] = value()),
          () => delete n[`k${dice(6)}`],
          () => list.push(entry()),
          () => list.splice(dice(list.length + 1), dice(3), entry()),
          () => list.length > 1 && list.shift(),
          () => (n.eventIds = [...n.eventIds.slice(-3), `e${dice(99)}`]),
          () => (state[`top${dice(3)}`] = value()),
          () => (n.messages = n.messages.map((m) => ({ ...m, text: `${m.text}.` })))
        ][dice(8)]()
      }
      const steps = changes(kept, state)
      apply(replayed, json(steps))
      expect(replayed).toEqual(json(state))
      expect(json(kept)).toEqual(json(state))
    }
  })
  it('hold only what is new of a long list, also one that is kept short', () => {
    const state = made(1)
    const [n] = state.board.nodes
    n.messages = Array.from({ length: 5000 }, (_, i) => ({ text: `Message ${i}` }))
    n.eventIds = Array.from({ length: 1000 }, (_, i) => `event-${i}`)
    const kept = copyOf(state) as Record<string, unknown>
    n.messages.push({ text: 'New' })
    n.eventIds = [...n.eventIds.slice(-999), 'event-new']
    const at = ['board', 'nodes', 0]
    expect(changes(kept, state)).toEqual([
      [[...at, 'messages'], 5000, 0, [{ text: 'New' }]],
      [[...at, 'eventIds'], 0, 1, []],
      [[...at, 'eventIds'], 999, 0, ['event-new']]
    ] satisfies Step[])
  })
  it('take a name that every object answers to for a name like any other', () => {
    const text = '{"toString":1,"constructor":{"a":1},"__proto__":{"b":[1]}}'
    const plain = '{"x":{}}'
    for (const [from, to] of [
      [plain, `{"x":${text}}`],
      [`{"x":${text}}`, plain],
      [`{"x":${text}}`, `{"x":${text.replace('[1]', '[1,2]')}}`]
    ]) {
      const kept = copyOf(JSON.parse(from)) as Record<string, unknown>
      const replayed = JSON.parse(from)
      expect(JSON.stringify(kept)).toBe(from)
      apply(replayed, json(changes(kept, JSON.parse(to))))
      expect([JSON.stringify(kept), JSON.stringify(replayed)]).toEqual([to, to])
    }
  })
})

describe('what goes to disk', () => {
  it('is the change alone, and the next start finds it', async () => {
    const path = place()
    const state = made(2000)
    const store = journal(path, () => state)
    await store.save()
    const whole = readFileSync(path, 'utf8')
    state.board.nodes[1500].messages.push({ text: 'Fix the menu' })
    await store.save()
    expect(readFileSync(path, 'utf8')).toBe(whole)
    expect(statSync(small(path)).size).toBeLessThan(200)
    expect(savedState(path)).toEqual(json(state))
  })
  it('goes on in a new small file after a whole save in between, and the end holds the newest', async () => {
    let seed = 3
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 60; round++) {
      const path = place()
      const state = made(20)
      const saver = stateSaver(
        journal(path, () => state),
        { wait: 0 }
      )
      disk.fail = () => (next(12) ? '' : ['ENOSPC', 'EPERM', 'EIO'][next(3)])
      const asked: Promise<void>[] = []
      for (let i = 0; i < 12; i++) {
        state.board.nodes[next(20)].line = `Step ${round}.${i}`
        if (next(3)) {
          asked.push(saver.saved())
        } else {
          asked.push(saver.flush().catch(() => {}))
        }
        await new Promise((r) => setTimeout(r, next(3)))
      }
      disk.fail = undefined
      await saver.close()
      expect(savedState(path)).toEqual(json(state))
      expect(existsSync(small(path))).toBe(false)
    }
  }, 60000)
  it('is nothing for a clock alone; it goes along, or after a minute', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state)
    await store.save()
    Object.assign(state.board.nodes[3], { worked: 5000, run: { memory: 7 } })
    await store.save()
    expect(existsSync(small(path))).toBe(false)
    state.board.nodes[4].line = 'Reading'
    await store.save()
    expect(savedState(path)).toEqual(json(state))
    const late = journal(place(), () => state, { clocks: 0 })
    await late.save()
    state.board.nodes[3].worked = 9000
    await late.save()
    expect(savedState(join(dirs[1], 'director.json'))).toEqual(json(state))
  })
  it('is whole again once the small file is big or old', async () => {
    for (const limit of [{ least: 300 }, { every: -1 }]) {
      const path = place()
      const state = made(1)
      const store = journal(path, () => state, limit)
      await store.save()
      for (let i = 0; i < 9; i++) {
        state.board.nodes[0].messages.push({ text: `Some more words, number ${i}` })
        await store.save()
        expect(savedState(path)).toEqual(json(state))
      }
      expect(readFileSync(path, 'utf8')).toContain('number 7')
    }
  })
  it('at a clean end is one whole store that an earlier version opens', async () => {
    const path = place()
    const state = made()
    const saver = stateSaver(
      journal(path, () => state),
      { wait: 5 }
    )
    await saver.saved()
    state.board.nodes[0].line = 'Last words'
    await saver.saved()
    expect(existsSync(small(path))).toBe(true)
    state.board.nodes[1].worked = 77
    await saver.close()
    expect(existsSync(small(path))).toBe(false)
    expect(readFileSync(path, 'utf8').trimEnd()).toBe(JSON.stringify(json(state)))
  })
})

describe('a crash', () => {
  it('at any byte of the last line loses that line alone', async () => {
    const path = place()
    const state = made(2)
    const store = journal(path, () => state)
    await store.save()
    state.board.nodes[0].line = 'Said to be saved'
    await store.save()
    const before = json(state)
    const { size } = statSync(small(path))
    state.board.nodes[0].line = 'Cut off ä'
    await store.save()
    const all = readFileSync(small(path))
    for (let cut = size; cut < all.length - 1; cut++) {
      writeFileSync(small(path), all.subarray(0, cut))
      expect(savedState(path)).toEqual(before)
    }
  })
  it('at any moment of a whole save finds everything that was said to be saved', async () => {
    const path = place()
    const state = made(3000)
    let told = -1
    let looked = 0
    const store = journal(path, () => state, { least: 400 })
    disk.before = () => {
      if (told < 0) {
        return
      }
      const copy = place()
      for (const end of ['', '.next', '.changes']) {
        if (existsSync(path + end)) {
          copyFileSync(path + end, copy + end)
        }
      }
      looked++
      expect(savedState(copy).count).toBeGreaterThanOrEqual(told)
      rmSync(dirs.pop()!, { recursive: true })
    }
    for (let i = 0; i < 24; i++) {
      Object.assign(state, { count: i })
      state.board.nodes[i].line = 'x'.repeat(60)
      await store.save()
      told = i
    }
    expect(looked).toBeGreaterThan(30)
  })
  it('and an earlier version in between: the small file is not put on its store', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state)
    await store.save()
    state.board.nodes[0].line = 'New'
    await store.save()
    const theirs = { ...made(3), folder: '/work/other' }
    writeFileSync(path, JSON.stringify(theirs))
    expect(savedState(path)).toEqual(theirs)
  })
  it('of the real program, 30 times: all that was said to be saved is there', async () => {
    const dir = resolve(place(), '..')
    const program = join(dir, 'program.cjs')
    await build({
      stdin: {
        resolveDir: import.meta.dirname,
        contents: `
          import { journal } from './state-journal'
          import { savedState, stateSaver } from './state-saver'
          const path = process.argv[2]
          const state = savedState(path)
          const saver = stateSaver(journal(path, () => state, { least: 1500 }), { wait: 5 })
          const go = async () => {
            for (;;) {
              const count = ++state.count
              state.board.nodes[count % state.board.nodes.length].messages.push({ text: 'Number ' + count })
              await saver.saved()
              process.stdout.write(count + '\\n')
            }
          }
          go()`
      },
      bundle: true,
      platform: 'node',
      outfile: program
    })
    const trial = async (i: number) => {
      const path = join(dir, `${i}.json`)
      writeFileSync(path, JSON.stringify({ ...made(4000), count: 0 }))
      for (let life = 0; life < 2; life++) {
        const child = spawn(process.execPath, [program, path])
        let said = ''
        child.stdout.on('data', (d) => (said += d))
        await vi.waitFor(() => expect(said).toContain('\n'), { timeout: 10000, interval: 2 })
        await new Promise((r) => setTimeout(r, (i * 37) % 211))
        child.kill('SIGKILL')
        await new Promise((r) => child.once('close', r))
        const found = savedState(path)
        const told = Number(said.trim().split('\n').at(-1))
        expect(found.count).toBeGreaterThanOrEqual(told)
        const words = found.board.nodes.flatMap((n: Node) => n.messages.map((m) => m.text))
        for (let c = 1; c <= found.count; c++) {
          expect(words).toContain(`Number ${c}`)
        }
      }
    }
    for (let i = 0; i < 15; i += 3) {
      await Promise.all([trial(i), trial(i + 1), trial(i + 2)])
    }
  }, 60000)
})

describe('a disk that is full or slow', () => {
  it('leaves nothing half in the small file once it goes on', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state)
    await store.save()
    state.board.nodes[0].line = 'One'
    await store.save()
    const before = json(state)
    state.board.nodes[0].line = 'Two, which does not fit on the disk at first'
    disk.full = 2
    disk.fail = (what) => (what === 'write' ? 'ENOSPC' : '')
    await expect(store.save()).rejects.toThrow('ENOSPC')
    expect(savedState(path)).toEqual(before)
    await expect(store.save()).rejects.toThrow('ENOSPC')
    state.board.nodes[1].line = 'Three'
    await store.save()
    expect(savedState(path)).toEqual(json(state))
  })
  it('answers saved() only when it is on disk, and never holds up the program', async () => {
    const path = place()
    const state = made(3000)
    const saver = stateSaver(
      journal(path, () => state),
      { wait: 1000, gap: 60000 }
    )
    await saver.saved()
    let entered!: () => void
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      entered = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    disk.hold = () => {
      entered()
      return released
    }
    state.board.nodes[0].line = 'Slow'
    const settled = vi.fn()
    const saving = saver.saved().then(settled)
    try {
      await waiting
      // Yield another turn while the disk is held.
      await new Promise<void>((done) => setImmediate(done))
      expect(settled).not.toHaveBeenCalled()
      expect(savedState(path)).not.toEqual(json(state))
    } finally {
      release()
      await saving
    }
    expect(savedState(path)).toEqual(json(state))
  })
})

describe('a save that fails', () => {
  const only = (...what: string[]) => {
    disk.fail = (at) => (what.includes(at) ? 'EPERM' : '')
  }
  const line = (state: ReturnType<typeof made>, text: string) => (state.board.nodes[0].line = text)

  it.each(['EPERM', 'EACCES', 'ENOSPC', 'EIO'])(
    'of the small file alone (%s): the next step is a whole one',
    async (code) => {
      const path = place()
      const state = made()
      const failed = vi.fn()
      const saver = stateSaver(
        journal(path, () => state),
        { wait: 5, failed }
      )
      await saver.saved()
      disk.fail = (at) => (at === 'add' ? code : '')
      line(state, 'Only a whole save can keep this')
      await saver.saved()
      expect(failed).not.toHaveBeenCalled()
      expect(savedState(path)).toEqual(json(state))
    }
  )
  it.each(['write', 'rename'])('of a store that is due (%s): small ones go on', async (what) => {
    const path = place()
    const state = made()
    const failed = vi.fn()
    const store = journal(path, () => state, { least: 1500, again: 0, failed })
    await store.save()
    const first = readFileSync(path, 'utf8')
    only(what)
    for (let i = 0; i < 40; i++) {
      line(state, `Number ${i} ${'x'.repeat(60)}`)
      await store.save()
      expect(savedState(path)).toEqual(json(state))
      // The copy that did not take its place would be taken for the newest by the next start.
      expect(existsSync(`${path}.next`)).toBe(false)
    }
    expect(failed).toHaveBeenCalled()
    expect(readFileSync(path, 'utf8')).toBe(first)
    disk.fail = undefined
    await new Promise((r) => setTimeout(r, 3))
    line(state, 'It works again')
    await store.save()
    expect(readFileSync(path, 'utf8')).toContain('It works again')
    expect(savedState(path)).toEqual(json(state))
  })
  it('of a store that is due is not tried again with every small one', async () => {
    const path = place()
    const state = made()
    const failed = vi.fn()
    const store = journal(path, () => state, { every: -1, failed })
    await store.save()
    only('rename')
    for (let i = 0; i < 5; i++) {
      line(state, `${i}`)
      await store.save()
    }
    expect(failed).toHaveBeenCalledTimes(1)
  })
  it('after the store took its place: nothing is added to the file of the one before', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state, { least: 100, again: 0 })
    await store.save()
    only('renamed')
    line(state, 'x'.repeat(5000))
    await store.save()
    disk.fail = undefined
    line(state, 'The next')
    await store.save()
    expect(savedState(path)).toEqual(json(state))
  })
  it('and leaves a copy that cannot go: nothing is added that this copy would hide', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state, { least: 100, again: 0 })
    await store.save()
    only('rename', 'rm')
    line(state, 'x'.repeat(5000))
    await store.save()
    line(state, 'The next')
    for (let i = 0; i < 9; i++) {
      await store.save().catch(() => undefined)
    }
    expect(savedState(path)).toEqual(json(state))
    disk.fail = undefined
    line(state, 'The last')
    await store.save()
    expect(savedState(path)).toEqual(json(state))
  })
  it('at the end: the last words are in the small file, whatever becomes of the store', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state)
    await store.save()
    line(state, 'Last words')
    disk.fail = (what) => (what === 'write' ? 'ENOSPC' : '')
    await expect(store.end(store.now())).rejects.toThrow('ENOSPC')
    expect(savedState(path)).toEqual(json(state))
  })
})

describe('an end that Windows cuts off', () => {
  it('at any moment has everything once the first small write is through', async () => {
    const path = place()
    const state = made(3000)
    const store = journal(path, () => state)
    await store.save()
    state.board.nodes[7].line = 'Last words'
    const looks: boolean[] = []
    disk.before = () => {
      const copy = place()
      for (const end of ['', '.next', '.changes']) {
        if (existsSync(path + end)) {
          copyFileSync(path + end, copy + end)
        }
      }
      looks.push(savedState(copy).board.nodes[7].line === 'Last words')
      rmSync(dirs.pop()!, { recursive: true })
    }
    await store.end(store.now())
    // Before the small file is opened, and before its one write; from then on nothing is missing.
    expect(looks.slice(0, 2)).toEqual([false, false])
    expect(looks.length).toBeGreaterThan(3)
    expect(looks.slice(2).every(Boolean)).toBe(true)
  })
  it('is one whole save, however often it is asked for', async () => {
    const path = place()
    const state = made()
    let ends = 0
    const store = journal(path, () => state)
    const saver = stateSaver({ ...store, end: (last) => (ends++, store.end(last)) }, { wait: 5 })
    await saver.saved()
    await Promise.all([saver.close(), saver.close()])
    expect(ends).toBe(1)
  })
})

describe('an old small file', () => {
  it('brings no undone change back, also when the store is the same as an earlier one', async () => {
    const path = place()
    const state = made()
    const store = journal(path, () => state)
    await store.save()
    state.board.nodes[0].line = 'Taken back'
    await store.save()
    delete state.board.nodes[0].line
    disk.fail = (what) => (what === 'rm' ? 'EPERM' : '')
    await store.end(store.now())
    expect(existsSync(small(path))).toBe(true)
    expect(savedState(path)).toEqual(json(state))
    // As the install scripts read it: the first line is the sha256 of the very bytes of the store.
    state.board.nodes[0].line = 'New'
    await store.save()
    const mark = createHash('sha256').update(readFileSync(path)).digest('hex')
    expect(readFileSync(small(path), 'utf8').split('\n')[0]).toBe(mark)
  })
})

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a held small file',
  () => {
    async function held() {
      const path = place()
      const state = made()
      const store = journal(path, () => state)
      await store.save()
      state.board.nodes[0].line = 'In the small file alone'
      await store.save()
      chmodSync(small(path), 0)
      return { path, state }
    }
    it('is waited for at the start', async () => {
      const { path, state } = await held()
      spawn('sh', ['-c', 'sleep 0.4; chmod 600 "$0"', small(path)])
      expect(savedState(path)).toEqual(json(state))
    })
    it('that stays held is said, never left out', async () => {
      const { path } = await held()
      expect(() => savedState(path)).toThrow('EACCES')
    })
  }
)

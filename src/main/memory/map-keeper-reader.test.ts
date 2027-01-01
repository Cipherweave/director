import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import sample from '../../../config/agent-map/host/keeper/testdata/tell.json'
import { keeperReader, readKeeperList } from './keeper-reader'

it('reads the shared format, skips broken rows and drops unknown fields', () => {
  expect(readKeeperList(JSON.stringify(sample.list))).toEqual(sample.list)
  const { rows, ...list } = sample.list
  expect(
    readKeeperList(
      JSON.stringify({
        ...list,
        extra: true,
        rows: [null, { ...rows[0], extra: true }, { ...rows[1], since: 'bad' }]
      })
    )
  ).toEqual({ ...list, rows: [rows[0]] })
  expect(readKeeperList('{"rows":[]}')).toBeUndefined()
})

it.each(['wrong', 'partial', 'dies', 'flood', 'silent'])(
  'drops the last list when the program is %s',
  async (fault) => {
    const next = {
      wrong: "console.log('wrong')",
      partial: "process.stdout.write('{')",
      dies: 'process.exit(0)',
      flood: "console.log('x'.repeat(4 * 1024 * 1024 + 1))",
      silent: ''
    }[fault]
    const reader = keeperReader(() =>
      spawn(
        process.execPath,
        [
          '-e',
          `
    console.log(${JSON.stringify(JSON.stringify(sample.list))})
    setTimeout(() => { ${next} }, 500)
    setInterval(() => {}, 1000)
  `
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      )
    )
    try {
      reader.start()
      await vi.waitFor(() => expect(reader.list()).toEqual(sample.list))
      await vi.waitFor(() => expect(reader.list()).toBeUndefined(), { timeout: 6000 })
    } finally {
      reader.stop()
    }
  },
  8000
)

it('keeps the last whole list while the next one is still arriving', () => {
  const stdout = new EventEmitter()
  const child = Object.assign(new EventEmitter(), { stdout, kill: () => true })
  const reader = keeperReader(() => child as never)
  const line = Buffer.from(JSON.stringify(sample.list) + '\n')
  reader.start()
  stdout.emit('data', line)
  stdout.emit('data', line.subarray(0, 9))
  expect(reader.list()).toEqual(sample.list)
  stdout.emit('data', line.subarray(9))
  expect(reader.list()).toEqual(sample.list)
  reader.stop()
  expect(reader.list()).toBeUndefined()
})

it('retries a missing executable with spaced attempts, and stops retrying at shutdown', async () => {
  vi.useFakeTimers()
  const open = vi.fn(() => {
    throw new Error('not installed')
  })
  const reader = keeperReader(open)
  try {
    reader.start()
    reader.start()
    expect(open).toHaveBeenCalledTimes(1)
    for (const [i, delay] of [1000, 2000, 5000, 15000, 30000, 30000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(open).toHaveBeenCalledTimes(i + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(open).toHaveBeenCalledTimes(i + 2)
    }
    reader.stop()
    await vi.advanceTimersByTimeAsync(60000)
    expect(open).toHaveBeenCalledTimes(7)
  } finally {
    reader.stop()
    vi.useRealTimers()
  }
})

it('reads split bytes, including a split UTF-8 name, and stops the child at shutdown', async () => {
  const list = structuredClone(sample.list)
  list.rows[0].name = 'Café'
  const line = JSON.stringify(list) + '\n'
  const index = Buffer.byteLength(line.slice(0, line.indexOf('é'))) + 1
  const child = spawn(
    process.execPath,
    [
      '-e',
      `
    const line = Buffer.from(${JSON.stringify(line)})
    process.stdout.write(line.subarray(0, ${index}))
    setTimeout(() => process.stdout.write(line.subarray(${index})), 100)
    setInterval(() => {}, 1000)
  `
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )
  const ended = new Promise((done) => child.once('close', done))
  const reader = keeperReader(() => child)
  try {
    reader.start()
    await vi.waitFor(() => expect(reader.list()).toEqual(list))
  } finally {
    reader.stop()
  }
  await ended
  expect(reader.list()).toBeUndefined()
})

it('recovers after the executable is missing', async () => {
  let attempts = 0
  const reader = keeperReader(() => {
    if (++attempts === 1) {
      return spawn(process.execPath + '/missing', [], { stdio: ['ignore', 'pipe', 'ignore'] })
    }
    return spawn(
      process.execPath,
      [
        '-e',
        `
      console.log(${JSON.stringify(JSON.stringify(sample.list))})
      setInterval(() => {}, 1000)
    `
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
  })
  try {
    reader.start()
    expect(reader.list()).toBeUndefined()
    await vi.waitFor(() => expect(reader.list()).toEqual(sample.list), { timeout: 4000 })
    expect(attempts).toBe(2)
  } finally {
    reader.stop()
  }
})

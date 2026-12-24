import { appendFile, mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export const heldFile = (error: unknown) =>
  ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '')
export const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function retryFile<T>(work: () => Promise<T>) {
  for (let misses = 0; ; misses++) {
    try {
      return await work()
    } catch (error) {
      if (!heldFile(error)) {
        throw error
      }
      await later(Math.min(100 * 2 ** Math.min(misses, 8), 30000))
    }
  }
}
type Job = {
  run: () => Promise<void>
  latest: boolean
  promise: Promise<void>
  done: () => void
  fail: (error: unknown) => void
}
const queues = new Map<string, Job[]>()

/** One owner per file; only pending snapshots can be replaced, never ordered operations. */
export function fileWork(path: string, run: () => Promise<void>, latest = false) {
  const queue = queues.get(path)
  const tail = queue?.at(-1)
  if (latest && tail?.latest && queue!.length > 1) {
    tail.run = run
    return tail.promise
  }
  let done!: () => void, fail!: (error: unknown) => void
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve
    fail = reject
  })
  const job = { run, latest, promise, done, fail }
  if (queue) {
    queue.push(job)
  } else {
    queues.set(path, [job])
    void drain(path)
  }
  return promise
}
async function drain(path: string) {
  const queue = queues.get(path)!
  while (queue.length) {
    const job = queue[0]
    try {
      await retryFile(() => job.run())
      job.done()
    } catch (error) {
      job.fail(error)
    }
    queue.shift()
  }
  queues.delete(path)
}
export async function replaceFile(
  path: string,
  text: string | AsyncIterable<Buffer>,
  flush = false
) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(`${path}.next`, text, { mode: 0o600, flush })
  await rename(`${path}.next`, path)
}
const written = new Map<string, { text: string; size: number; mtimeMs: number }>()
/** Same text as the file we wrote last: nothing is written (every new file is scanned by antivirus). */
export const writeLatest = (path: string, text: string, flush = false) =>
  fileWork(
    path,
    async () => {
      const known = written.get(path)
      if (known?.text === text) {
        const s = await stat(path).catch(() => undefined)
        if (s && s.size === known.size && s.mtimeMs === known.mtimeMs) {
          return
        }
      }
      await replaceFile(path, text, flush)
      const s = await stat(path).catch(() => undefined)
      if (s) {
        written.delete(path)
        written.set(path, { text, size: s.size, mtimeMs: s.mtimeMs })
        if (written.size > 64) {
          written.delete(written.keys().next().value!)
        }
      }
    },
    true
  )

/** Rotation and appending share the same queue, including audit messages. */
export const appendLine = (path: string, line: string, limit = 2 * 1024 * 1024) =>
  fileWork(path, async () => {
    const size = await stat(path).then(
      (s) => s.size,
      (e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') {
          throw e
        }
        return 0
      }
    )
    if (size > limit) {
      await rename(path, `${path}.old`)
    }
    await appendFile(path, line, { mode: 0o600 })
  })

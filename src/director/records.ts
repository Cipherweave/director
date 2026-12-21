// Walks a program's transcript line by line, backwards or forwards, a piece at a time.
import type { FileHandle } from 'node:fs/promises'

const MOST = 16 * 1024 * 1024
const PIECE = 128 * 1024
/** One line and where it begins. Return true to stop after it. */
type Take = (line: string, start: number) => boolean | void

async function piece(handle: FileHandle, chunk: Buffer, size: number, from: number) {
  const { bytesRead } = await handle.read(chunk, 0, size, from)
  if (bytesRead !== size) {
    throw new Error('Conversation history changed.')
  }
}

/** Newest first from `offset`; gives the place to go on from, 0 at the beginning of the file. */
export async function backwards(handle: FileHandle, offset: number, take: Take) {
  const chunk = Buffer.alloc(PIECE)
  let parts: Buffer[] = []
  let length = 0
  while (offset > 0) {
    const size = Math.min(offset, chunk.length)
    offset -= size
    await piece(handle, chunk, size, offset)
    let end = size
    while (end > 0) {
      const start = chunk.lastIndexOf(10, end - 1) + 1
      length += end - start
      if (length <= MOST) {
        parts.push(Buffer.from(chunk.subarray(start, end)))
      }
      if (start || offset === 0) {
        const stop =
          length > 0 &&
          length <= MOST &&
          take(Buffer.concat(parts.toReversed()).toString(), offset + start)
        parts = []
        length = 0
        if (stop) {
          return offset + start
        }
      }
      end = start - 1
    }
  }
  return 0
}

const whole = (line: string) => {
  try {
    return !!JSON.parse(line)
  } catch {
    return false
  }
}

/** Oldest first from `offset` to `size`; a line still being written is left for the next time. */
export async function forwards(handle: FileHandle, offset: number, size: number, take: Take) {
  const chunk = Buffer.alloc(PIECE)
  let parts: Buffer[] = []
  let length = 0
  let begin = offset
  while (offset < size) {
    const count = Math.min(size - offset, chunk.length)
    await piece(handle, chunk, count, offset)
    let start = 0
    while (start < count) {
      const found = chunk.subarray(0, count).indexOf(10, start)
      const end = found === -1 ? count : found
      length += end - start
      if (length <= MOST) {
        parts.push(Buffer.from(chunk.subarray(start, end)))
      }
      if (found === -1) {
        break
      }
      const stop = length > 0 && length <= MOST && take(Buffer.concat(parts).toString(), begin)
      parts = []
      length = 0
      start = found + 1
      begin = offset + start
      if (stop) {
        return begin
      }
    }
    offset += count
  }
  const rest = length <= MOST ? Buffer.concat(parts).toString() : ''
  if (rest && whole(rest)) {
    take(rest, begin)
    return size
  }
  return begin
}

/** Just after the last finished line before `size`. */
export async function lastEnd(handle: FileHandle, size: number) {
  const chunk = Buffer.alloc(PIECE)
  for (let from = size; from > 0;) {
    const count = Math.min(from, chunk.length)
    from -= count
    await piece(handle, chunk, count, from)
    const at = chunk.subarray(0, count).lastIndexOf(10)
    if (at !== -1) {
      return from + at + 1
    }
  }
  return 0
}

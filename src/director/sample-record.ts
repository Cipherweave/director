import { join } from 'node:path'
import { root } from './runtime'
import { writeLatest } from './file-writer'
import type { Sample } from './shared'

export function recordSample({ at, windows, wsl, memory, disk, gpu, cpu }: Sample) {
  return writeLatest(
    join(root, 'counters.json'),
    JSON.stringify({ at, windows, wsl, memory, disk, gpu, cpu })
  )
}

import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DISK_KEEP, type Usage } from '../shared/agent-map/resources'
import { hostPath } from './claims'
import { root } from './runtime'

export type Volume = Usage & { folder: string; block: number }

async function volume(folder: string): Promise<Volume | undefined> {
  let path = folder
  for (;;) {
    try {
      const { bavail, blocks, bsize } = await statfs(path)
      if (bsize > 0 && blocks > 0) {
        return { folder, block: bsize, free: bavail * bsize, total: blocks * bsize }
      }
      return
    } catch (e) {
      // The destination for the first copy may not exist yet.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || path === dirname(path)) {
        return
      }
      path = dirname(path)
    }
  }
}

export async function startDisk(project: string, read = volume) {
  const [data, work] = await Promise.all([read(root), read(hostPath(project))])
  return !data || (work && work.free < data.free) ? work : data
}

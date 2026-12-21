import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DISK_KEEP, type Usage } from '../shared/agent-map/resources'
import { hostPath } from './claims'
import { git, type Project } from './copies'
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

type Source = Extract<Project, { copies: true }>
const sizes = new Map<string, number>()

async function copyBytes(from: Source, block: number) {
  const key = `${from.head}/${block}`
  const saved = sizes.get(key)
  if (saved != null) {
    return saved
  }
  const listing = await git(from.top, 'ls-tree', '-rlzt', '--full-tree', from.head)
  if (listing.code !== 0) {
    return
  }
  let bytes = block
  for (const row of listing.out.split('\0')) {
    if (!row) {
      continue
    }
    const size = /^\d+ (?:blob|tree|commit) [0-9a-f]+ +(-|\d+)\t/.exec(row)?.[1]
    if (!size) {
      return
    }
    bytes += size === '-' ? block : Math.ceil(Number(size) / block) * block
  }
  if (sizes.size >= 100) {
    sizes.delete(sizes.keys().next().value!)
  }
  sizes.set(key, bytes)
  return bytes
}

let reserved = 0

// A second tab can request a worktree while the first checkout is still writing.
export async function reserveCopy(from: Source, folder: string, read = volume) {
  const disk = await read(folder)
  const bytes = disk && (await copyBytes(from, disk.block))
  if (!disk || bytes == null) {
    return { why: `Could not check disk space for a copy in ${folder}.` }
  }
  if (disk.free - reserved - bytes < DISK_KEEP) {
    return { why: `Not enough disk space in ${folder}. A project copy must leave 5 GB free.` }
  }
  reserved += bytes
  return {
    release: () => {
      reserved -= bytes
    }
  }
}

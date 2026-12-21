import { open } from 'node:fs/promises'
import { forwards } from './records'
import { transcriptPath, type Hook } from './program-events'
import type { Chat } from './shared'

// The transcript cursor belongs to this one session and advances only past complete records.
export async function countCompactions(node: Chat, folder: string, f: Hook) {
  const path = await transcriptPath(node, folder, f)
  if (!path) {
    return
  }
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const prior = node.health?.cursor
    const same = prior?.session === f.session_id && prior.bytes <= size
    const from = same ? prior.bytes : 0
    if (size === from) {
      return
    }
    let count = same ? (node.health?.compactions ?? 0) : 0
    const bytes = await forwards(file, from, size, (line) => {
      let row
      try {
        row = JSON.parse(line)
      } catch {
        return
      }
      if (
        !row ||
        row.isSidechain ||
        row.isMeta ||
        (row.sessionId && row.sessionId !== f.session_id)
      ) {
        return
      }
      if (
        node.agent === 'claude'
          ? row.type === 'system' && row.subtype === 'compact_boundary'
          : row.type === 'event_msg' && row.payload?.type === 'context_compacted'
      ) {
        count++
      }
    })
    if (node.transcript?.session === f.session_id) {
      node.health = {
        ...node.health,
        cursor: { session: f.session_id, bytes },
        compactions: count || undefined
      }
    }
  } finally {
    await file.close()
  }
}

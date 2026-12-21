import { open } from 'node:fs/promises'
import { transcriptPath, type Hook } from './program-events'
import { childFile, claudeTask } from './sub-transcript'
import { forwards } from './records'
import type { Chat } from './shared'

// Codex records the task path and parent in the child's header even without a spawn tool hook.
export async function subIdentity(node: Chat, folder: string, f: Hook) {
  const codex = node.agent === 'codex'
  if (!f.agent_id || (codex && !/^[a-f0-9-]{36}$/i.test(f.agent_id))) {
    return
  }
  const child = { ...node, observed: f.agent_id, start: Date.now() }
  const direct = codex && (await transcriptPath(node, folder, { ...f, session_id: f.agent_id }))
  const path = direct || (await childFile(child, folder))
  if (!path) {
    return
  }
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) {
      return
    }
    if (!codex) {
      const task = await claudeTask(handle, stat.size, child)
      return task ? { task, parent: '' } : undefined
    }
    let identity: { task: string; parent: string } | undefined
    await forwards(handle, 0, Math.min(stat.size, 512 * 1024), (line) => {
      const { type, payload } = JSON.parse(line)
      if (type === 'session_meta' && payload?.id === f.agent_id) {
        const spawn = payload.source?.subagent?.thread_spawn
        const path = spawn?.agent_path ?? payload.agent_path
        const task = typeof path === 'string' ? path.split('/').at(-1) : ''
        identity = {
          task: task || '',
          parent: typeof spawn?.parent_thread_id === 'string' ? spawn.parent_thread_id : ''
        }
      }
      return true
    })
    return identity
  } finally {
    await handle.close()
  }
}

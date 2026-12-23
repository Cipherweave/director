import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { readApprovalsReviewer } from '../shared/agent-hook-listener/providers/codex/codex-subagent-reviewer'
import { TRANSCRIPT_LINE_MAX_BYTES } from '../shared/agent-hook-listener/providers/codex/codex-rollout-jsonl-format'
import { transcriptPath, type Hook } from './program-events'
import type { Chat } from './shared'
import type { Event, Frame } from './frame'

/** Who answers is passed only when the person chose it in Director; else Codex's own settings say. */
export const codexReviewArgs = (automatic?: boolean) =>
  automatic === undefined
    ? []
    : ['-c', `approvals_reviewer="${automatic ? 'auto_review' : 'user'}"`]

export const codexThreadPermissions = (automatic?: boolean) => ({
  ...(automatic === undefined ? {} : { approvalsReviewer: automatic ? 'auto_review' : 'user' }),
  approvalPolicy: 'on-request',
  sandbox: 'workspace-write'
})

async function turnReviewer(file: FileHandle, size: number, turn: string) {
  const block = Buffer.alloc(TRANSCRIPT_LINE_MAX_BYTES)
  let fragment: Buffer | undefined = Buffer.alloc(0)
  let complete = false
  for (let end = size; end > 0;) {
    const start = Math.max(0, end - block.length)
    const { bytesRead } = await file.read(block, 0, end - start, start)
    if (bytesRead !== end - start) {
      return
    }
    const bytes = block.subarray(0, bytesRead)
    let right = bytes.length
    while (right > 0) {
      const newline = bytes.lastIndexOf(10, right - 1)
      const piece = bytes.subarray(newline + 1, right)
      fragment =
        fragment && piece.length + fragment.length <= block.length
          ? Buffer.concat([piece, fragment])
          : undefined
      if ((newline !== -1 || start === 0) && complete && fragment?.includes('"turn_context"')) {
        const row = parseRecord(fragment)
        if (row?.type === 'turn_context' && row.payload?.turn_id === turn) {
          return readApprovalsReviewer([row])
        }
      }
      if (newline === -1) {
        break
      }
      complete = true
      fragment = Buffer.alloc(0)
      right = newline
    }
    end = start
  }
}

function parseRecord(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    return undefined
  }
}

export function codexReviews(node: Chat, folder: string) {
  return async (hook: Hook) => {
    const turn = hook.turn_id
    if (!turn || !hook.transcript_path) {
      return false
    }
    const path = await transcriptPath(node, folder, hook).catch(() => undefined)
    if (!path) {
      return false
    }
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        return stat.isFile() && (await turnReviewer(file, stat.size, turn)) === 'auto_review'
      } finally {
        await file.close()
      }
    } catch {
      return false
    }
  }
}

export function codexApproval(
  f: Frame,
  receive: (event: Event) => void,
  send: (value: unknown) => void
) {
  if (!f.method || f.id == null) {
    return
  }
  // These RPCs are addressed to Director; Codex's automatic reviewer owns its own requests.
  if (
    ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(f.method)
  ) {
    receive({
      question: JSON.stringify(f.params),
      answer: (ok) => send({ id: f.id, result: { decision: ok ? 'accept' : 'decline' } })
    })
  } else {
    send({ id: f.id, error: { code: -32601, message: 'Unsupported request' } })
  }
}

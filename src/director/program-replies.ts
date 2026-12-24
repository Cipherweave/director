import { open } from 'node:fs/promises'
import type { Chat } from './shared'
import { ofTurn, sideNote, transcriptPath, unseenWords, type Hook } from './program-events'

export type Piece = { text: string; beforeTool?: string }
type State = { matched: boolean }

/** The reply pieces in whole transcript rows: only this session's own turn, never a side conversation. */
export function pieces(rows: string[], state: State, session: string, submitted: string[]) {
  const found: Piece[] = []
  for (const line of rows) {
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if ((row.sessionId && row.sessionId !== session) || row.isSidechain || sideNote(row)) {
      continue
    }
    const content = row.message?.content
    if (row.type === 'user') {
      const said = Array.isArray(content)
        ? content
            .filter((p) => p?.type === 'text')
            .map((p) => p.text)
            .join('\n')
        : content
      if (typeof said === 'string' && said) {
        state.matched = ofTurn(row, said, submitted)
      }
    } else if (row.type === 'assistant' && state.matched && Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          found.push({ text: part.text })
        } else if (part?.type === 'tool_use' && typeof part.id === 'string') {
          for (let i = found.length - 1; i >= 0 && !found[i].beforeTool; i--) {
            found[i].beforeTool = part.id
          }
        }
      }
    } else if (row.type === 'event_msg') {
      const p = row.payload
      if (p?.type === 'user_message') {
        state.matched = submitted.includes(p.message)
      } else if (state.matched && p?.type === 'agent_message' && typeof p.message === 'string') {
        if (p.message.trim()) {
          found.push({ text: p.message })
        }
      }
    }
  }
  return found
}

/** At most this much new transcript is read at one tool signal; the rest waits for the next. */
const STEP = 4 * 1048576

/**
 * The agent's sentences between steps, read from its transcript at every tool signal of a turn,
 * each once and in order. What was shown here is left out of the reply at the end of the turn.
 */
export function replies(node: Chat, folder: string) {
  let turn: { prompts: string[]; from: number; state: State } | undefined
  let shown: string[] = []
  return {
    start(prompts: string[], session: string) {
      const cursor = node.transcriptCursor
      turn = prompts.length
        ? {
            prompts,
            from: cursor?.session === session ? cursor.bytes : 0,
            state: { matched: false }
          }
        : undefined
      shown = []
    },
    /** One more message came in while it works: rows after it belong to the turn too. */
    also(prompt: string) {
      turn?.prompts.push(prompt)
    },
    async read(f: Hook) {
      if (!turn) {
        return []
      }
      const path = await transcriptPath(node, folder, f)
      if (!path) {
        return []
      }
      const handle = await open(path, 'r')
      try {
        const { size } = await handle.stat()
        const length = Math.min(size - turn.from, STEP)
        if (length <= 0) {
          return []
        }
        const { buffer } = await handle.read(Buffer.alloc(length), 0, length, turn.from)
        // Only whole rows: a row still being written is read at the next signal.
        const end = buffer.lastIndexOf(10)
        if (end === -1) {
          return []
        }
        turn.from += end + 1
        const rows = buffer.subarray(0, end).toString('utf8').split('\n').filter(Boolean)
        const found = pieces(rows, turn.state, f.session_id, turn.prompts)
        shown.push(...found.map((p) => p.text))
        return found
      } finally {
        await handle.close()
      }
    },
    /** The reply read at the end of the turn, without what was already shown, and its last words. */
    rest(reply: Piece[] | undefined, f?: Hook): Piece[] {
      const last = f && unseenWords(f, reply)
      const left = [...shown]
      turn = undefined
      shown = []
      const fresh = (reply ?? []).filter((p) => {
        const i = left.indexOf(p.text)
        if (i !== -1) {
          left.splice(i, 1)
        }
        return i === -1
      })
      return last ? [...fresh, { text: last }] : fresh
    }
  }
}

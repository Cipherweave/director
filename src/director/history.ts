import { open } from 'node:fs/promises'
import { transcriptPath } from './program-events'
import { backwards } from './records'
import type { Chat, HistoryPage } from './shared'
import { writer } from './writer'

function historyMessage(line: string, session: string, name: string) {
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
    (row.sessionId && row.sessionId !== session) ||
    (row.type !== 'user' && row.type !== 'assistant')
  ) {
    return
  }
  const content = row.message?.content
  const text = Array.isArray(content)
    ? content
        .flatMap((p) => (p?.type === 'text' && typeof p.text === 'string' ? [p.text] : []))
        .join('\n')
    : content
  if (typeof text !== 'string' || !text.trim()) {
    return
  }
  const person = row.type === 'user'
  // What another agent or the program itself put in is not his.
  if (person && writer(row) === 'other') {
    return
  }
  return {
    from: person ? 'You' : name,
    ...(person && { typed: true }),
    text,
    at: Date.parse(row.timestamp) || undefined
  }
}

// Walk complete UTF-8 records backwards, keeping the live transcript cursor independent.
export async function historyPage(
  node: Chat,
  folder: string,
  before?: number
): Promise<HistoryPage> {
  const source = node.history
  if (!source || source.session !== node.conversation || node.agent !== 'claude') {
    throw new Error('Conversation history is unavailable.')
  }
  const path = await transcriptPath(node, folder, {
    session_id: source.session,
    transcript_path: source.path
  })
  const offset = before ?? source.end
  if (!path || !Number.isSafeInteger(offset) || offset < 0 || offset > source.end) {
    throw new Error('Invalid conversation history.')
  }
  const handle = await open(path, 'r')
  const messages: Chat['messages'] = []
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || offset > stat.size) {
      throw new Error('Conversation history changed.')
    }
    const left = await backwards(handle, offset, (line) => {
      const message = historyMessage(line, source.session, node.name)
      return !!message && messages.push(message) === 200
    })
    return { messages: messages.toReversed(), before: left }
  } finally {
    await handle.close()
  }
}

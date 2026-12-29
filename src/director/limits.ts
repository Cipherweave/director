import { launchProgram, stopProgram } from './runtime'
import { askProgram } from './ubuntu-calls'
import { patience } from './start-aside'
import { createInterface } from 'node:readline'
import { observe, setClaudeWindows } from './usage'
import { parseUsageText, signedOut } from './usage-text'
import type { Program, View } from './shared'
import type { provider } from './provider'

/** A busy computer needs up to a minute just to start the program. Nothing waits for it meanwhile. */
const PATIENCE = 120000

/** `claude -p "/usage"` answers from Claude itself: no prompt to wait for, no tokens, no saved session. */
export async function claudeUsage(folder: string) {
  const began = Date.now()
  const { stdout } = await askProgram(
    folder,
    'claude',
    [
      '-p',
      '/usage',
      '--output-format',
      'json',
      '--no-session-persistence',
      '--setting-sources=',
      '--strict-mcp-config'
    ],
    PATIENCE,
    'list',
    undefined,
    (out) => {
      try {
        return !!JSON.parse(out)
      } catch {
        return false
      }
    }
  )
  let text = stdout
  try {
    text = String(JSON.parse(stdout).result ?? stdout)
  } catch {
    /* Not JSON: read it as text. */
  }
  const rows = parseUsageText(text)
  if (!rows.length) {
    throw new Error(signedOut(text) ? 'Sign in to Claude to see your limits.' : '')
  }
  setClaudeWindows(rows, began)
  return true
}

function codexUsage(folder: string) {
  const child = launchProgram(folder, 'codex', ['app-server', '--listen', 'stdio://'], 'list')
  return new Promise<boolean>((resolve) => {
    let closed = false
    const enough = patience(child, PATIENCE, () => finish(false))
    function finish(ok: boolean) {
      if (closed) {
        return
      }
      closed = true
      enough()
      stopProgram(child)
      resolve(ok)
    }
    child.on('error', () => finish(false)).on('close', () => finish(false))
    child.stderr.resume()
    child.stdin.on('error', () => finish(false))
    const send = (data: object) => child.stdin.write(`${JSON.stringify(data)}\n`)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (closed) {
        return
      }
      try {
        const frame = JSON.parse(line)
        if (frame.method) {
          return
        }
        if (frame.error) {
          finish(false)
          return
        }
        if (frame.id === 1) {
          send({ method: 'initialized', params: {} })
          send({ id: 2, method: 'account/rateLimits/read' })
        } else if (frame.id === 2) {
          finish(!!frame.result && !!observe('codex', frame.result))
        }
      } catch {
        finish(false)
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'director', title: 'Director', version: '1.0.0' } }
    })
  })
}

export function quotaReader(view: View, clients: Map<string, ReturnType<typeof provider>>) {
  return async (agent: Program, trusted?: string) => {
    if (!view.available.includes(agent)) {
      throw new Error('Program unavailable.')
    }
    if (agent === 'claude') {
      const session = view.board.nodes.find(
        (n) => n.agent === 'claude' && (n.completedTurn || (n.conversation && clients.has(n.id)))
      )
      const folder = trusted || (session && (session.folder || view.folder))
      if (!folder) {
        throw new Error('Waiting for a Claude session.')
      }
      return claudeUsage(folder)
    }
    const chat = view.board.nodes.find((n) => n.agent === agent && clients.has(n.id) && !n.closing)
    return chat && !chat.interactive
      ? clients.get(chat.id)!.readLimits()
      : codexUsage(trusted || view.folder)
  }
}

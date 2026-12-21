import { launchProgram, stopProgram } from './runtime'
import { createInterface } from 'node:readline'
import { observe, setClaudeWindows } from './usage'
import { parseUsageText, signedOut } from './usage-text'
import type { Program, View } from './shared'
import type { provider } from './provider'

/** A busy computer needs up to a minute just to start the program. Nothing waits for it meanwhile. */
const PATIENCE = 120000

/** `claude -p "/usage"` answers from Claude itself: no prompt to wait for, no tokens, no saved session. */
export function claudeUsage(folder: string) {
  const child = launchProgram(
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
    'list'
  )
  const began = Date.now()
  return new Promise<boolean>((resolve, reject) => {
    let closed = false,
      out = ''
    const timeout = setTimeout(() => finish(), PATIENCE)
    function finish() {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timeout)
      stopProgram(child)
      let text = out
      try {
        text = String(JSON.parse(out).result ?? out)
      } catch {
        /* Not JSON: read it as text. */
      }
      const rows = parseUsageText(text)
      if (rows.length) {
        setClaudeWindows(rows, began)
        resolve(true)
      } else {
        reject(new Error(signedOut(text) ? 'Sign in to Claude to see your limits.' : ''))
      }
    }
    child.on('error', () => finish()).on('close', () => finish())
    child.stderr.resume()
    child.stdin.on('error', () => finish())
    child.stdin.end()
    child.stdout.on('data', (d) => {
      out += d
      if (out.length > 1 << 20) {
        finish()
        return
      }
      try {
        // The whole answer is there: its program may take long to close.
        JSON.parse(out)
      } catch {
        return
      }
      finish()
    })
  })
}

function codexUsage(folder: string) {
  const child = launchProgram(folder, 'codex', ['app-server', '--listen', 'stdio://'], 'list')
  return new Promise<boolean>((resolve) => {
    let closed = false
    const timeout = setTimeout(() => finish(false), PATIENCE)
    function finish(ok: boolean) {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timeout)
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

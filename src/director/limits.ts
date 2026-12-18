import { launchProgram, stopProgram } from './runtime'
import { createInterface } from 'node:readline'
import { observe, setClaudeWindows } from './usage'
import { dialog, idlePrompt, parseUsage, usageScreen } from './usage-screen'
import type { Program, View } from './shared'
import type { provider } from './provider'

const unknown = 'Open Claude once and return to its usual prompt.'
export function claudeUsage(folder: string) {
  const terminal = usageScreen()
  const child = launchProgram(folder, 'claude', [], 'pty')
  return new Promise<boolean>((resolve, reject) => {
    let sent = false,
      closed = false,
      revision = 0
    let settle: ReturnType<typeof setTimeout>
    let lastWindows = ''
    const timeout = setTimeout(
      () => finish(sent ? 'Open Claude once and check /usage.' : unknown),
      18000
    )
    function finish(error?: string) {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timeout)
      clearTimeout(settle)
      stopProgram(child)
      terminal.dispose()
      if (error) {
        reject(new Error(error))
      } else {
        resolve(true)
      }
    }
    child.on('error', () => finish(unknown)).on('close', () => finish(unknown))
    child.stderr.resume()
    child.stdin.on('error', () => finish(unknown))
    child.stdout.on('data', (data) => {
      if (closed) {
        return
      }
      if (!sent) {
        clearTimeout(settle)
      }
      const frame = ++revision
      terminal.feed(data, () => {
        if (closed || frame !== revision) {
          return
        }
        const screen = terminal.text()
        const warning = dialog(screen)
        if (warning && !sent) {
          finish(warning)
          return
        }
        if (!sent) {
          settle = setTimeout(() => {
            if (closed || frame !== revision) {
              return
            }
            if (!idlePrompt(terminal.text()) || child.stdout.readableLength) {
              finish(unknown)
              return
            }
            sent = true
            // Never queue a separate Enter that could land on a later dialog.
            child.stdin.write('/usage\r')
          }, 2000)
          return
        }
        const rows = parseUsage(screen)
        const signature = JSON.stringify(rows)
        if (signature === lastWindows) {
          return
        }
        lastWindows = signature
        clearTimeout(settle)
        if (rows.length) {
          settle = setTimeout(() => {
            if (closed) {
              return
            }
            setClaudeWindows(rows)
            finish()
          }, 1200)
        }
      })
    })
  })
}

function codexUsage(folder: string) {
  const child = launchProgram(folder, 'codex', ['app-server', '--listen', 'stdio://'], 'list')
  return new Promise<boolean>((resolve) => {
    let closed = false
    const timeout = setTimeout(() => finish(false), 12000)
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

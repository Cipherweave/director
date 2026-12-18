import { spawnProcess } from '@orca/process-host'
import { setClaudeWindows } from './usage'
import { dialog, idlePrompt, parseUsage, usageScreen } from './usage-screen'
import type { Program, View } from './shared'
import type { provider } from './provider'

const unknown =
  'Claude is not at its usual prompt. Open Claude in this folder and check /usage in the terminal.'
export function claudeUsage(folder: string) {
  const terminal = usageScreen()
  const child = spawnProcess({
    program: '/usr/bin/script',
    args: ['-qefc', 'stty rows 90 cols 150; exec "$ORCA_MAP_ROOT/programs/claude"', '/dev/null'],
    cwd: folder,
    env: { ...process.env, SHELL: '/bin/sh', TERM: 'xterm-256color' },
    stdio: 'pipe'
  })
  return new Promise<boolean>((resolve, reject) => {
    let sent = false,
      closed = false,
      revision = 0
    let settle: ReturnType<typeof setTimeout>
    let lastWindows = ''
    const timeout = setTimeout(
      () => finish(sent ? 'Claude did not return limits. Check /usage in your terminal.' : unknown),
      18000
    )
    function finish(error?: string) {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timeout)
      clearTimeout(settle)
      child.kill()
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

export function quotaReader(view: View, clients: Map<string, ReturnType<typeof provider>>) {
  const last = new Map<Program, number>()
  return async (agent: Program) => {
    if (!view.available.includes(agent)) {
      throw new Error('Program unavailable.')
    }
    if (Date.now() - (last.get(agent) ?? 0) < 300000) {
      throw new Error('Wait five minutes between limit checks.')
    }
    if (agent === 'claude') {
      if (!view.folder || !view.board.nodes.some((n) => n.agent === 'claude' && n.completedTurn)) {
        throw new Error('Let Claude finish its first reply in this folder before checking limits.')
      }
      last.set(agent, Date.now())
      return claudeUsage(view.folder)
    }
    const chat = view.board.nodes.find((n) => n.agent === agent && clients.has(n.id) && !n.closing)
    if (!chat) {
      throw new Error('Run an agent with this program first.')
    }
    last.set(agent, Date.now())
    return clients.get(chat.id)!.readLimits()
  }
}

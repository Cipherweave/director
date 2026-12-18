import { Terminal } from '@xterm/headless'
import { spawnProcess } from '@orca/process-host'
import { setClaudeWindows } from './usage'
import type { Program, View } from './shared'
import type { provider } from './provider'

export function parseUsage(screen: string) {
  const rows = screen
    .replace(/\s+/g, ' ')
    .split(/(?=current (?:session|week|month|day)|(?:5|five)[ -]hour limit|weekly limit)/i)
  const windows = []
  for (const row of rows) {
    const label = row.match(
      /^(current (?:week|session|month|day)|(?:5|five)[ -]hour limit|weekly limit)\s*(?:\(([^)]*)\))?/i
    )
    const pct = row.match(/(\d+(?:\.\d+)?)\s*%\s*(used|left|remaining)/i)
    if (!label || !pct || Number(pct[1]) > 100) {
      continue
    }
    const minutes = /week/i.test(label[1])
      ? 10080
      : /month/i.test(label[1])
        ? 43200
        : /day/i.test(label[1])
          ? 1440
          : /hour/i.test(label[1])
            ? 300
            : 0
    const name = minutes === 0 ? 'Session' : (label[2]?.replace(/^all models$/i, '') ?? '')
    const used = Number(pct[1])
    windows.push({
      name,
      usedPercent: pct[2].toLowerCase() === 'used' ? used : 100 - used,
      windowMinutes: minutes,
      resetsAt: null,
      resetDescription: null
    })
  }
  return windows
}
function claudeUsage(folder: string) {
  const terminal = new Terminal({ cols: 150, rows: 90, scrollback: 0, allowProposedApi: true })
  const child = spawnProcess({
    program: '/usr/bin/script',
    args: ['-qefc', 'stty rows 90 cols 150; exec "$ORCA_MAP_ROOT/programs/claude"', '/dev/null'],
    cwd: folder,
    env: { ...process.env, SHELL: '/bin/sh', TERM: 'xterm-256color' },
    stdio: 'pipe'
  })
  return new Promise<boolean>((resolve) => {
    let sent = false,
      closed = false
    let settle: ReturnType<typeof setTimeout>
    const timeout = setTimeout(() => finish(false), 18000)
    function finish(ok: boolean) {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timeout)
      clearTimeout(settle)
      child.kill()
      terminal.dispose()
      resolve(ok)
    }
    child.on('error', () => finish(false)).on('close', () => finish(false))
    child.stderr.resume()
    child.stdin.on('error', () => finish(false))
    child.stdout.on('data', (data) => {
      if (closed) {
        return
      }
      terminal.write(data, () => {
        if (closed) {
          return
        }
        const screen = Array.from({ length: 90 }, (_, i) =>
          terminal.buffer.active.getLine(i)?.translateToString(true)
        ).join('\n')
        if (!sent) {
          if (
            !/^\s*❯(?:\s+Try [^\n]*)?\s*$/m.test(screen) ||
            /trust this|trust the files|sign in|log in|confirm|bypass permissions/i.test(screen)
          ) {
            return
          }
          sent = true
          child.stdin.write('/usage')
          setTimeout(() => {
            if (!closed) {
              child.stdin.write('\r')
            }
          }, 220)
          return
        }
        const rows = parseUsage(screen)
        if (rows.length) {
          clearTimeout(settle)
          settle = setTimeout(() => {
            if (!closed) {
              setClaudeWindows(rows)
              finish(true)
            }
          }, 950)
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
    const chat = view.board.nodes.find((n) => n.agent === agent && clients.has(n.id) && !n.closing)
    if (!chat) {
      throw new Error('Run an agent with this program first.')
    }
    last.set(agent, Date.now())
    return agent === 'claude' ? claudeUsage(view.folder) : clients.get(chat.id)!.readLimits()
  }
}

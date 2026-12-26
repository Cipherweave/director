import { screenTail } from './screen-tail'
import { closeTerminal, openTerminal, toTerminal } from './terminal-feed'
import { shell, type BrowserWindow } from 'electron'
import {
  shellEnvironment,
  internalFolder,
  terminalHome,
  portable,
  cli,
  windows,
  mac
} from './runtime'
import { isAbsolute, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { spawnProcess } from '@director/process-host'
import type { Entry } from './workspace'
import type { Command } from './shared'

/** A tab's own shell, and whether it only runs an install or a sign in. */
export type TabShell = { shell?: ReturnType<typeof terminal>; setup?: boolean }

export function openTabShell(
  e: Entry,
  win: BrowserWindow,
  preview: () => void,
  setup?: { shell: string; line: string; done: () => void }
) {
  if (!e.view.terminal || e.shell || !e.view.folder) {
    return
  }
  e.shell = terminal(
    win,
    e.view.board.run,
    e.view.folder,
    setup?.shell ?? e.view.settings?.shell ?? 'Default',
    () => {
      e.shell = undefined
      preview()
      setup?.done()
    },
    setup?.line
  )
}

export function terminal(
  win: BrowserWindow,
  id: string,
  folder: string,
  choice: string,
  ended: () => void,
  line?: string
) {
  const child = openShell(folder, choice)
  let attached = false,
    closed = false
  const tail = screenTail()
  function write(text: string) {
    if (closed || win.isDestroyed()) {
      return
    }
    tail.feed(text)
    if (attached) {
      toTerminal(id, text)
    }
  }
  child.stdout.setEncoding('utf8').on('data', write)
  if (line) {
    // Typed once the shell shows its prompt, so the person reads what runs.
    child.stdout.once('data', () => child.stdin.write(`${JSON.stringify({ data: `${line}\r` })}\n`))
  }
  child.stderr.resume()
  function stop() {
    if (closed) {
      return
    }
    closed = true
    closeTerminal(id)
    child.stdin.end()
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill()
      }
    }, 3800)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
    ended()
  }
  child.on('error', stop).on('close', stop)
  child.stdin.on('error', stop)
  return {
    dialect:
      windows && !folder.startsWith('/')
        ? choice === 'PowerShell'
          ? ('powershell' as const)
          : ('cmd' as const)
        : ('posix' as const),
    stop,
    send(c: Command) {
      if (c.action === 'attach') {
        attached = true
        openTerminal(win, id, { text: tail.text })
        if (tail.text()) {
          toTerminal(id, tail.text())
        }
      } else if (c.action === 'input' && c.text) {
        child.stdin.write(`${JSON.stringify({ data: c.text })}\n`)
      } else if (
        c.action === 'size' &&
        c.x &&
        c.y &&
        [c.x, c.y].every((v) => Number.isInteger(v) && v > 0 && v <= 4096)
      ) {
        child.stdin.write(`${JSON.stringify({ cols: c.x, rows: c.y })}\n`)
      }
    }
  }
}
export function openLink(link: string) {
  const url = new URL(link)
  if (['https:', 'http:'].includes(url.protocol)) {
    return shell.openExternal(url.href)
  }
  throw new Error('Only web links can open here.')
}
export function openShell(folder: string, choice: string) {
  if (internalFolder(folder)) {
    throw new Error('Choose a project folder outside Director.')
  }
  const { base, path, bin, foreign, guest, ubuntu } = shellEnvironment()
  const env = process.env
  if (guest(folder)) {
    return spawnProcess({ ...ubuntu(folder, ['shell', 'shell', choice]), stdio: 'pipe' })
  }
  const clean: NodeJS.ProcessEnv = base
  for (const key of Object.keys(clean)) {
    if (/^DIRECTOR_/i.test(key)) {
      delete clean[key]
    }
  }
  clean.HOME = terminalHome
  clean.PATH = path
  clean.TERM = 'xterm-256color'
  clean.COLORTERM = 'truecolor'
  if (!portable) {
    for (const k of [
      'XDG_CONFIG_HOME',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
      'XDG_STATE_HOME',
      'TMPDIR',
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME'
    ]) {
      const saved = env[`DIRECTOR_MAP_TERMINAL_${k}`]
      if (saved && !foreign.test(saved)) {
        clean[k] = saved
      } else {
        delete clean[k]
      }
    }
  }
  const shell =
    windows && choice === 'PowerShell'
      ? join(env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
      : windows && choice === 'Command Prompt'
        ? join(env.SystemRoot!, 'System32/cmd.exe')
        : !windows && ['bash', 'sh', 'zsh'].includes(choice)
          ? `/bin/${choice}`
          : windows
            ? clean.ComSpec || clean.COMSPEC || join(env.SystemRoot!, 'System32/cmd.exe')
            : clean.SHELL || (mac ? '/bin/zsh' : '/bin/bash')
  if (!isAbsolute(shell) || foreign.test(realpathSync(shell))) {
    throw new Error('Check your default shell.')
  }
  return spawnProcess({
    program: portable ? cli : join(bin, 'shell-host'),
    // A Mac's own terminal opens login shells: the person's PATH is often set only there.
    args: ['--host', 'shell', shell, ...(mac ? ['-l'] : [])],
    cwd: folder,
    env: clean,
    stdio: 'pipe'
  })
}

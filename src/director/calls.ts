// The commands an agent ran, as its own tool hooks tell them. They give a background task its
// name (the sentence the agent wrote for it) and tell a task from the processes under it.
import { step } from './activity'
import type { Hook } from './program-events'

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const bare = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '')

export type Call = {
  id: string
  name: string
  command: string
  /** Asked to run in the background, or one that only ever does (Monitor). */
  background: boolean
  detaches: boolean
  pid?: number
}

/** A short plain name for a command nobody described. */
export function plainName(command: string) {
  const kinds: [RegExp, string][] = [
    [
      /\b(?:until|while)\b[\s\S]*\bsleep\b|\btail\s+(?:-\S+\s+)*-[fF]|\binotifywait\b|^\s*sleep\b/,
      'Waiting'
    ],
    [/\b(?:vitest|pytest|jest|mocha|playwright|tests?|check(?:s|er)?)\b/i, 'Tests'],
    [/\b(?:build|webpack|esbuild|rollup|makensis|package|compile|tsc|make)\b/i, 'Build'],
    [/\b(?:install|npm ci|apt(?:-get)?)\b/i, 'Install'],
    [/\b(?:curl|wget|rsync|scp|download)\b/i, 'Download'],
    [/\b(?:serve|server|http\.server|uvicorn|run dev|start)\b/i, 'Server']
  ]
  return kinds.find(([re]) => re.test(command))?.[1] ?? runs(command) ?? 'Background task'
}

const PREPARES =
  /^(?:cd|ls|cat|echo|printf|export|source|\.|set|unset|mkdir|rm|cp|mv|touch|chmod|head|tail|grep|sed|awk|cut|wc|sort|date|true|test|\[|pwd|which|kill|pkill|then|else|fi|do|done|wait)$/
const CARRIES =
  /^(?:setsid|nohup|env|exec|time|nice|ionice|stdbuf|sudo|bash|sh|zsh|node|bun|python[\d.]*|npx|pnpm|npm|yarn|run|if|then|do)$/
/** "Run seeds.sh": the script or program a command is there for, not what prepares it. */
function runs(command: string) {
  const parts = command
    .replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*?\n\1\b/g, '')
    .split(/&&|\|\||[;\n|]|(?<![>&\d])&(?![>&\d])/)
  const found = parts.flatMap((part) => {
    const w = part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
    let i = 0
    while (
      i < w.length &&
      (/^[({!]+$|^\w+=|^-/.test(w[i]) || CARRIES.test(w[i]) || /^(?:timeout|flock)$/.test(w[i]))
    ) {
      if (/^(?:timeout|flock)$/.test(w[i])) {
        // Past its own argument (the time or the lock file). With none left there is no program:
        // stepping back to the start here once looped forever and froze the whole app.
        const at = w.findIndex((x, n) => n > i && !x.startsWith('-'))
        i = at < 0 ? w.length : at + 1
      } else {
        i += 1
      }
    }
    const name = (w[i] ?? '')
      .replace(/^["'(]+|["')]+$/g, '')
      .split(/[\\/]/)
      .pop()!
    // A key or a number says nothing, and a key must never be shown.
    return /^[\w.-]{2,32}$/.test(name) && /[a-z]{2}/i.test(name) && !PREPARES.test(name)
      ? [{ name, kept: /\b(?:setsid|nohup)\b/.test(part) }]
      : []
  })
  const main = found.find((x) => x.kept) ?? found.at(-1)
  return main && `Run ${main.name}`
}

export function calls() {
  const list: Call[] = []
  return {
    note(f: Hook) {
      const command = str(f.tool_input?.command)
      if (f.hook_event_name !== 'PreToolUse' || !command || f.agent_id) {
        return
      }
      list.push({
        id: f.tool_use_id || `${list.length}-${Date.now()}`,
        name: step(str(f.tool_input?.description)) || plainName(command),
        command,
        background:
          f.tool_input?.run_in_background === true || /^monitor$/i.test(f.tool_name ?? ''),
        detaches: /(?:^|[^&>\d])&(?![&>\d])|\b(?:nohup|setsid|disown|systemd-run)\b/.test(command)
      })
      list.splice(0, Math.max(0, list.length - 200))
    },
    /** The call a shell of the program was started for. */
    shell(pid: number, cmd: string) {
      const bound = list.findLast((c) => c.pid === pid)
      if (bound) {
        return bound
      }
      const text = bare(cmd)
      // What the process list shows of a long command is only its beginning.
      const fits = (c: Call) => {
        const want = bare(c.command).slice(0, 80)
        return want.length > 1 && text.includes(want)
      }
      const found = list.findLast((c) => !c.pid && fits(c)) ?? list.findLast(fits)
      if (found) {
        found.pid = pid
      }
      return found
    },
    /** The call that left this process running after it: it names the same script or program. */
    detached(cmd: string) {
      // A tool shell's own line is a long wrapper: the command is what it evaluates.
      const asked = cmd.match(/\beval\s+'([^']*)/)?.[1] ?? cmd
      const parts = (asked.match(/[^\s"'=]+/g) ?? [])
        .filter((w) => !w.startsWith('-'))
        .map((w) => w.split('/').pop()!)
        .filter(
          (w) => w.length >= 4 && !/^(?:bash|node|python3?|flock|setsid|nohup|sleep)$/.test(w)
        )
      return list.findLast(
        (c) => (c.detaches || c.background) && parts.slice(0, 4).some((w) => c.command.includes(w))
      )
    }
  }
}

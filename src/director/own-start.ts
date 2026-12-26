// Started from a terminal window on Windows, the app hangs on that window: closing it ends the
// app at once, with every agent, and nothing is told to the app first. So it starts itself once
// more, free of the terminal, and the first one leaves.
import { hiddenLaunch } from './data-root'
import { spawn } from 'node:child_process'
import { isatty } from 'node:tty'

/** Electron takes the terminal of whoever started it, unless this is set. */
const FREE = 'ELECTRON_NO_ATTACH_CONSOLE'

type Start = {
  platform: string
  env: NodeJS.ProcessEnv
  args: string[]
  attached: () => boolean
}
const here = (): Start => ({
  platform: process.platform,
  env: process.env,
  args: process.argv.slice(1),
  attached: () => isatty(1) || isatty(2)
})

/** A debugger or an automatic check follows the process it started: that one must stay. */
const followed = (s: Start) =>
  hiddenLaunch(s.env) || s.args.some((a) => /^--(?:inspect|remote-debugging)/.test(a))

export function hangsOnTerminal(s: Start = here()) {
  return s.platform === 'win32' && !s.env[FREE] && !followed(s) && s.attached()
}

/** True when another copy, free of the terminal, took over: this one must leave. */
export function startedFree(s: Start = here(), run: typeof spawn = spawn) {
  if (!hangsOnTerminal(s)) {
    return false
  }
  const next = run(process.execPath, s.args, {
    detached: true,
    stdio: 'ignore',
    env: { ...s.env, [FREE]: '1' }
  })
  // No second copy: better one that hangs on the terminal than none.
  next.on('error', () => undefined)
  next.unref()
  return next.pid != null
}

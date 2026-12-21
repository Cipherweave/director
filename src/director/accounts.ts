import { launchProgram, stopProgram, guestHome, terminalHome } from './runtime'
import type { View, Program } from './shared'
export async function account(view: View, agent: Program) {
  if (!view.available.includes(agent)) {
    return 'Program not found'
  }
  const child = launchProgram(
    view.folder || (view.wsl ? guestHome() : terminalHome) || terminalHome,
    agent,
    agent === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'],
    'auth'
  )
  return new Promise<string>((resolve) => {
    let output = ''
    const finish = (value: string) => {
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      finish('Sign in status unavailable')
      stopProgram(child)
    }, 8000)
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (data) => {
        if (output.length < 32768) {
          output += data.toString()
        }
      })
    }
    child.stdin.on('error', () => {})
    child
      .on('error', () => finish('Sign in status unavailable'))
      .on('close', () => {
        if (agent === 'claude') {
          try {
            // The helper adds its own line after the answer when the program ends.
            const info = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
            if (typeof info.loggedIn === 'boolean') {
              return finish(info.loggedIn ? 'Signed in' : 'Signed out')
            }
          } catch {
            /* Older programs may not support status. */
          }
        } else {
          if (/not logged in/i.test(output)) {
            return finish('Signed out')
          }
          if (/logged in (using|with)/i.test(output)) {
            return finish('Signed in')
          }
        }
        finish('Sign in status unavailable')
      })
  })
}

import { guestHome, terminalHome } from './runtime'
import { askProgram } from './ubuntu-calls'
import type { View, Program } from './shared'
export async function account(view: View, agent: Program) {
  if (!view.available.includes(agent)) {
    return 'Program not found'
  }
  const { stdout, stderr } = await askProgram(
    view.folder || (view.wsl ? guestHome() : terminalHome) || terminalHome,
    agent,
    agent === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'],
    8000,
    'auth'
  )
  if (agent === 'claude') {
    try {
      // The helper adds its own line after the answer when the program ends.
      const info = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1))
      if (typeof info.loggedIn === 'boolean') {
        return info.loggedIn ? 'Signed in' : 'Signed out'
      }
    } catch {
      /* Older programs may not support status. */
    }
  } else {
    // Codex says it on stderr; the packaged helper puts both together.
    const said = stdout + stderr
    if (/not logged in/i.test(said)) {
      return 'Signed out'
    }
    if (/logged in (using|with)/i.test(said)) {
      return 'Signed in'
    }
  }
  return 'Sign in status unavailable'
}

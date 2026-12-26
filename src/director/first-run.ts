import { runProcess } from '@director/process-host'
import { join } from 'node:path'
import { guestHome, terminalHome, windows } from './runtime'
import type { Program, View } from './shared'

// Each program's own installer, not winget: older Windows has no winget, and a program installed by
// winget does not keep itself up to date.
const scripts = {
  claude: 'https://claude.ai/install',
  codex: 'https://chatgpt.com/codex/install'
}
const signIns = { claude: 'claude auth login', codex: 'codex login' }

/** The line typed into the terminal the person watches. It leaves by itself only when it worked. */
export function setupLine(agent: Program, step: 'install' | 'signIn', native: boolean) {
  const script = scripts[agent]
  const shell = agent === 'claude' ? 'bash' : 'sh'
  const install = native
    ? `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${script}.ps1 | iex"`
    : // Without pipefail a failed download counts as a finished install.
      `bash -c 'set -o pipefail; curl -fsSL ${script}.sh | ${shell}'`
  return `${step === 'install' ? install : signIns[agent]} && exit`
}

export function setupTerminal(view: View, agent: Program, step: 'install' | 'signIn') {
  const native = windows && !view.wsl
  return {
    folder: (view.wsl ? guestHome() : terminalHome) || terminalHome,
    // Windows PowerShell has no "&&".
    shell: native ? 'Command Prompt' : 'Default',
    line: setupLine(agent, step, native)
  }
}

/**
 * Read from the registry: on a PC without Ubuntu, calling wsl.exe only to look can wait for a key
 * press or offer to install it.
 */
export async function ubuntuInstalled() {
  if (!windows) {
    return false
  }
  const result = await runProcess({
    program: join(process.env.SystemRoot!, 'System32/reg.exe'),
    args: [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss',
      '/s',
      '/v',
      'DistributionName'
    ],
    timeoutMs: 5000
  }).catch(() => undefined)
  return hasUbuntu(result?.stdout ?? '')
}
export function hasUbuntu(registry: string) {
  return /^\s*DistributionName\s+REG_SZ\s+Ubuntu\s*$/m.test(registry)
}

import { appendFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './runtime'
import type { Preferences } from './preferences'

const forced = process.env.DIRECTOR_SIGNALS === '1'
let enabled = forced
let context = false
export function configureSignals(settings?: Preferences) {
  enabled = forced || settings?.recordSignals === true
  context = settings?.claudeContext === true
}
export function claudeContextEnabled() {
  return context
}
const events = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'Notification',
  'PermissionRequest',
  'StatusLine'
])
export function hookName(name: string) {
  return events.has(name) ? name : 'unknown'
}
export function helperDiagnostic(line: string) {
  return line.match(/^helper: [a-z ]{1,40} \(\d{1,10}\)$/m)?.[0]
}

export function recorder(screen: string) {
  return (reason: string) => {
    if (!enabled) {
      return
    }
    try {
      const path = join(root, 'signals.log')
      if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 2 * 1024 * 1024) {
        renameSync(path, `${path}.old`)
      }
      appendFileSync(path, `${new Date().toISOString()} ${screen.slice(0, 8)} ${reason}\n`, {
        mode: 0o600
      })
    } catch {
      // A failed diagnostic write must not affect the terminal.
    }
  }
}

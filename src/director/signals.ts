import { appendFileSync, renameSync, statSync } from 'node:fs'
import { criticalLog, type FaultSite } from './critical-log'
import { appendLine } from './file-writer'
import { join } from 'node:path'
import { root } from './runtime'
import { ownStatusLine } from './own-status-line'
import type { Preferences } from './preferences'

const forced = process.env.DIRECTOR_SIGNALS === '1'
let enabled = forced
let context = false
export function configureSignals(settings?: Preferences) {
  enabled = forced || settings?.recordSignals === true
  context = settings?.claudeContext === true
}
/** On when chosen, and by itself when the person has no status line of their own. */
export function claudeContextEnabled(folder = '', unreadable = false) {
  return context || (!!folder && !unreadable && !ownStatusLine(folder))
}
const events = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'StopFailure',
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
    void appendLine(
      join(root, 'signals.log'),
      `${new Date().toISOString()} ${screen.slice(0, 8)} ${reason}\n`
    ).catch(() => {})
  }
}

export const critical = criticalLog((line, fatal) => {
  const path = join(root, 'signals.log')
  if (fatal) {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 2 * 1024 * 1024) {
      renameSync(path, path + '.old')
    }
    appendFileSync(path, line, { mode: 0o600 })
  } else {
    void appendLine(path, line).catch(() => {})
  }
})

/** A command of the window that failed: its real error, in one line, whatever the window then shows. */
export function failure(action: string, error: unknown, site: FaultSite, report = true) {
  const e = error instanceof Error ? error : new Error(String(error))
  const where = e.stack?.split('\n').find((line) => line.trimStart().startsWith('at '))
  const code = (e as NodeJS.ErrnoException).code
  audit(
    `command ${action.replace(/[^\w-]/g, '?').slice(0, 32)} failed: ${e.name}${code ? ` ${code}` : ''}: ${e.message} | ${where?.trim() ?? 'no stack'}`
  )
  if (!report) return
  const kind = {
    'whole-store': 'state save',
    save: 'state save',
    'save on shutdown': 'state save',
    'save window': 'state save',
    'save computers': 'state save',
    'save remote tabs': 'state save',
    'send attachment': 'message failed',
    reload: 'reload failed',
    shareStart: 'remote unavailable',
    install: 'update failed'
  } as const
  critical(
    Object.hasOwn(kind, action) ? kind[action as keyof typeof kind] : 'command failed',
    site,
    error
  )
}
/** Remote control is always written down: who connected, from where, and each kind of command. */
export function audit(line: string) {
  const text = line.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').slice(0, 400)
  void appendLine(join(root, 'signals.log'), `${new Date().toISOString()} ${text}\n`).catch(
    () => {}
  )
}

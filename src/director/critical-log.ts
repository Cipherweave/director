const kinds = [
  'main crash',
  'main exception',
  'main rejection',
  'window error',
  'window rejection',
  'window load',
  'window exited',
  'window send',
  'helper failed',
  'helper reported failure',
  'child exited',
  'chat start',
  'chat resume',
  'chat ended',
  'message failed',
  'task unconfirmed',
  'state read',
  'state damaged',
  'state save',
  'remote state damaged',
  'remote state read',
  'update failed',
  'update recovery failed',
  'reload failed',
  'remote unavailable',
  'command timeout',
  'command failed'
] as const
export type Fault = (typeof kinds)[number]

const sites = [
  'app-end',
  'comeback',
  'commands',
  'controller',
  'handover',
  'last-run',
  'main',
  'program-observe',
  'program-screen',
  'remote-deck',
  'remote-store',
  'resume',
  'send-queue',
  'session-launch',
  'sessions',
  'tab-files',
  'ubuntu-link',
  'window',
  'workers',
  'workspace'
] as const
export type FaultSite = (typeof sites)[number]

const types = new Set([
  'Error',
  'TypeError',
  'SyntaxError',
  'RangeError',
  'ReferenceError',
  'AggregateError'
])
const codes = new Set([
  'EACCES',
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'EBUSY',
  'ECONNREFUSED',
  'ECONNRESET',
  'EEXIST',
  'EIO',
  'EINVAL',
  'ENOENT',
  'ENOSPC',
  'EPERM',
  'EPIPE',
  'ETIMEDOUT'
])
const programs = ['claude', 'codex'] as const
const submitReasons = ['box', 'echo', 'no turn', 'size'] as const
/** Which step of a Reload failed: never the words the window shows, they can hold a name. */
export const reloadSteps = [
  'notes',
  'chat changed',
  'saving',
  'starting',
  'question',
  'verification',
  'identity',
  'arrival',
  'confirmation',
  'no answer',
  'name',
  'board'
] as const
export type ReloadStep = (typeof reloadSteps)[number]
type SubmitFault = {
  agent: (typeof programs)[number]
  reason: (typeof submitReasons)[number]
}

export function criticalLog(write: (line: string, fatal: boolean) => void) {
  const across = 60_000
  const recent = new Map<
    string,
    { at: number; count: number; detail: string; timer?: ReturnType<typeof setTimeout> }
  >()
  return (
    kind: Fault,
    where: FaultSite,
    error?: unknown,
    fatal = false,
    submit?: SubmitFault,
    step?: ReloadStep
  ) => {
    if (!kinds.includes(kind) || !sites.includes(where)) return
    try {
      const detail =
        kind === 'message failed' &&
        where === 'program-screen' &&
        submit &&
        programs.includes(submit.agent) &&
        submitReasons.includes(submit.reason)
          ? ` | ${submit.agent} | ${submit.reason}`
          : kind === 'reload failed' && step && reloadSteps.includes(step)
            ? ` | ${step}`
            : ''
      const key = kind + '/' + where + detail
      const now = Date.now()
      let entry = recent.get(key)
      if (!entry) {
        entry = { at: now - across, count: 0, detail: '' }
        recent.set(key, entry)
      }
      const item = entry
      const e = error as { name?: string; code?: string } | undefined
      const type = typeof e?.name === 'string' && types.has(e.name) ? e.name : 'unknown'
      const code = typeof e?.code === 'string' && codes.has(e.code) ? ' ' + e.code : ''
      item.detail = detail + (error === undefined ? '' : ' | ' + type + code)
      item.count++
      const flush = () => {
        clearTimeout(item.timer)
        item.timer = undefined
        item.at = Date.now()
        const count = item.count
        item.count = 0
        try {
          write(
            `${new Date(item.at).toISOString()} critical: ${kind} | ${where} | count ${count}${item.detail}\n`,
            fatal
          )
        } catch {
          /* A log failure never changes the app's error handling. */
        }
      }
      const left = across - (now - item.at)
      if (left <= 0) flush()
      else item.timer ??= setTimeout(flush, left).unref()
    } catch {
      /* Diagnostic properties can themselves throw. */
    }
  }
}

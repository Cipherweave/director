import { job } from './job-marks'
import { resetTime } from './usage-screen'

/** What `claude -p "/usage"` prints: `Current week (Fable): 60% used · resets Dec 10, 9am (America/Chicago)`. */
export const parseUsageText = (text: string, now = Date.now()) =>
  job('usage text', () => windowsIn(text, now))
function windowsIn(text: string, now: number) {
  const windows = []
  for (const line of text.split(/\r?\n/)) {
    const m = line
      .trim()
      .match(
        /^current (week|session|month|day)\s*(?:\(([^)]*)\))?\s*:\s*(\d+(?:\.\d+)?)\s*%\s*(used|left|remaining)\b(.*)$/i
      )
    if (!m || +m[3] > 100) {
      continue
    }
    const kind = m[1].toLowerCase()
    const minutes = { week: 10080, session: 300, month: 43200, day: 1440 }[kind] ?? 0
    const info = resetTime(m[5].match(/resets\s+(.+)$/i)?.[1] ?? '', now)
    windows.push({
      name: kind === 'session' ? '' : (m[2]?.replace(/^all models$/i, '') ?? ''),
      usedPercent: m[4].toLowerCase() === 'used' ? +m[3] : 100 - +m[3],
      windowMinutes: minutes,
      resetsAt: info?.resetsAt ?? null,
      resetDescription: info?.resetDescription ?? null,
      observedAt: now
    })
  }
  return windows
}

/** Signed out is the one failure worth telling the person about. */
export function signedOut(text: string) {
  return /not logged in|please run \/login|invalid api key|authentication_error/i.test(text)
}

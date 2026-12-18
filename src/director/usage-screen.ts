import { Terminal } from '@xterm/headless'

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
function reset(row: string, now: number) {
  const match = row.match(
    /Resets\s+([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z_+\-/0-9]+)\)/i
  )
  if (!match) {
    return null
  }
  const [, month, day, hour, minute = '0', period, timeZone] = match
  const m = months.indexOf(month)
  if (m === -1 || +hour < 1 || +hour > 12 || +minute > 59) {
    return null
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23'
    })
    function wall(time: number) {
      const p = Object.fromEntries(
        formatter.formatToParts(time).map(({ type, value }) => [type, Number(value)])
      )
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
    }
    const year = new Date(wall(now)).getUTCFullYear()
    const h = (+hour % 12) + (period.toLowerCase() === 'pm' ? 12 : 0)
    for (const y of [year, year + 1]) {
      const target = Date.UTC(y, m, +day, h, +minute)
      const at = target + (target - wall(target))
      if (
        new Date(target).getUTCMonth() !== m ||
        wall(at) !== target ||
        at < now - 60000 ||
        at - now > 32 * 86400000
      ) {
        continue
      }
      const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at)
      return {
        resetsAt: at,
        resetDescription: `${weekday} ${month} ${Number(day)}, ${Number(hour)}${+minute ? `:${minute}` : ''} ${period.toUpperCase()}`
      }
    }
  } catch {
    return null
  }
  return null
}

export function parseUsage(screen: string, now = Date.now()) {
  const blocks = screen.split(
    /(?=^\s*(?:current (?:session|week|month|day)|(?:5|five)[ -]hour limit|weekly limit)\b)/im
  )
  const windows = []
  for (const block of blocks) {
    const lines = block
      .trim()
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
    const label = lines[0]?.match(
      /^(current (?:week|session|month|day)|(?:5|five)[ -]hour limit|weekly limit)\s*(?:\(([^)]*)\))?$/i
    )
    if (!label) {
      continue
    }
    const pct = lines[1]?.match(/^(?:[^\dA-Za-z%]*?)(\d+(?:\.\d+)?)\s*%\s*(used|left|remaining)$/i)
    if (!pct || +pct[1] > 100) {
      continue
    }
    const minutes = /week/i.test(label[1])
      ? 10080
      : /month/i.test(label[1])
        ? 43200
        : /day/i.test(label[1])
          ? 1440
          : /hour/i.test(label[1])
            ? 300
            : 0
    const name = minutes === 0 ? 'Session' : (label[2]?.replace(/^all models$/i, '') ?? '')
    const info = reset(lines[2] ?? '', now)
    windows.push({
      name,
      usedPercent: pct[2].toLowerCase() === 'used' ? +pct[1] : 100 - Number(pct[1]),
      windowMinutes: minutes,
      resetsAt: info?.resetsAt ?? null,
      resetDescription: info?.resetDescription ?? null
    })
  }
  return windows
}

export function usageScreen() {
  const term = new Terminal({ cols: 150, rows: 90, scrollback: 0, allowProposedApi: true })
  return {
    resize(cols: number, rows: number) {
      term.resize(cols, rows)
    },
    feed(data: Uint8Array, done: () => void) {
      term.write(data, done)
    },
    text() {
      return Array.from({ length: term.rows }, (_, i) =>
        term.buffer.active.getLine(i)?.translateToString(true)
      ).join('\n')
    },
    dispose() {
      term.dispose()
    }
  }
}

const instructions = ', open Claude once and answer it.'
export function dialog(screen: string) {
  if (/cloud memor/i.test(screen)) {
    return `Claude is asking about cloud memory${instructions}`
  }
  if (/trust (?:the |this |these )?(?:files|folder|directory|project)|folder trust/i.test(screen)) {
    return `Open Claude once to trust this folder.`
  }
  if (/sign[ -]?in|log[ -]?in|authentication required|authenticate/i.test(screen)) {
    return `Open Claude once to sign in.`
  }
  if (/\b(?:update|upgrade|updating|new version)\b/i.test(screen)) {
    return `Claude is showing an update notice${instructions}`
  }
  if (
    /enter to |confirm|esc to |\bselect (?:an? |one)|[Yy]es,|\bnot now\b|\bpermission required/i.test(
      screen
    )
  ) {
    return `Claude needs a choice from you${instructions}`
  }
  return ''
}

export function idlePrompt(screen: string) {
  if (dialog(screen)) {
    return false
  }
  const lines = screen
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const index = lines.findIndex((x) => /^❯(?:\s+Try ["“][^"”]+["”])?$/.test(x))
  if (index === -1 || lines.filter((x) => x.includes('❯')).length !== 1) {
    return false
  }
  const rule = /^─{8,}$/
  if (!rule.test(lines[index - 1]) || !rule.test(lines[index + 1])) {
    return false
  }
  const header = lines.slice(0, index - 1)
  const footer = lines.slice(index + 2)
  return (
    header.length >= 3 &&
    header.length <= 4 &&
    /^[▐▛█▜ ]+Claude Code v\d+\.\d+\.\d+$/.test(header[0]) &&
    /^[▝▜█▀ ]+(?:Haiku|Sonnet|Opus|Fable) [\d.]+(?: with [a-z]+ effort)? · Claude [\w ]+$/.test(
      header[1]
    ) &&
    /^[▝ ]+(?:~|\/|[A-Za-z]:[\\/])[^❯]*$/.test(header[2]) &&
    (!header[3] || /^● \w+ · \/effort$/.test(header[3])) &&
    footer.length === 1 &&
    claudeFooter(footer[0])
  )
}
export function claudeFooter(text: string) {
  return /^(?:\? for shortcuts|(?:⏵⏵ |⏸ )?(?:auto mode|plan mode|accept edits) on(?: \(shift\+tab to cycle\))?(?: · ← (?:for agents|\d+ agents?))?)$/.test(
    text
  )
}

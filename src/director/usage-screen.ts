import { Terminal } from '@xterm/headless'

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
export function resetTime(row: string, now: number) {
  return reset(/^resets\s/i.test(row) ? row : `Resets ${row}`, now) ?? clock(row, now)
}
function clock(row: string, now: number) {
  const m = row.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z_+\-/0-9]+)\)/i)
  if (!m || +m[1] < 1 || +m[1] > 12) {
    return null
  }
  try {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: m[4],
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23'
    })
    const want = ((+m[1] % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + +(m[2] ?? 0)
    const at = Math.floor(now / 60000) * 60000
    for (let i = 1; i <= 1440; i++) {
      const t = at + i * 60000
      const p = Object.fromEntries(
        f.formatToParts(t).map(({ type, value }) => [type, Number(value)])
      )
      if (p.hour * 60 + p.minute === want) {
        return {
          resetsAt: t,
          resetDescription: `${m[1]}${m[2] ? `:${m[2]}` : ''} ${m[3].toUpperCase()}`
        }
      }
    }
  } catch {
    return null
  }
  return null
}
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
    paste: () => term.modes.bracketedPasteMode,
    cursor: () => [term.buffer.active.cursorX, term.buffer.active.cursorY],
    size: () => [term.cols, term.rows] as const,
    resize(cols: number, rows: number) {
      term.resize(cols, rows)
    },
    feed(data: Uint8Array, done: () => void) {
      term.write(data, done)
    },
    text() {
      return Array.from({ length: term.rows }, (_, i) =>
        term.buffer.active.getLine(term.buffer.active.baseY + i)?.translateToString(true)
      ).join('\n')
    },
    /** The same rows without what nobody typed: faint hints and the cursor's own cell. */
    solid() {
      const cell = term.buffer.active.getNullCell()
      return Array.from({ length: term.rows }, (_, y) => {
        const line = term.buffer.active.getLine(term.buffer.active.baseY + y)
        let row = ''
        for (let x = 0; line && x < term.cols; x++) {
          line.getCell(x, cell)
          if (cell.getWidth()) {
            row += cell.isDim() || cell.isInverse() ? ' ' : cell.getChars() || ' '
          }
        }
        return row.trimEnd()
      }).join('\n')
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
  if (
    /trust (?:the |this |these )?(?:files|folder|directory|project|repository)|folder trust/i.test(
      screen
    )
  ) {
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
    !/esc to interrupt/i.test(footer[0])
  )
}

function claudeBanner(screen: string) {
  const text = screen.replaceAll('\u00a0', ' ')
  const banner = text.match(
    /^[ ▐▛█▜]*Claude Code v[\d.]+\s*\n[ ▝▜█▀]*(Haiku|Sonnet|Opus|Fable) (\d+(?:\.\d+)?)(?: with (low|medium|high|xhigh|max) effort)? · /im
  )
  const effort = (
    banner?.[3] ??
    text.match(/^ *● +(low|medium|high|xhigh|max) +· +\/effort\s*\n *─{8,}\s*\n *❯/im)?.[1]
  )?.toLowerCase()
  if (banner) {
    const model = `claude-${banner[1].toLowerCase()}-${banner[2].replace('.', '-')}`
    return effort ? { model, effort } : { model }
  }
  return effort ? { effort } : undefined
}

export function observeBanner(
  agent: string,
  receive: (e: { reported: NonNullable<ReturnType<typeof claudeBanner>> }) => void
) {
  let seen = false
  return (parser: ReturnType<typeof usageScreen>) => {
    if (!seen && agent === 'claude') {
      const reported = claudeBanner(parser.text())
      if (reported) {
        seen = true
        receive({ reported })
      }
    }
  }
}

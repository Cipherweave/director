import { Terminal } from '@xterm/headless'
import { countLikeThePrograms } from './char-width'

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

export function usageScreen() {
  const term = new Terminal({ cols: 150, rows: 90, scrollback: 0, allowProposedApi: true })
  countLikeThePrograms(term)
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

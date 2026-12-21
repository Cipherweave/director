import { Terminal } from '@xterm/headless'

// Reload starts a different program. Only carry printed scrollback, never its prompt or controls.
export async function printedHistory(
  text: string,
  [cols, rows]: [number, number],
  earlier?: Promise<string>
) {
  const term = new Terminal({ cols, rows, scrollback: 30000, allowProposedApi: true })
  try {
    await new Promise<void>((done) => term.write(text, done))
    const buffer = term.buffer.normal
    const lines: string[] = []
    for (let i = 0; i < buffer.baseY; i++) {
      const line = buffer.getLine(i)!
      const value = line.translateToString(!buffer.getLine(i + 1)?.isWrapped)
      if (line.isWrapped && lines.length) {
        lines[lines.length - 1] += value
      } else {
        lines.push(value)
      }
    }
    const previous = await earlier
    const added = lines.slice(-10000).map((line) => line.replace(/\p{Cc}/gu, ''))
    const all = [...(previous ? previous.split('\r\n') : []), ...added].slice(-10000).join('\r\n')
    const limit = 6 * 1024 * 1024
    if (all.length <= limit) {
      return all
    }
    const start = all.indexOf('\n', all.length - limit)
    return start === -1 ? '' : all.slice(start + 1)
  } finally {
    term.dispose()
  }
}

// Claude's input box as its screen shows it. A long text in a low terminal scrolls inside the box:
// then the rule above it says how much is hidden ("─── ↑ 2 more ───") and no row has the ❯.
const RULE = /^─{8,}\s*$/
const MORE = /^─{3,} *(?:[↑↓] *\d+ more)? *─{3,}\s*$/

export type Box = {
  text: string
  /** The rows under the box, where Claude may open a question of its own. */
  below: string
  /** The first rows are not on the screen. */
  cut: boolean
}

export function claudeBox(screen: string): Box | undefined {
  const rows = screen.replaceAll('\u00a0', ' ').split('\n')
  const rule = (row = '') => RULE.test(row) || MORE.test(row)
  let start = rows.findLastIndex((row, i) => /^❯(?: |$)/.test(row) && rule(rows[i - 1]))
  let cut = false
  if (start === -1) {
    start = rows.findLastIndex((row) => MORE.test(row) && !RULE.test(row) && !row.includes('↓')) + 1
    cut = true
  }
  const end = start ? rows.findIndex((row, i) => i > start && rule(row)) : -1
  // Every row of a scrolled box is indented: anything else there is no box.
  if (
    end === -1 ||
    (cut && rows.slice(start, end).some((row) => row.trim() && !/^ {2}/.test(row)))
  ) {
    return
  }
  const text = rows
    .slice(start, end)
    .map((row) => row.slice(2).trimEnd())
    .join('\n')
  return { text, below: rows.slice(end).join('\n'), cut }
}

export const bare = (text: string) => text.replace(/\s+/g, '')
/** The box shows the end of this text: wrapped anywhere, its beginning scrolled away. */
export const showsEndOf = (box: Box, text: string) =>
  box.cut && bare(box.text).length >= 20 && bare(text).endsWith(bare(box.text))

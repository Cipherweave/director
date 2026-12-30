/** Codex 0.180 frames its input box with these when the terminal does not tell its colours. */
const RULE = /^─{8,}\s*$/

/**
 * The rows of Codex's own input box, the end not included. It ends at an empty row; between two
 * lines it ends at the lower one, and an empty row belongs to the text. What is typed stands two
 * places in, so a line of the person's own is no end. `blanks`: so many empty rows are in the text.
 */
export function codexBox(rows: string[], blanks = 0) {
  const start = rows.findLastIndex((row) => /^›(?:[ \u00a0]|$)/.test(row))
  const ruled = start > 0 && RULE.test(rows[start - 1])
  const end = rows.findIndex(
    (row, i) => i > start && (ruled ? RULE.test(row) : !row.trim() && blanks-- === 0)
  )
  return start === -1 || end === -1 ? undefined : { start, end }
}

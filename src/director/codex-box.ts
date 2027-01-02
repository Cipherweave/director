/** Codex 0.180 frames its input box with these when the terminal does not tell its colours. */
export const codexRule = (row: string) => /^─{8,}\s*$/.test(row)

/**
 * The rows of Codex's own input box, the end not included. Between two lines (`ruled`) it ends at the
 * lower one, and an empty row belongs to the text. Else it ends at an empty row, which may also stand
 * in the text: only who knows the text can tell. What is typed stands two places in, so a line of the
 * person's own is no end.
 */
export function codexBox(rows: string[]) {
  const start = rows.findLastIndex((row) => /^›(?:[ \u00a0]|$)/.test(row))
  const ruled = start > 0 && codexRule(rows[start - 1])
  const end = rows.findIndex((row, i) => i > start && (ruled ? codexRule(row) : !row.trim()))
  return start === -1 || end === -1 ? undefined : { start, end, ruled }
}

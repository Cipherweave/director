import type { Terminal } from '@xterm/headless'

// How many cells a character takes in the programs we run. The terminal library's own table is of 2010
// and gives an emoji one: Codex and Claude count two, so its second cell kept whatever stood there
// before, and a message with an emoji was never found again in Codex's box.
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{18d08}\u{1b000}-\u{1b2ff}\u{1f200}-\u{1f265}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
const NONE = /[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]/u
const PICTURE = /\p{Extended_Pictographic}/u
const known = new Map<number, number>()

const between = (code: number, from: number, to: number) => code >= from && code <= to
const isFlagHalf = (code: number) => between(code, 0x1f1e6, 0x1f1ff)

function alone(code: number) {
  if (code < 0x300) {
    return code < 32 || between(code, 0x7f, 0x9f) ? 0 : 1
  }
  let width = known.get(code)
  if (width === undefined) {
    const char = String.fromCodePoint(code)
    width = isFlagHalf(code) ? 1 : NONE.test(char) ? 0 : WIDE.test(char) ? 2 : 1
    known.set(code, width)
  }
  return width
}

/** What the character before leaves open: half a flag, a picture, or one that is to be joined. */
const FLAG = 1
const PICTURED = 2
const JOINS = 3
// The library's own way to keep it: what is open, the width, and whether it joins the one before.
const packed = (open: number, width: number, joins: boolean) =>
  (open << 3) | (width << 1) | (joins ? 1 : 0)

function properties(code: number, before: number) {
  const width = alone(code)
  const had = (before >> 1) & 3
  const open = before >> 3
  if (code < 0x300 || !had) {
    return packed(isFlagHalf(code) ? FLAG : isPicture(code) ? PICTURED : 0, width, false)
  }
  if (code === 0xfe0f) {
    // This form of a character is the coloured one.
    return packed(open, open === PICTURED ? 2 : had, true)
  }
  if (code === 0x200d) {
    return packed(open === PICTURED ? JOINS : 0, had, true)
  }
  if (width === 0) {
    return packed(open, had, true)
  }
  if (open === FLAG && isFlagHalf(code)) {
    return packed(0, 2, true)
  }
  const skin = between(code, 0x1f3fb, 0x1f3ff)
  if ((open === PICTURED && skin) || (open === JOINS && isPicture(code))) {
    return packed(PICTURED, 2, true)
  }
  return packed(isFlagHalf(code) ? FLAG : isPicture(code) ? PICTURED : 0, width, false)
}
/** Also a digit, # and *: each has a coloured form, as in 1️⃣. */
function isPicture(code: number) {
  return code < 0xa9
    ? between(code, 0x30, 0x39) || code === 0x23 || code === 0x2a
    : PICTURE.test(String.fromCodePoint(code))
}

/** So many cells this text takes. */
export function cells(text: string) {
  let sum = 0
  let before = 0
  for (const char of text) {
    const now = properties(char.codePointAt(0)!, before)
    sum += ((now >> 1) & 3) - (now & 1 ? (before >> 1) & 3 : 0)
    before = now
  }
  return sum
}

export function countLikeThePrograms(term: Terminal) {
  term.unicode.register({ version: 'programs', wcwidth: widthOf, charProperties: properties })
  term.unicode.activeVersion = 'programs'
}
const widthOf = (code: number) => alone(code) as 0 | 1 | 2

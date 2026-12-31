// Words an agent wrote, put into a message of the app: they never pass for the app's own.

const UNSEEN = String.raw`\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800`
const NAMES = ['message', 'cross-session-message', 'system-reminder', 'pasted_content']
/** `more`: how else such a sign may be written there. */
const tag = (more = '') => {
  const any = (also: string) => (more ? `(?:[${also}${UNSEEN}]|${more})*` : `[${also}${UNSEEN}]*`)
  const names = NAMES.map((name) => [...name].join(any(''))).join('|')
  // One class before the name, never two that overlap: a long run of spaces is read once.
  return new RegExp(`[<＜﹤](?=${any('\\s/／')}(?:${names})(?![\\w-]))`, 'giu')
}
const TAG = tag()
/** JSON writes the lowest of them as `\\n` or `\\u001b`. */
const JSON_TAG = tag(String.raw`\\[nrtbf]|\\u00[01][0-9a-f]`)
/** Millions of unseen signs in a row are too much for the pattern: then every such sign counts. */
function replaced(text: string, tag: RegExp, put: (sign: string) => string) {
  try {
    return text.replace(tag, put)
  } catch {
    return text.replace(/[<＜﹤]/g, put)
  }
}
/**
 * Nothing an agent wrote, its name too, can open or close a block a message comes in: ours, the one
 * of Claude's own inbox, and those Claude puts around a hook's words and around typed ones. Loosely
 * written ones too, as a model reads those the same way: with signs one does not see, which may be
 * taken out later, or with the wide signs of Asian scripts.
 */
export const untagged = (text: string) => replaced(text, TAG, () => '‹')

/**
 * JSON an agent gets to read: what another agent wrote in it opens and closes no block either. The
 * sign is written as its number, so whoever reads it as JSON gets the same words, letter by letter.
 */
export const agentJson = (value: unknown) => {
  const written: string | undefined = JSON.stringify(value)
  return (
    written &&
    replaced(written, JSON_TAG, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`)
  )
}

/** An agent's own words inside the app's: one line, in quotes of their own. */
export const quoted = (text: string, size = 600) => {
  const line = untagged(text).replace(/\s+/g, ' ').replace(/[“”]/g, '"').trim()
  return `“${line.length > size ? `${line.slice(0, size)}…` : line}”`
}

/** A very long line is broken, between two words wherever that goes. */
const LINE = /.{1,4000}(?:\s|$)|.{1,4000}/gsu
export const broken = (line: string): string[] => line.match(LINE) ?? ['']
/**
 * Every line of what somebody said begins with a mark. The labels and headings without one are ours:
 * nobody's words can put another speaker into the record.
 */
export const quote = (text: string) =>
  untagged(text)
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .flatMap(broken)
    .map((line) => `> ${line}`)

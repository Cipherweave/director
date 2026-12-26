// Words an agent wrote, put into a message of the app: they never pass for the app's own.

const UNSEEN = String.raw`\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800`
const BLOCKS = ['message', 'cross-session-message', 'system-reminder', 'pasted_content']
  .map((name) => [...name].join(`[${UNSEEN}]*`))
  .join('|')
// One class before the name, never two in a row: a long run of spaces is read once.
const TAG = new RegExp(`[<＜﹤](?=[\\s/／${UNSEEN}]*(?:${BLOCKS})(?![\\w-]))`, 'giu')
/**
 * Nothing an agent wrote, its name too, can open or close a block a message comes in: ours, the one
 * of Claude's own inbox, and those Claude puts around a hook's words and around typed ones. Loosely
 * written ones too, as a model reads those the same way: with signs one does not see, which may be
 * taken out later, or with the wide signs of Asian scripts.
 */
export const untagged = (text: string) => text.replace(TAG, '‹')

/** An agent's own words inside the app's: one line, in quotes of their own. */
export const quoted = (text: string, size = 600) => {
  const line = untagged(text).replace(/\s+/g, ' ').replace(/[“”]/g, '"').trim()
  return `“${line.length > size ? `${line.slice(0, size)}…` : line}”`
}

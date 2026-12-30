// What a command line may carry and nobody should read on the map, in a chat or in the saved data.
// Where a secret ends depends on quotes within quotes and on the shell. So nobody guesses: from the
// first one on, the rest of the text is hidden.

/** Words that say what follows is secret. No list of names: one that holds such a word is one. */
const WORD = String.raw`(?:password|passwd|passphrase|secret|token|(?:api|access|private|signing|encryption|master|auth|session)[_-]?key)`
/** The word at the end of the name, for places that may be sentences: "tokens: 12k". */
const NAME = String.raw`[\w-]{0,60}${WORD}`
/** Anywhere in it: APP_SECRET_KEY, --token-v2, "stripeApiKeyLive". */
const HOLDS = String.raw`[\w-]{0,60}(?:${WORD}|pwd)[\w-]{0,60}`
/** Short ones count only as a word of their own: DB_PASS, --pass and _auth, but not bypass or author. */
const SHORT = String.raw`(?:^|[^a-z\d_-])(?:[\w-]{0,60}[_-])?(?:pass|passcode|credentials?|auth|(?<=[_-])(?:pwd|pat))`
/** What may follow a short one: DB_PASS_PROD. But --auth-type, AUTH_URL and pass_rate say no secret. */
const MORE = String.raw`(?![\w-]{0,60}[_-](?:type|mode|method|url|uri|host|port|provider|through|thru|rate|count)(?![\w-]))(?:[_-][\w-]{0,60})?`
const all = (source: string) => new RegExp(source, 'i')
/** Each ends right before a secret. */
const BEFORE = [
  // NAME=value, --name=value
  all(String.raw`${WORD}[\w-]{0,60}\\*["']?=(?=\S)`),
  // --name value, as long as no other option follows
  all(String.raw`(?:^|[^\w-])--?${HOLDS}\s+(?=[^\s-])`),
  all(String.raw`${SHORT}${MORE}\\*["']?=(?=\S)`),
  all(
    String.raw`(?:^|[^\w-])--?(?:[\w-]{0,60}[_-])?(?:pass|passcode|credentials?|auth|(?<=[_-])pat)${MORE}\s+(?=[^\s-])`
  ),
  // The folders a shell is and was in have this name too, in capitals: PWD=/tmp, OLDPWD=/tmp.
  /[Pp][Ww][Dd](?<!(?<![\w-])(?:OLD)?PWD(?==(?!\\*["']?[^\s/.~$"'\\])))[\w-]{0,60}\\*["']?=(?=\S)/,
  // {"password": "value"}, also inside a quoted text
  all(String.raw`(?:${WORD}|pwd)[\w-]{0,60}\\*["']\s*:\s*(?=\S)`),
  all(String.raw`${SHORT}${MORE}\\*["']\s*:\s*(?=\S)`),
  // X-Api-Key: value, and password: value where it does not read as a sentence
  all(String.raw`-${NAME}:\s*(?=\S)`),
  all(String.raw`${NAME}:\s*(?=\S{0,200}\d)`),
  all(
    String.raw`\bx-(?:${HOLDS}|(?:[\w-]{0,60}-)?(?:pass|passcode|credentials?|auth)${MORE}):\s*(?=\S)`
  ),
  // "Tests pass: 12" and "auth: the login" are sentences; a key mixes letters and digits.
  all(String.raw`(?:${SHORT}|(?:^|[^\w-])pwd):\s*(?=\S{0,200}\d)(?=\S{0,200}[a-z])`),
  all(String.raw`\bauthorization\\*["']?\s*[:=]\s*(?=\S)`),
  all(String.raw`\b(?:bearer|basic)\s+(?=\S{8})(?=\S{0,200}\d)`),
  // scheme://name:value@host
  all(String.raw`\/\/[^\s/]{0,200}?:(?=[^\s/]{0,300}@)`),
  // The same with a / in the value; http://host:8080/@scope is a port.
  all(String.raw`\/\/[^\s/:]{0,200}:(?!\d{1,5}\/)(?=\S{0,300}@)`),
  all(String.raw`\w(?<!\bhttps?):\/\/[^\s/:]{0,200}:(?=\S{0,300}@)`),
  all(String.raw`\bsshpass\s+-p\s*(?=\S)`),
  all(String.raw`\bpass:(?=\S)`)
]
// Elsewhere -u and -p mean something else, such as docker's user; mysql's -P is the port.
const CURL = all(String.raw`\s(?:-u|--user|--proxy-user)[^\n:]{0,200}:(?=\S)`)
const MYSQL = /\s-p(?=\S)/
const REDIS = /\s-a\s*(?=\S)/

/** The text up to the first secret. For a command that is still taken apart: its paths stay whole. */
export function beforeSecret(text: string) {
  const rules = [
    ...BEFORE,
    ...(/\bcurl\b/i.test(text) ? [CURL] : []),
    ...(/\b(?:mysql|mariadb)/i.test(text) ? [MYSQL] : []),
    ...(/\bredis-cli\b/i.test(text) ? [REDIS] : [])
  ]
  const ends = rules.map((one) => one.exec(text)).map((m) => (m ? m.index + m[0].length : Infinity))
  const end = Math.min(...ends)
  return end < text.length ? `${text.slice(0, end)}…` : text
}
/** Long runs of letters and digits go as well: they are keys themselves. */
export function masked(text: string) {
  return beforeSecret(text)
    .replace(/[\w+/=-]{24,}/g, '…')
    .replace(/…{2,}/g, '…')
}

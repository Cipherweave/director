const rows = [
  '01234567890123456789',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiopasdfghjklzxcvbnm',
  'qwertzuiopasdfghjklyxcvbnm',
  'azertyuiopqsdfghjklmwxcvbn',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm',
  '1q2w3e4r5t6y7u8i9o0p'
]
const words =
  'password passwort passw0rd motdepasse contrasena qwerty qwertz azerty letmein welcome admin administrator iloveyou monkey dragon football baseball basketball sunshine princess superman batman trustno1 changeme secret master shadow michael jennifer starwars pokemon computer internet director claude codex test login hello abc'.split(
    ' '
  )
const dates =
  'spring summer autumn winter sommer herbst fruhling fruehling january february march april june july august september october november december januar februar marz maerz juni juli oktober dezember may mai'.split(
    ' '
  )
/**
 * The passwords people try first: one word or known words with digits around them, rows of keys,
 * repetitions. `own`: words anybody near this computer knows, such as its name.
 */
export function easy(text: string, own: string[] = []) {
  const plain = text.toLowerCase().replaceAll('@', 'a').replaceAll('$', 's')
  const flat = plain.replace(/[^\p{L}\p{N}]/gu, '')
  const single = /^[^\p{L}]*\p{L}{1,9}[^\p{L}]*$/u
  if (/^(.{1,6})\1+$/u.test(plain) || new Set(flat).size < 5 || single.test(plain)) {
    return true
  }
  // What is left without rows of keys, either way, and without known words says how much was chosen.
  let left = flat
  for (const row of rows.flatMap((r) => [r, [...r].reverse().join('')])) {
    for (let at = 0; at + 4 <= left.length;) {
      let end = at
      while (end < left.length && row.includes(left.slice(at, end + 1))) {
        end++
      }
      if (end - at >= 4) {
        left = left.slice(0, at) + left.slice(end)
      } else {
        at++
      }
    }
  }
  left = left.replaceAll('0', 'o')
  const names = own.flatMap((n) => n.toLowerCase().split(/[^\p{L}\p{N}]+/u))
  const all = [...words, ...dates, ...names.filter((n) => n.length > 2)]
  for (const word of all.sort((a, b) => b.length - a.length)) {
    left = left.replaceAll(word.replaceAll('0', 'o'), '')
  }
  return left.replace(/[\do]/g, '').length < 3 && left.length < 9
}

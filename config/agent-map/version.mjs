import { readFileSync } from 'node:fs'

// One place for the number: what is new, by version, newest first. About shows both.
const text = readFileSync(new URL('../../src/director/whats-new.md', import.meta.url), 'utf8')
export const version = process.env.DIRECTOR_VERSION ?? text.split('\n', 1)[0].trim()
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error('Use a version like 1.0.0')
}

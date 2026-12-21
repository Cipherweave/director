import { readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const secret = process.env.CLAUDE_CODE_OAUTH_TOKEN
let removed = 0
function scan(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name)
    if (entry.isDirectory()) {
      scan(file)
    } else if (secret && entry.isFile() && readFileSync(file).includes(Buffer.from(secret))) {
      unlinkSync(file)
      removed++
    }
  }
}
scan('clean-evidence')
if (removed) {
  throw new Error('A credential was found in evidence; affected files removed before upload')
}
console.log('PASS evidence credential scan')

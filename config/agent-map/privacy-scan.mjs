// Fails when a built Director tree carries private data (a person's name, a project name, a
// home folder, a token). Run on the staged tree BEFORE a release draft is made:
//   node config/agent-map/privacy-scan.mjs director-build
// The installers are compressed, so the scan reads the tree they are made from (an asar archive
// is stored uncompressed, so its text is searched too).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Personal and project names are NOT written in this public file. They come from the repository
// secret PRIVACY_SCAN_TERMS (comma separated, matched without regard to case). The scan refuses
// to run without it, so a release can never be drafted by an unconfigured check.
const terms = (process.env.PRIVACY_SCAN_TERMS ?? '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean)
if (!terms.length) throw new Error('Set PRIVACY_SCAN_TERMS (comma separated names to keep out)')
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const rules = [
  ['private term', new RegExp(terms.map(escape).join('|'), 'i')],
  ['anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['github token', /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/]
]
const root = process.argv[2]
if (!root) throw new Error('Name the folder to scan')
const skip = /\.(exe|AppImage|png|jpe?g|webp|ico|icns|woff2?|ttf|node|dll|so|zip|gz|wasm)$/i
const hits = []
let files = 0
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'packages') walk(path)
    } else if (entry.isFile() && !skip.test(entry.name) && statSync(path).size < 200e6) {
      files++
      const text = readFileSync(path, 'latin1')
      for (const [name, re] of rules) {
        const m = re.exec(text)
        if (m) hits.push(`${name}: ${path}`)
      }
    }
  }
}
walk(root)
if (!files) throw new Error('Nothing was scanned')
if (hits.length) {
  console.error(hits.join('\n'))
  throw new Error(`${hits.length} private-data hit(s)`)
}
console.log(`Private-data scan clean: ${files} files`)

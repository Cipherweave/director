// The program must get a real terminal and its exact arguments, however this helper was started.
// The app starts the helper with pipes: on Windows those pipes once reached the program instead.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cli = resolve(process.argv[2])
const folder = realpathSync(mkdtempSync(join(tmpdir(), 'director console ')))
const script = join(folder, 'sample program.js')
const report = join(folder, 'report.json')
const args = ['a b', 'q"x', '%PATH%&^', 'C:\\Program Files\\x\\']
writeFileSync(
  script,
  `const s = [process.stdin, process.stdout, process.stderr].map((x) => !!x.isTTY)
const save = (typed) => require('node:fs').writeFileSync(${JSON.stringify(report)},
  JSON.stringify({ tty: s, size: process.stdout.columns, args: process.argv.slice(2), cwd: process.cwd(), typed }))
save()
process.stdin.setRawMode?.(true)
console.log('READY')
process.stdin.once('data', (d) => { save(d.toString()); console.log('GOT'); process.exit(7) })`
)
try {
  const child = spawn(cli, ['--host', 'interactive', process.execPath, script, ...args], {
    cwd: folder,
    windowsHide: true,
    stdio: 'pipe'
  })
  const timeout = setTimeout(() => child.kill(), 12000)
  let output = ''
  let errors = ''
  child.stdin.on('error', () => {})
  child.stdin.write('{"cols":100,"rows":32}\n')
  child.stdout.setEncoding('utf8').on('data', (text) => {
    const before = output.includes('READY')
    output += text
    if (!before && output.includes('READY')) {
      child.stdin.write('{"data":"k"}\n')
    }
  })
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text))
  await new Promise((done) => child.on('close', done))
  clearTimeout(timeout)
  assert.ok(output.includes('READY'), 'The program printed nothing on its terminal')
  const seen = JSON.parse(readFileSync(report, 'utf8'))
  assert.deepEqual(seen, { tty: [true, true, true], size: 100, args, cwd: folder, typed: 'k' })
  assert.match(errors, /program exit/)
  console.log('The program had a real terminal, its exact arguments and a key press.')
} finally {
  rmSync(folder, { recursive: true, force: true })
}

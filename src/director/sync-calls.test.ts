// Nothing in the app's own process may wait for a disk or another program: the whole window stands
// still meanwhile, for many seconds when the computer is overloaded. This looks at what is really
// built, so code that is only imported for its types does not count.
import * as processes from 'node:child_process'
import * as fs from 'node:fs'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

/** Every call that waits, and why it may. A new one: use node:fs/promises or runProcess instead. */
const ALLOWED: Record<string, [calls: string, why: string]> = {
  '@xterm/headless/lib-headless/xterm-headless.js': [
    'write write write write',
    'No file: it writes text to the screen it keeps in memory.'
  ],
  'src/director/app-end.ts': [
    'appendFile',
    'Once, right before the app ends: its saved state cannot be read. Without waiting the line is lost.'
  ],
  'src/director/at-close.ts': [
    'rename writeFile',
    'Once, as the app closes: who was at work, for whoever writes to them afterwards.'
  ],
  'src/director/comeback.ts': [
    'exists',
    'Start: is a project folder on this computer still there. Folders of Ubuntu are not asked.'
  ],
  'src/director/commands.ts': [
    'access chmod exists lstat lstat unlink',
    "Start: the app's own socket and its command file."
  ],
  'src/director/last-run.ts': ['readFile readdir rm stat', 'Start: how the last run ended.'],
  'src/director/native-launch.ts': [
    'rename writeFile',
    "An agent starts: a small file in the app's own folder that must be there before it."
  ],
  'src/director/own-status-line.ts': [
    'readFile',
    'An agent starts: four small settings files, measured at 0.1 ms.'
  ],
  'src/director/program-target.ts': [
    'access readdir realpath realpath stat',
    'Start, and looking for the programs again: where Claude and Codex are.'
  ],
  'src/director/quota.ts': [
    'readFile readFile readdir',
    "Start: the saved limits, in the app's own folder."
  ],
  'src/director/remote-firewall.ts': [
    'copyFile exists readFile writeFile',
    'Only with the recorded firewall of a test.'
  ],
  'src/director/remote-phone.ts': ['readFile readFile', "Phone access: the page's own two files."],
  'src/director/remote-store.ts': [
    'readFile rename writeFile',
    "Phone access: small files in the app's own folder."
  ],
  'src/director/remote-trust.ts': [
    'exists exists rm writeFile',
    'Sharing: at the start, and one tiny file when a removal or a stop could not be saved.'
  ],
  'src/director/resume.ts': ['stat', 'Start: which build this is.'],
  'src/director/runtime.ts': [
    'exists mkdir realpath symlink',
    'Start, and looking for the programs again.'
  ],
  'src/director/setup.ts': [
    'lstat readFile realpath realpath realpath stat stat',
    'First start, and the person chooses a folder on this computer.'
  ],
  'src/director/signals.ts': [
    'appendFile rename stat',
    'The same moment, only for a fault that ends the app. Every other line is written without waiting.'
  ],
  'src/director/socket-path.ts': [
    'mkdtemp rm rmdir writeFile',
    "Start and closing: the place of the app's own socket."
  ],
  'src/director/stall-watch.ts': [
    'access appendFile appendFile appendFile close close close copyFile cp exec exec execFile exists fsync lstat mkdir open open open read readFile readdir realpath rename rm spawn stat unlink write writeFile',
    'The names it notes, none called here. The appends and the one question to the drive run in the watching thread, while the main one stands still.'
  ],
  'src/director/state-journal.ts': [
    'Atomics.wait readFile',
    'Start: the saved board and what changed since, two seconds at most for a held file. Saving them does not wait.'
  ],
  'src/director/state-saver.ts': [
    'exists exists readFile stat stat',
    'Start: the saved board. Saving it does not wait.'
  ],
  'src/director/terminal.ts': ['realpath', "The person opens a terminal: the shell's own file."],
  'src/director/window.ts': ['readFile', 'Start: where the window was.'],
  'src/main/windows/windows-process-table.ts': [
    'readFile',
    "Once: the app's own add-on for Windows."
  ],
  'process-host/src/native-executable-resolution.ts': [
    'access stat',
    'A program starts: its file is looked up.'
  ],
  'process-host/src/spawn-observer.ts': [
    'appendFile',
    'Only when a test asks for a list of starts.'
  ],
  'process-host/src/windows-cmd-shim-resolution.ts': [
    'readFile stat',
    'A program starts: what a .cmd file really runs.'
  ],
  'process-host/src/windows-path-executable.ts': [
    'lstat stat',
    'A program starts: its file is looked up.'
  ]
}

// process-host is a package: its folder is named differently in every checkout.
const short = (file: string) =>
  file.replace(/^.*(?=process-host\/src\/)/, '').replace(/^.*node_modules\//, '')
const names = [...Object.keys(fs), ...Object.keys(processes)].filter((n) => n.endsWith('Sync'))
const WAITS = new RegExp(`\\b(?:${names.join('|')}|Atomics\\.wait)\\b`, 'g')
function waiting(built: string) {
  const found: Record<string, string> = {}
  for (const part of built.split(/^ *\/\/ (?=\S+\.[cm]?[jt]sx?$)/m).slice(1)) {
    const [file, ...lines] = part.split('\n')
    const calls = lines.join('\n').match(WAITS)
    if (calls) {
      const all = calls.map((c) => c.replace(/Sync$/, ''))
      found[short(file)] = all.sort().join(' ')
    }
  }
  return found
}
async function built(
  entry: { entryPoints: string[] } | { stdin: { contents: string; sourcefile: string } }
) {
  const out = await build({
    ...entry,
    bundle: true,
    write: false,
    platform: 'node',
    target: 'node22',
    conditions: ['director-source'],
    external: ['electron'],
    format: 'cjs',
    logLevel: 'error'
  })
  return out.outputFiles[0].text
}

it('the main process has no call that waits, but for the named ones', async () => {
  const found = waiting(await built({ entryPoints: ['src/director/main.ts'] }))
  expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, [c]]) => [f, c])))
}, 30000)

it('sees a new one, however it is written', async () => {
  const see = async (contents: string) =>
    waiting(await built({ stdin: { contents, sourcefile: 'new.ts' } }))['new.ts']
  expect(await see("import { readFileSync as r } from 'node:fs'\nr('x')")).toBe('readFile')
  expect(await see("import * as f from 'node:fs'\nf.realpathSync.native('x')")).toBe('realpath')
  expect(await see("import f from 'fs'\n['x'].map(f.statSync)")).toBe('stat')
  expect(await see("const { execFileSync: e } = require('child_process')\ne('x')")).toBe('execFile')
  expect(await see('Atomics.wait(new Int32Array(4), 0, 0)')).toBe('Atomics.wait')
  expect(await see("import { readFile } from 'node:fs/promises'\nvoid readFile('x')")).toBe(
    undefined
  )
}, 30000)

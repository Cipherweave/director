// Windows with Ubuntu on a new machine: the installed app finds the Claude in Ubuntu, opens a chat
// there and saves its reply. The Claude is the scripted stand-in; no account is used.
// Run after clean-package.mjs build, with the stand-in already installed in Ubuntu.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { evidence, install } from './clean-package.mjs'
import { checkHelpers, packageProcessesGone } from './clean-helpers.mjs'
import { removeAtExit } from './test-folder.mjs'

assert.equal(process.platform, 'win32', 'This check is for Windows with Ubuntu')
mkdirSync(evidence, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'du-'))
removeAtExit(work)
const home = join(work, 'home')
const local = join(home, 'local')
for (const folder of [local, join(home, 'roaming')]) {
  mkdirSync(folder, { recursive: true })
}
const env = {
  ...process.env,
  USERPROFILE: home,
  HOME: home,
  LOCALAPPDATA: local,
  APPDATA: join(home, 'roaming'),
  ELECTRON_NO_ATTACH_CONSOLE: '1'
}
// The workflow sets this for every job. With it a Windows app keeps its data in a new check folder,
// and its debugging port is not found: run as the person would, in this runner's throwaway profile.
delete env.DIRECTOR_BACKGROUND_LAUNCH
const lines = []
const note = (text) => {
  console.log(text)
  lines.push(text)
  writeFileSync(join(evidence, 'ubuntu-check.log'), `${lines.join('\n')}\n`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, name, timeout = 60000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await test()
    if (value) {
      return value
    }
    await wait(250)
  }
  throw new Error(`Timed out: ${name}`)
}
const inUbuntu = (command) => {
  // Without --exec the default shell of Ubuntu reads the command first and fills in $# and ${...} itself.
  const result = spawnSync('wsl.exe', ['-d', 'Ubuntu', '--exec', 'sh', '-lc', command], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true
  })
  assert.equal(result.status, 0, `Ubuntu: ${command}: ${result.stderr}`)
  return result.stdout.trim()
}

let child, browser, page
const cmd = (action, fields = {}) =>
  page.evaluate((c) => window.director.command(c), { action, ...fields })
const state = () => cmd('view')
const root = async () => (await state()).board.nodes[0]
const picture = async (name) =>
  page.screenshot({ path: join(evidence, `${name}.png`), timeout: 15000 }).catch(() => {})
try {
  inUbuntu('command -v claude')
  const folder = inUbuntu('mkdir -p "$HOME/everyday-notes" && echo "$HOME/everyday-notes"')
  const exe = install(env)
  const data = join(local, 'Director/data')
  const output = openSync(join(evidence, 'ubuntu-app.log'), 'a')
  child = spawn(exe, ['--disable-gpu', '--remote-debugging-port=0'], { env, stdio: ['ignore', output, output] })
  closeSync(output)
  const portFile = join(data, 'director/DevToolsActivePort')
  const address = await until(async () => {
    if (child.exitCode !== null) {
      throw new Error(`App exited: ${child.exitCode}`)
    }
    if (!existsSync(portFile)) {
      return undefined
    }
    const port = readFileSync(portFile, 'utf8').split('\n')[0]
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
      return (await answer.json()).webSocketDebuggerUrl
    } catch {
      return undefined
    }
  }, 'debugging endpoint', 90000)
  browser = await chromium.connectOverCDP(address)
  page = browser.contexts()[0].pages()[0]
  await until(() => page.locator('main').count(), 'first page')
  await until(async () => (await state()).wsl && (await state()).available.length, 'Ubuntu and its Claude found', 120000)
  assert((await state()).ubuntu, 'Ubuntu is installed')
  note('PASS a first start on Windows with Ubuntu chooses Ubuntu and finds its Claude')
  await picture('ubuntu-first-start')
  const box = page.getByRole('textbox', { name: 'Folder path' })
  await box.waitFor({ timeout: 60000 })
  await box.fill(folder)
  await box.press('Enter')
  await until(async () => (await root())?.ready, 'chat ready in Ubuntu', 120000)
  await cmd('send', { id: (await root()).id, text: 'Keep this demo conversation.' })
  await until(
    async () => (await root()).messages.some((m) => m.from !== 'You' && m.text.includes('DIRECTOR_DEMO_OK')),
    'reply saved in Director chat',
    90000
  )
  note('PASS a chat in Ubuntu is ready and its reply is saved')
  await picture('ubuntu-reply')
  await checkHelpers({
    page,
    cmd,
    state,
    root,
    until,
    note,
    received: (number) => inUbuntu(`test ! -f "$HOME/demo-task-${number}" || echo received`),
    release: (number) => inUbuntu(`touch "$HOME/demo-report-${number}"`)
  })
  await page.evaluate(() =>
    setTimeout(() => window.director.command({ action: 'window', text: 'close' }), 50)
  )
  await until(
    () => child.exitCode !== null && packageProcessesGone(exe),
    'clean helpers: all Windows app programs exit after closing'
  )
  const recorded = inUbuntu('set -- "$HOME"/demo-process-*; echo "$#"')
  assert(Number(recorded) >= 4, 'clean helpers: Ubuntu stand-in process records missing')
  const ubuntuPrograms = 'for marker in "$HOME"/demo-process-*; do ' +
    'kill -0 "${marker##*-}" 2>/dev/null && { echo live; exit; }; done; echo gone'
  await until(
    () => inUbuntu(ubuntuPrograms) === 'gone',
    'clean helpers: all Ubuntu stand-in programs exit after closing'
  )
  note('PASS clean helpers: the Windows app and all Ubuntu stand-in programs exited after closing')
} catch (error) {
  note(`FAIL ${error.stack}`)
  if (page) {
    const last = await state().catch(() => undefined)
    writeFileSync(join(evidence, 'ubuntu-state.json'), JSON.stringify(last ?? null, null, 1))
    await picture('ubuntu-failure')
  }
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  if (child && child.exitCode === null) {
    child.kill()
  }
}

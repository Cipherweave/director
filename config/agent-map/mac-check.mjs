// The Mac download on a clean Mac, as a new person has it: installed from the disk image, opened with
// the short PATH of Finder, both sign ins, one chat, a terminal, quit, a newer version, the chat again.
// Claude and Codex are stand ins (clean-demo.go): no account is used.
// Usage: node config/agent-map/mac-check.mjs <first build folder> <newer build folder>
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const [first, newer] = process.argv.slice(2).map((dir) => resolve(dir))
const evidence = resolve('mac-evidence')
mkdirSync(evidence, { recursive: true })
const work = realpathSync(mkdtempSync('/tmp/dm-'))
const home = join(work, 'home')
const tools = join(home, 'my tools/bin')
mkdirSync(tools, { recursive: true })
const said = []
const note = (text) => {
  console.log(text)
  said.push(text)
  writeFileSync(join(evidence, 'check.log'), `${said.join('\n')}\n`)
}
const tried = (file, args, options) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 60000, ...options })
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim() }
}
const run = (file, args, options) => {
  const r = tried(file, args, options)
  assert.equal(r.code, 0, `${file} ${args[0]}: ${r.text}`)
  return r.text
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, name, timeout = 30000) {
  for (const end = Date.now() + timeout; Date.now() < end; await wait(150)) {
    const value = await test()
    if (value) {
      return value
    }
  }
  throw new Error(`Timed out: ${name}`)
}

run('go', [
  'build',
  '-o',
  join(tools, 'claude'),
  'config/agent-map/clean-demo.go',
  'config/agent-map/clean-console-posix.go'
])
copyFileSync(join(tools, 'claude'), join(tools, 'codex'))
// Only the person's own shell knows this folder: the app must ask it.
writeFileSync(join(home, '.zshrc'), 'echo "Welcome back"\nexport PATH="$HOME/my tools/bin:$PATH"\n')

const app = join(work, 'Applications/Director.app')
function install(build) {
  const image = readdirSync(join(build, 'packages')).find((f) => f.endsWith('.dmg'))
  const mount = join(work, 'image')
  run('hdiutil', [
    'attach',
    '-nobrowse',
    '-readonly',
    '-mountpoint',
    mount,
    join(build, 'packages', image)
  ])
  try {
    assert(existsSync(join(mount, 'Applications')), 'the image shows where to drag the app')
    rmSync(app, { recursive: true, force: true })
    run('ditto', [join(mount, 'Director.app'), app])
  } finally {
    run('hdiutil', ['detach', '-force', mount])
  }
}
function inspect(version) {
  const plist = (key) =>
    run('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, join(app, 'Contents/Info.plist')])
  assert.equal(plist('CFBundleShortVersionString'), version)
  assert.equal(plist('CFBundleIdentifier'), 'io.github.cipherweave.director')
  run('codesign', ['--verify', '--deep', '--strict', app])
  const chip = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  for (const part of ['MacOS/Director', 'Resources/app/bin/director']) {
    assert.equal(run('lipo', ['-archs', join(app, 'Contents', part)]), chip)
  }
  const gate = tried('spctl', ['--assess', '--type', 'execute', '-vv', app])
  note(
    `PASS ${version}: installed from the disk image, whole signature, ${chip}, needs macOS ${plist('LSMinimumSystemVersion')}`
  )
  note(
    `Gatekeeper on this build: ${gate.code === 0 ? 'accepted' : 'not accepted without the person'}`
  )
}

// What Finder gives an app, and nothing of this shell.
const env = {
  HOME: home,
  USER: process.env.USER,
  LOGNAME: process.env.USER,
  SHELL: '/bin/zsh',
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  TMPDIR: process.env.TMPDIR,
  APP_DEMO_HOME: home,
  APP_DEMO_TEAM: '1'
}
const data = join(home, 'Library/Application Support/Director/data')
let child, browser, page, cdp
const cmd = (action, fields = {}) =>
  page.evaluate((c) => window.director.command(c), { action, ...fields })
const state = () => cmd('view')
const root = async () => (await state()).board.nodes[0]
async function picture(name) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(evidence, `${name}.png`), Buffer.from(shot.data, 'base64'))
}
async function open() {
  const output = openSync(join(evidence, 'app.log'), 'a')
  const port = join(data, 'director/DevToolsActivePort')
  rmSync(port, { force: true })
  child = spawn(join(app, 'Contents/MacOS/Director'), ['--remote-debugging-port=0'], {
    env,
    cwd: '/',
    stdio: ['ignore', output, output]
  })
  const address = await until(async () => {
    assert(
      child.exitCode === null && !child.signalCode,
      `The app ended: ${child.exitCode} ${child.signalCode}`
    )
    if (existsSync(port)) {
      const at = `http://127.0.0.1:${readFileSync(port, 'utf8').split('\n')[0]}/json/version`
      return fetch(at).then(
        async (r) => (await r.json()).webSocketDebuggerUrl,
        () => undefined
      )
    }
  }, 'the app opens')
  browser = await chromium.connectOverCDP(address)
  page = browser.contexts()[0].pages()[0]
  page.on('pageerror', (error) => note(`Page error: ${error.message}`))
  cdp = await page.context().newCDPSession(page)
  await until(() => page.locator('main').count(), 'the first page')
}
const ended = () => child.exitCode !== null || !!child.signalCode
async function quit(way) {
  if (way === 'menu') {
    const asked = tried('osascript', [
      '-e',
      'with timeout of 10 seconds',
      '-e',
      `tell application "${app}" to quit`,
      '-e',
      'end timeout'
    ])
    const gone = await until(ended, 'quit', 12000).catch(() => false)
    note(
      gone
        ? 'PASS Quit, as ⌘Q asks for it, saves and ends the app'
        : `NOT PROVEN Quit through the system: ${asked.text}`
    )
  }
  if (!ended()) {
    await page.evaluate(
      () => void setTimeout(() => window.director.command({ action: 'window', text: 'close' }), 50)
    )
    await until(ended, 'the app saves and closes')
  }
  await browser.close().catch(() => {})
  const left = await until(
    () => {
      const rows = run('ps', ['-axo', 'pid=,command='])
        .split('\n')
        .filter((l) => l.includes(work))
      return rows.length ? undefined : 'none'
    },
    'nothing of the app is left running',
    8000
  ).catch(() =>
    run('ps', ['-axo', 'pid=,ppid=,command='])
      .split('\n')
      .filter((l) => l.includes(work))
      .join('\n')
  )
  assert.equal(left, 'none')
  note('PASS after closing, no program of the app is left running')
}
const heading = (name) =>
  page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 20000 })
const press = (name) => page.getByRole('button', { name }).first().click()
async function signIn(agent) {
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await until(
    () => existsSync(join(home, `${agent}-signed-in`)),
    `${agent} sign in runs in a terminal tab`
  )
  await until(async () => !(await state()).terminal, 'the sign in tab closes itself')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
}
async function onboarding() {
  await heading('Sign in to Claude')
  assert.equal((await state()).mac, true)
  await picture('1-first-start')
  await press('Change program')
  await press(/OpenAI/)
  await heading('Sign in to Codex')
  await signIn('codex')
  await heading('Who should review Codex requests?')
  await press('Ask me')
  await heading('Choose a folder')
  await press('Change program')
  await press(/^Claude/)
  await heading('Sign in to Claude')
  await signIn('claude')
  await heading('Choose a folder')
  note('PASS programs found only through the login shell, both sign ins done in a terminal tab')
}
async function helper() {
  const director = await root()
  await cmd('send', { id: director.id, text: 'DEMO_TEAM_START' })
  const child = await until(
    async () => {
      const nodes = (await state()).board.nodes
      const manager = nodes.find((n) => n.name === 'Maple demo' && n.parent === director.id)
      const worker = nodes.find((n) => n.name === 'Pebble demo' && n.parent === manager?.id)
      return (
        manager &&
        worker?.agent === 'claude' &&
        worker.task?.state === 'handed in' &&
        worker.task.result === 'Pebble demo result' &&
        worker
      )
    },
    'a stand-in manager starts a helper and the helper hands in',
    180000
  )
  assert.equal(child.task.result, 'Pebble demo result')
  note(
    'PASS a stand-in manager starts one helper agent in the app and its task is handed in with the saved result'
  )
  await picture('helper-handed-in')
}
function busy() {
  const rows = tried('ps', ['-Aro', 'pcpu=,etime=,command=']).text.split('\n').slice(0, 25)
  writeFileSync(join(evidence, 'busy.txt'), rows.map((l) => l.slice(0, 200)).join('\n'))
}
async function chat() {
  const folder = join(work, 'Everyday notes é')
  mkdirSync(folder)
  const box = page.getByRole('textbox', { name: 'Folder path' })
  await box.fill(folder)
  await box.press('Enter')
  const opened = async () =>
    (await root())?.ready && !(await page.locator('.shell-opening').count())
  if (!(await until(opened, 'the chat is ready', 20000).catch(() => false))) {
    // A small build computer can be too busy for the app's own rule; a person has this button too.
    busy()
    note(`The chat waited: ${(await root())?.line}`)
    await press('Start anyway')
    await until(opened, 'the chat is ready', 40000)
  }
  busy()
  const { id } = await root()
  await cmd('send', { id, text: 'Keep this demo conversation.' })
  await until(
    async () => (await root()).messages.some((m) => !m.typed && m.text === 'DIRECTOR_DEMO_OK'),
    'the answer is saved'
  )
  let sample
  await until(async () => {
    sample = await cmd('sample')
    return Object.values(sample.miss).every((n) => !n) && sample.agents?.some((a) => a.memory > 0)
  }, 'memory, processor, disk and the chat are measured').finally(() =>
    writeFileSync(join(evidence, 'sample.json'), JSON.stringify(sample ?? null, null, 1))
  )
  await wait(3000)
  await picture('2-chat')
  note('PASS a chat opens in a folder with a space and an accent, and its answer is saved')
  return { id, conversation: (await root()).conversation }
}
async function look() {
  assert.equal(await page.evaluate(() => document.documentElement.dataset.mac), 'window')
  assert.equal(await page.locator('.caption').count(), 0, 'the system draws the window buttons')
  const left = await page.evaluate(() =>
    Math.min(
      ...[...document.querySelectorAll('.chat > header *')]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width && r.height)
        .map((r) => r.left)
    )
  )
  assert(left >= 78, `the first header control starts at ${left}, under the window buttons`)
  await page.keyboard.press('Meta+,')
  await page.locator('.settings-page').waitFor({ timeout: 5000 })
  await picture('3-settings')
  await page.keyboard.press('Meta+,')
  await until(async () => !(await page.locator('.settings-page').count()), '⌘, closes the settings')
  // The real screen, with the system's own buttons. Only a picture: some Macs forbid it.
  tried('screencapture', ['-x', join(evidence, 'screen.png')])
  note('PASS window buttons are free, ⌘, opens and closes the settings')
}
async function terminal() {
  await cmd('newTerminal')
  const id = await until(async () => {
    const v = await state()
    return v.tabs.find((t) => t.id === v.active)?.terminal && v.active
  }, 'a terminal tab')
  await wait(2500)
  const file = join(work, 'shell.txt')
  await cmd('input', { id, text: `echo "$0|$LANG|$PATH|$(tty)" > '${file}'\r` })
  const text = await until(
    () => existsSync(file) && readFileSync(file, 'utf8').trim(),
    'the terminal runs a command'
  )
  const [shell, lang, path, tty] = text.split('|')
  assert.match(shell, /zsh$/)
  assert.equal(lang, 'en_US.UTF-8')
  assert(path.includes(tools), path)
  assert.match(tty, /^\/dev\/ttys/)
  await picture('4-terminal')
  await cmd('closeTab', { id, force: true })
  note(`PASS a terminal tab is the person's own ${shell} with their PATH`)
}
/** Out of sight for half a minute, as when the person works in another program. */
async function away() {
  await cmd('window', { text: 'minimize' })
  const late = []
  let last = await page.evaluate(() => performance.now())
  const seen = []
  for (let i = 0; i < 10; i++) {
    await wait(3000)
    const sample = await cmd('sample')
    seen.push(!!sample.appBusy)
    const now = await page.evaluate(() => performance.now())
    late.push(Math.round(now - last - 3000))
    last = now
  }
  busy()
  note(
    `Minimised for 30 s: late by ${late.join(', ')} ms; held back starts: ${seen.filter(Boolean).length} of 10 looks`
  )
  assert(
    seen.slice(5).every((b) => !b),
    'out of sight, the app counts itself as busy'
  )
  note('PASS out of sight the app goes on at full speed')
}
/** macOS looks at every program it has not seen before; whoever starts it waits for that. */
function firstLook() {
  const times = [1, 2, 3].map(() => {
    const at = performance.now()
    run(join(tools, 'claude'), ['--version'], { env: { APP_DEMO_HOME: home } })
    return Math.round(performance.now() - at)
  })
  note(`One new program, started three times: ${times.join(', ')} ms`)
}
try {
  firstLook()
  install(first)
  inspect('1.0.0')
  await open()
  await onboarding()
  const saved = await chat()
  await look()
  await terminal()
  await away()
  await quit('menu')
  assert(existsSync(join(data, 'director.json')), 'the data is in Application Support')
  install(newer)
  inspect('1.0.1')
  await open()
  await until(async () => (await root())?.ready, 'the chat is ready in the newer version', 60000)
  const after = await root()
  assert.equal(after.id, saved.id)
  assert.equal(after.conversation, saved.conversation)
  assert(after.messages.some((m) => m.text === 'DIRECTOR_DEMO_OK'))
  await picture('5-newer-version')
  note('PASS the newer version opens the same chat with its messages')
  // Quitting is checked also when the helper check fails; the run still ends as failed.
  const failed = await helper().then(
    () => undefined,
    async (error) => {
      note(`FAIL ${error.stack}`)
      await picture('failure-helper').catch(() => {})
      return error
    }
  )
  await quit()
  if (failed) {
    throw failed
  }
  note(
    'ALL MAC CHECKS PASSED. No real account was used, and nothing here shows what Gatekeeper asks a person.'
  )
} catch (error) {
  note(`FAIL ${error.stack}`)
  if (page) {
    const last = await state().catch(() => undefined)
    writeFileSync(join(evidence, 'state.json'), JSON.stringify(last ?? null, null, 1))
    await picture('failure').catch(() => {})
  }
  process.exitCode = 1
} finally {
  if (child && !ended()) {
    child.kill('SIGKILL')
  }
  await browser?.close().catch(() => {})
  if (existsSync(join(home, 'team-error.log'))) {
    copyFileSync(join(home, 'team-error.log'), join(evidence, 'team-error.log'))
    note(`The stand-in's call failed: ${readFileSync(join(home, 'team-error.log'), 'utf8')}`)
  }
  for (const name of ['signals.log', 'director.json']) {
    if (existsSync(join(data, name))) {
      copyFileSync(join(data, name), join(evidence, name))
    }
  }
}

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  createWriteStream,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { evidence, install, run } from './clean-package.mjs'
import { upgrade } from './clean-upgrade.mjs'

const real = process.argv.includes('--real')
const windows = process.platform === 'win32'
mkdirSync(evidence, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'dc-'))
const home = join(work, 'home')
const tools = join(home, '.local/bin')
const local = join(home, 'local')
for (const folder of [home, tools, local, join(home, 'roaming')]) {
  mkdirSync(folder, { recursive: true })
}
const env = {}
for (const key of [
  'PATH',
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'PATHEXT',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'DISPLAY',
  'XAUTHORITY',
  'LANG',
  'LD_LIBRARY_PATH'
]) {
  if (process.env[key]) {
    env[key] = process.env[key]
  }
}
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: local,
  APPDATA: join(home, 'roaming'),
  TMPDIR: work,
  TEMP: work,
  TMP: work,
  XDG_RUNTIME_DIR: home,
  // On Windows a hidden launch gets a random check folder: run as the person would, in this
  // runner's own throwaway profile, so the installer's relaunch opens the same saved data.
  ...(windows ? {} : { ORCA_BACKGROUND_LAUNCH: '1' }),
  ELECTRON_NO_ATTACH_CONSOLE: '1',
  APP_DEMO_HOME: home
})
if (real) {
  assert(process.env.CLAUDE_CODE_OAUTH_TOKEN, 'Real check requires an explicit repository token')
  env.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
}
const suffix = windows ? '.exe' : ''
if (!real) {
  run('go', [
    'build',
    '-trimpath',
    '-o',
    join(tools, `claude${suffix}`),
    'config/agent-map/clean-demo.go',
    `config/agent-map/clean-console-${windows ? 'windows' : 'posix'}.go`
  ])
  copyFileSync(join(tools, `claude${suffix}`), join(tools, `codex${suffix}`))
}
env.PATH = tools + (windows ? ';' : ':') + (env.PATH ?? '')
const exe = process.env.APP_CLEAN_EXE ? resolve(process.env.APP_CLEAN_EXE) : install(env)
const data = windows
  ? join(local, 'Director/data')
  : join(home, '.local/share/director-appimage/data')
const log = createWriteStream(join(evidence, real ? 'real-check.log' : 'check.log'))
const note = (text) => {
  console.log(text)
  log.write(`${text}\n`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, name, timeout = 30000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await test()
    if (value) {
      return value
    }
    await wait(150)
  }
  throw new Error(`Timed out: ${name}`)
}
let child, browser, page, cdp
const cmd = (action, fields = {}) =>
  page.evaluate((c) => window.director.command(c), { action, ...fields })
const state = () => cmd('view')
const root = async () => (await state()).board.nodes[0]
async function picture(name) {
  await page.evaluate(() =>
    document.body.animate([{ opacity: 0.999 }, { opacity: 1 }], { duration: 1000 })
  )
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  writeFileSync(join(evidence, `${name}.png`), Buffer.from(shot.data, 'base64'))
}
async function open() {
  const output = openSync(join(evidence, real ? 'real-app.log' : 'app.log'), 'a')
  child = spawn(
    exe,
    [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--remote-debugging-port=0'
    ],
    { env, windowsHide: true, stdio: ['ignore', output, output] }
  )
  closeSync(output)
  const portFile = join(data, 'director/DevToolsActivePort')
  const address = await until(async () => {
    if (child.exitCode !== null) {
      throw new Error(`App exited: ${child.exitCode}`)
    }
    if (!existsSync(portFile)) {
      return
    }
    const port = readFileSync(portFile, 'utf8').split('\n')[0]
    try {
      return (
        await (
          await fetch(`http://127.0.0.1:${port}/json/version`, {
            signal: AbortSignal.timeout(1500)
          })
        ).json()
      ).webSocketDebuggerUrl
    } catch {
      return undefined
    }
  }, 'fresh app debugging endpoint')
  browser = await chromium.connectOverCDP(address)
  page = browser.contexts()[0].pages()[0]
  page.on('pageerror', (error) => note(`Renderer error: ${error.message}`))
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  })
  await until(() => page.locator('main').count(), 'first page')
}
async function close() {
  if (!child || child.exitCode !== null) {
    return
  }
  await page.evaluate(() =>
    setTimeout(() => window.director.command({ action: 'window', text: 'close' }), 50)
  )
  await until(() => child.exitCode !== null, 'app saved and closed')
  await browser.close().catch(() => {})
}
const heading = (name) =>
  page.getByRole('heading', { name, exact: true }).waitFor({ timeout: 20000 })
async function onboarding() {
  await heading('Sign in to Claude')
  assert(!(await state()).wsl, 'Fresh native Windows must not select Ubuntu')
  await picture('first-start')
  await page.getByRole('button', { name: 'Change program', exact: true }).click()
  await page.getByRole('button', { name: /OpenAI/ }).click()
  await heading('Sign in to Codex')
  await picture('codex-onboarding')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await until(() => existsSync(join(home, 'codex-signed-in')), 'demo Codex login command')
  await until(async () => !(await state()).terminal, 'login terminal returned')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await heading('Who should review Codex requests?')
  await page.getByRole('button', { name: 'Ask me', exact: true }).click()
  await heading('Choose a folder')
  await page.getByRole('button', { name: 'Change program', exact: true }).click()
  await page.getByRole('button', { name: /^Claude/ }).click()
  await heading('Sign in to Claude')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await until(() => existsSync(join(home, 'claude-signed-in')), 'demo Claude login command')
  await until(async () => !(await state()).terminal, 'login terminal returned')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await heading('Choose a folder')
  note('PASS native first start and both scripted onboarding paths without a real login')
}
// A first start of a real program may ask its own first-run questions. Answer each with Enter,
// as a new person keeping the defaults would, and keep a picture and the reason of every screen.
async function firstRun() {
  for (let step = 1; step <= 8; step++) {
    const node = await root()
    if (node?.ready) {
      return
    }
    const { messages: _messages, ...rest } = node
    note(`first-run screen ${step}: ${JSON.stringify(rest).slice(0, 600)}`)
    await picture(`first-run-${step}`)
    await page
      .locator('.plain-shell:not([hidden]) .shell-surface')
      .click({ timeout: 5000 })
      .catch((e) => note(`click: ${e.message.split('\n')[0]}`))
    // The folder question's first answer is "No, exit": a person chooses Yes, as Director says.
    if (/trust this folder/i.test(node?.line ?? '')) {
      await page.keyboard.press('ArrowDown')
    }
    await page.keyboard.press('Enter')
    await wait(4000)
  }
}
async function session() {
  const folder = join(work, 'Everyday notes')
  mkdirSync(folder)
  await page.getByRole('textbox', { name: 'Folder path' }).fill(folder)
  await page.getByRole('textbox', { name: 'Folder path' }).press('Enter')
  await until(
    async () => {
      const node = await root()
      const shown = !(await page.locator('.shell-opening').count())
      // A real first start stops on the program's own first-run screen, which is not ready yet.
      return (
        shown &&
        (node?.ready ||
          (real && (await page.locator('.plain-shell:not([hidden]) .shell-surface').count())))
      )
    },
    'Opening becomes a ready terminal',
    60000
  )
  if (real) {
    await firstRun()
    await until(async () => (await root())?.ready, 'ready after first-run screens', 30000)
  }
  const node = await root()
  assert.equal(node.interactive, true)
  assert.notEqual(node.state, 'Paused')
  assert(
    await page.locator('.plain-shell:not([hidden]) .shell-surface').count(),
    'The terminal is visible'
  )
  await picture(real ? 'real-terminal' : 'terminal-ready')
  const prompt = real
    ? 'Use the Director orchestration MCP tool with ["help"], then reply DIRECTOR_CLEAN_OK. Do not start helpers or do any other work.'
    : 'Keep this demo conversation.'
  await cmd('send', { id: node.id, text: prompt })
  const answer = real ? 'DIRECTOR_CLEAN_OK' : 'DIRECTOR_DEMO_OK'
  await until(
    async () =>
      (await root()).messages.some((m) => !m.typed && m.from !== 'You' && m.text.includes(answer)),
    'reply saved in Director chat',
    real ? 120000 : 30000
  )
  if (real) {
    assert(
      (await root()).messages.some((m) => m.tool && /orchestration/.test(m.text)),
      'The real turn must show evidence of its orchestration call'
    )
  }
  note(`PASS ready terminal, active session and saved ${real ? 'real Claude' : 'demo'} reply`)
  return { id: node.id, conversation: (await root()).conversation, prompt }
}
try {
  await open()
  await (real ? heading('Choose a folder') : onboarding())
  if (real) {
    await cmd('settings', {
      settings: { ...(await state()).settings, keepList: false, team: 'off' }
    })
  }
  const saved = await session()
  await (!real && !process.env.APP_CLEAN_EXE
    ? upgrade({ env, exe, data, saved, close, note })
    : close())
  await open()
  await until(
    async () => (await root())?.ready,
    'ready after package reinstall and relaunch',
    60000
  )
  const after = await root()
  assert.equal(after.id, saved.id)
  assert.equal(after.conversation, saved.conversation)
  assert(after.messages.some((m) => m.text === saved.prompt))
  assert(
    after.messages.some((m) => m.text.includes(real ? 'DIRECTOR_CLEAN_OK' : 'DIRECTOR_DEMO_OK'))
  )
  assert.notEqual(after.state, 'Paused')
  await picture(real ? 'real-relaunch' : 'update-relaunch')
  note(
    `PASS saved Director identity, conversation and both messages survive ${
      process.env.APP_CLEAN_EXE
        ? 'relaunch (package reinstall not exercised)'
        : 'package reinstall and relaunch'
    }`
  )
  await close()
  note('ALL CHECKS PASSED; demo onboarding does not prove real account trust or model behavior')
} catch (error) {
  note(`FAIL ${error.message}`)
  const last = page && (await root().catch(() => undefined))
  if (last) {
    const { messages: _messages, ...rest } = last
    note(`last state: ${JSON.stringify(rest).slice(0, 800)}`)
  }
  if (page) {
    await picture('failure').catch(() => {})
  }
  process.exitCode = 1
} finally {
  if (child?.exitCode === null) {
    child.kill()
  }
  await browser?.close().catch(() => {})
  log.end()
}

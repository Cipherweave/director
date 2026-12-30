import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { evidence, install, run } from './clean-package.mjs'
import { upgrade } from './clean-upgrade.mjs'
import { checkHelpers, demoPids, demoProcessGone, helperSignals, packageProcessesGone } from './clean-helpers.mjs'
import { goEnv } from './go.mjs'
import { removeAtExit } from './test-folder.mjs'

const real = process.argv.includes('--real')
const windows = process.platform === 'win32'
const packaged = process.env.APP_CLEAN_EXE
const helpersOnly = process.argv.includes('--helpers-only')
assert(!helpersOnly || (packaged && !real), '--helpers-only requires a packaged copy and the stand-in')
const hiddenWindows = windows && Boolean(packaged)
const check = `director-check=${randomUUID().replaceAll('-', '')}`
if (hiddenWindows) {
  const installed = realpathSync.native(process.env.LOCALAPPDATA)
  const exe = realpathSync.native(resolve(packaged))
  assert(!exe.toLowerCase().startsWith(join(installed, 'Director').toLowerCase() + '\\'),
    'Use a separate packaged copy for a hidden Windows check')
}
mkdirSync(evidence, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'dc-'))
removeAtExit(work)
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
  ...(!windows || hiddenWindows ? { DIRECTOR_BACKGROUND_LAUNCH: '1' } : {}),
  ELECTRON_NO_ATTACH_CONSOLE: '1',
  APP_DEMO_HOME: home
})
if (real) {
  assert(process.env.CLAUDE_CODE_OAUTH_TOKEN, 'Real check requires an explicit repository token')
  env.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
}
const suffix = windows ? '.exe' : ''
// The real team check gives helpers to a scripted Codex stand-in, so only the manager is real.
const team = real && process.platform === 'linux'
if (!real || team) {
  run(
    'go',
    [
      'build',
      '-trimpath',
      '-o',
      join(tools, `claude${suffix}`),
      'config/agent-map/clean-demo.go',
      `config/agent-map/clean-console-${windows ? 'windows' : 'posix'}.go`
    ],
    { env: { ...process.env, ...goEnv() } }
  )
  copyFileSync(join(tools, `claude${suffix}`), join(tools, `codex${suffix}`))
  if (real) {
    // The real Claude stays the one found on PATH; only the stand-in Codex is kept.
    rmSync(join(tools, `claude${suffix}`))
    writeFileSync(join(home, 'codex-signed-in'), 'demo only')
  }
}
env.PATH = tools + (windows ? ';' : ':') + (env.PATH ?? '')
const exe = packaged ? realpathSync.native(resolve(packaged)) : install(env)
const data = windows
  ? join(local, 'Director/data', hiddenWindows ? check : '')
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
      '--remote-debugging-port=0',
      ...(hiddenWindows ? [`--${check}`] : [])
    ],
    { env, windowsHide: true, stdio: ['ignore', output, output] }
  )
  closeSync(output)
  await attach()
}
async function attach() {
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
// One real manager is given a section of ten small open items: it must start helpers by
// itself. Helpers are the scripted Codex stand-in; the app is closed soon after, so the manager
// takes at most two real turns.
async function teamCheck() {
  await cmd('settings', {
    settings: { ...(await state()).settings, team: 'automatic', helper: { agent: 'codex' } }
  })
  const director = await root()
  const adds = Array.from({ length: 10 }, (_, i) =>
    JSON.stringify(['checklist', '--area', 'Clean test', '--add', `Write note ${i + 1}`])
  ).join(', ')
  await cmd('send', {
    id: director.id,
    text: `Use the Director orchestration MCP tool for each of these calls, in order: ${adds}, then ["manager-start", "--name", "Clean test", "--spec", "Finish the ten open items in your Clean test section."]. Do nothing else, then reply DIRECTOR_TEAM_OK.`
  })
  const nodes = async () => (await state()).board.nodes
  let seen
  try {
    seen = await until(
      async () => {
        const all = await nodes()
        const manager = all.find((n) => n.name === 'Clean test')
        const helpers = manager && all.filter((n) => n.parent === manager.id)
        return helpers?.length ? { manager, helpers } : undefined
      },
      'the manager starts helpers by itself',
      240000
    )
  } finally {
    const all = await nodes()
    note(
      `team: ${JSON.stringify(
        all.map((n) => [
          n.name,
          n.parent ? all.find((p) => p.id === n.parent)?.name : null,
          n.agent,
          n.state
        ])
      )}`
    )
    const manager = all.find((n) => n.name === 'Clean test')
    if (manager) {
      const turns = manager.messages.filter((m) => m.from !== manager.name && !m.tool).length
      note(`manager messages received: ${turns}`)
      const steps = manager.messages.filter((m) => m.tool).map((m) => m.command ?? m.text)
      note(`manager tool steps: ${JSON.stringify(steps.slice(0, 30))}`)
      const said = manager.messages.filter((m) => !m.tool && m.from === manager.name)
      note(`manager said: ${JSON.stringify(said.map((m) => m.text.slice(0, 400)).slice(-3))}`)
      if (manager.transcript?.path && existsSync(manager.transcript.path)) {
        copyFileSync(manager.transcript.path, join(evidence, 'manager-transcript.jsonl'))
      }
      await picture('team')
    }
  }
  note(
    `PASS a real Claude manager started ${seen.helpers.length} helper(s) by itself for ten open items`
  )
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
    const tools = (await root()).messages.filter((m) => m.tool)
    note(`tool steps: ${JSON.stringify(tools.map((m) => [m.text, m.command]).slice(0, 5))}`)
    // The step text is Director's plain words; the raw call keeps the tool's own name.
    assert(
      tools.some((m) => /orchestration|director_session/i.test(`${m.text} ${m.command ?? ''}`)),
      'The real turn must show evidence of its orchestration call'
    )
  }
  note(`PASS ready terminal, active session and saved ${real ? 'real Claude' : 'demo'} reply`)
  return { id: node.id, conversation: (await root()).conversation, prompt }
}
// The window's own process ends, as it does when it runs out of memory. The agents are programs of
// their own and go on; the window comes back by itself, with the words that were not sent yet.
async function collapse(saved) {
  const chat = () => page.getByRole('button', { name: 'Chat', exact: true }).click()
  const words = 'Half a sentence that nobody sent'
  await chat()
  const box = () => page.getByRole('textbox', { name: /^Message / })
  await box().fill(words)
  const programs = () =>
    windows
      ? []
      : readdirSync('/proc').filter((pid) => {
          try {
            return /^\d+$/.test(pid) && realpathSync(`/proc/${pid}/exe`).startsWith(tools)
          } catch {
            return false
          }
        })
  const before = programs()
  assert(windows || before.length, 'The agent runs')
  // Once right after the other: the second one must not leave the window empty.
  for (let time = 1; time <= 3; time++) {
    const gone = new Promise((done) => page.once('crash', done))
    if (time < 3) {
      void cdp.send('Page.crash').catch(() => {})
    } else {
      // The third time it grows without end, as fast as it once did: the app itself ends it in time.
      // Its first minute shows its usual size.
      await wait(66000)
      await page.evaluate(() => {
        window.grown = []
        setInterval(() => window.grown.push(new Uint8Array(100 * 1024 * 1024).fill(1)), 1000)
      })
    }
    await gone
    await browser.close().catch(() => {})
    await until(async () => {
      try {
        await attach()
        return (await root())?.id === saved.id
      } catch {
        await browser?.close().catch(() => {})
        return false
      }
    }, `the window comes back after collapse ${time}`)
  }
  assert.deepEqual(programs(), before)
  assert.equal(child.exitCode, null)
  assert.equal((await root()).conversation, saved.conversation)
  if (!(await box().count())) {
    await chat()
  }
  assert.equal(await box().inputValue(), words)
  const lines = readFileSync(join(data, 'signals.log'), 'utf8').split('\n')
  const again = lines.filter((line) => line.includes('window loaded again'))
  assert.equal(again.length, 1, 'one line, and only for the window that grew')
  assert.equal(lines.filter((line) => line.includes('trouble: window process')).length, 2)
  note(again[0])
  await picture('after-collapse')
  await box().fill('')
  const answers = async () =>
    (await root()).messages.filter((m) => m.from !== 'You' && m.text.includes('DEMO_OK')).length
  const had = await answers()
  await cmd('send', { id: saved.id, text: 'Are you still there?' })
  await until(async () => (await answers()) > had, 'the same agent answers after the collapse')
  note(
    'PASS the window collapsed twice and was loaded again before a third time: the same agent went on, unsent words were still there'
  )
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
  if (!real) {
    if (!helpersOnly) {
      await collapse(saved)
    }
    await checkHelpers({ page, cmd, state, root, until, note, ...helperSignals(home) })
  }
  if (team) {
    await teamCheck()
  }
  if (!helpersOnly) {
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
  }
  await close()
  if (!real) {
    const pids = demoPids(home)
    assert(pids.length >= 4, 'clean helpers: stand-in process records missing')
    await until(() => pids.every(demoProcessGone) && packageProcessesGone(exe),
      'clean helpers: all app and stand-in programs exit after closing')
    note('PASS clean helpers: no app or stand-in program remains after closing')
  }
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
  if (real) {
    // Claude keeps each tool server's own error output: the evidence for a tool that never came.
    const logs = join(evidence, 'claude-logs')
    for (const entry of readdirSync(work, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name)
      if (entry.isFile() && /mcp-logs|[\\/]\.claude[\\/]debug[\\/]/i.test(path)) {
        mkdirSync(logs, { recursive: true })
        copyFileSync(path, join(logs, path.slice(work.length + 1).replace(/[\\/:]/g, '_')))
      }
    }
  }
  if (child?.exitCode === null) {
    child.kill()
  }
  await browser?.close().catch(() => {})
  log.end()
}

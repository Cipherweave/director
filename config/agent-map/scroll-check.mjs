// Whether every list of the window really scrolls to its last row: wheel, touch, keyboard, many window sizes.
// The finished page of an app in a browser that draws nowhere, with a made-up team.
// node scroll-check.mjs <built app> <new evidence folder> [mac|still] [busy]      BROWSER=<headless shell>
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const [appDir, evidence] = process.argv.slice(2, 4).map((p) => resolve(p))
const checklist = process.argv.includes('--checklist')
const mac = process.argv[4] === 'mac' || (checklist && process.platform === 'darwin')
// The team works and the page gets a change ten times a second, as in a real day.
const busy = process.argv[5] === 'busy'
mkdirSync(evidence, { recursive: true })
const root = resolve(import.meta.dirname, '../..')
const parts = join(evidence, 'parts.mjs')
await build({
  stdin: {
    contents: `export { workingTeam, work } from './src/director/fixtures/working-team.ts'
export { windowFeed } from './src/director/window-changes.ts'`,
    resolveDir: root
  },
  outfile: parts,
  bundle: true,
  platform: 'node',
  format: 'esm',
  conditions: ['director-source'],
  logLevel: 'error'
})
const { workingTeam, work, windowFeed } = await import(pathToFileURL(parts))
const view = workingTeam()
// A saved board of a real computer in its place, as another computer shows it: DATA=<file> (stays here).
if (checklist) {
  // The long checklist fixture from the Mac check, with a known final row.
  view.board.areas = Array.from({ length: 4 }, (_, a) => ({
    id: `scroll-area-${a}`,
    name: `Subject ${a}`,
    checks: Array.from({ length: 12 }, (_, i) => ({
      id: `scroll-item-${a}-${i}`,
      text: `Row ${i} of subject ${a}, a sentence that may need two lines here`,
      state: 'open',
      revision: 1
    }))
  }))
} else if (process.env.DATA) {
  view.board = JSON.parse(readFileSync(process.env.DATA, 'utf8')).board
  view.selected = view.board.nodes[0].id
  view.remote = {
    name: 'Home computer',
    address: 'home',
    state: 'live',
    reached: true,
    fresh: true,
    since: Date.now(),
    rights: 'full',
    latency: 40
  }
  view.theme = 'light'
} else {
  invent()
}
function invent() {
  const names = ['Director app', 'Shop site', 'Search', 'Records', 'Computer']
  const open = [9, 3, 3, 1, 2]
  view.theme = 'light'
  view.board.areas = view.board.areas.slice(0, 5).map((a, k) => ({
    ...a,
    name: names[k],
    checks: a.checks.map((c, i) => ({
      ...c,
      text: `${i % 2 ? 'Short row' : 'A row with a longer sentence that needs two lines here'} ${k}-${i}`,
      state: i < open[k] ? 'doing' : 'done'
    }))
  }))
}
const GB = 1024 ** 3
const limit = (account, window, left) => ({
  account,
  window,
  left,
  reset: Date.now() + 7e6,
  at: Date.now(),
  stale: false
})
const sample = {
  at: Date.now(),
  agents: [],
  memory: { total: 32 * GB, free: 9 * GB },
  disk: { total: 900 * GB, free: 71 * GB },
  cpu: 42,
  limits: [
    limit('Claude', '5h', 31),
    limit('Claude', 'week', 55),
    limit('Codex', '5h', 12),
    limit('Codex', 'week', 20)
  ],
  room: 3,
  reason: '',
  summary: '',
  miss: {}
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((q, r) => {
  try {
    const file = join(appDir, 'ui', normalize(new URL(q.url, 'http://x').pathname))
    r.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream')
    r.end(readFileSync(file))
  } catch {
    r.writeHead(404).end()
  }
}).listen(0, '127.0.0.1')
await new Promise((done) => server.once('listening', done))
const browser = await chromium.launch({ executablePath: process.env.BROWSER })
const context = await browser.newContext({
  viewport: { width: 1440, height: 814 },
  hasTouch: true,
  bypassCSP: true
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
let feed
let step = 0
await page.exposeFunction('ask', (c) => {
  if (c.action === 'view') {
    feed = windowFeed((u) => void page.evaluate((x) => window.tell(x), u).catch(() => undefined))
    feed.tell(view)
    if (busy) {
      setInterval(() => {
        if (process.env.DATA) {
          const live = view.board.nodes.filter((n) => !n.archived)
          const n = live[step++ % live.length]
          n.line = `Reading file ${step}`
          n.heard = Date.now()
        } else {
          work(view.board, step++)
        }
        feed.tell(view)
      }, 100)
    }
    return { folder: view.folder }
  }
  return c.action === 'sample' ? sample : c.action === 'drawn' ? null : []
})
await page.addInitScript((mac) => {
  const told = []
  window.tell = (u) => told.forEach((f) => f(u))
  window.director = {
    path: () => '',
    command: (c) => window.ask(c),
    output: () => () => undefined,
    maximized: () => () => undefined,
    subscribe: (f) => (told.push(f), () => undefined)
  }
  if (mac) {
    addEventListener('DOMContentLoaded', () => (document.documentElement.dataset.mac = 'window'))
  }
}, mac)
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`)
await page.waitForSelector('.am-list .am-task', { state: 'attached', timeout: 20000 })
await page.waitForTimeout(1500)

// The checklist as large as its own button makes it.
if (process.env.LARGE) {
  await page.evaluate(() => document.querySelector('[aria-label="Make checklist larger"]').click())
  await page.waitForTimeout(600)
}
const look = (css) =>
  page.evaluate((css) => {
    let el = document.querySelector(css)
    while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) {
      el = el.parentElement
    }
    if (!el) {
      return null
    }
    // A new element in its place would begin at the top again.
    window.kept ??= {}
    const same = !window.kept[css] || window.kept[css] === el
    window.kept[css] = el
    const r = el.getBoundingClientRect()
    const rows = [...el.querySelectorAll('.am-task, .am-area, [data-row], article > *')].filter(
      (e) => !e.closest('[inert]') && e.getBoundingClientRect().height
    )
    const last = rows.at(-1)
    const b = last?.getBoundingClientRect()
    const at = b && document.elementFromPoint(b.left + Math.min(60, b.width / 2), b.top + 12)
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      same,
      height: el.clientHeight,
      all: el.scrollHeight,
      at: Math.round(el.scrollTop),
      bottom: Math.round(r.bottom),
      strip: Math.round(document.querySelector('.sys').getBoundingClientRect().top),
      lastBottom: b && Math.round(b.bottom),
      lastSeen: !!at && last.contains(at),
      // What the program scrolled and nobody can scroll back.
      pushed: [...document.querySelectorAll('*')]
        .filter((e) => e.scrollTop && /hidden|clip/.test(getComputedStyle(e).overflowY))
        .map((e) => e.className || e.tagName)
    }
  }, css)
const top = (css) => page.evaluate((c) => void (window.kept[c].scrollTop = 0), css)
if (checklist) {
  try {
    const css = '.am-list'
    const finalRow = page.getByText(
      'Row 11 of subject 3, a sentence that may need two lines here',
      {
        exact: true
      }
    )
    await page.evaluate(() => {
      document
        .querySelectorAll('.am-list > .am-section > .am-area[aria-expanded="false"]')
        .forEach((button) => button.click())
    })
    await finalRow.waitFor({ state: 'attached' })
    const start = await look(css)
    assert(start && start.all - start.height > 200, 'Checklist must overflow its panel')
    await top(css)
    assert(!(await look(css)).lastSeen, 'The last row must begin outside the visible panel')
    if (process.env.CHECKLIST_SCROLL_PLANT === '1') {
      // Plant an overflow regression after identifying the scrolling element.
      await page.evaluate((selector) => {
        window.kept[selector].style.setProperty('overflow-y', 'hidden', 'important')
      }, css)
    }
    await page.mouse.move(start.x, start.y)
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 120)
      const current = await look(css)
      if (current?.lastSeen && current.at >= current.all - current.height - 2) break
    }
    await page.screenshot({ path: join(evidence, 'checklist-last-row.png') })
    const end = await look(css)
    const finalRowHit = await finalRow.evaluate((row) => {
      const bounds = row.getBoundingClientRect()
      const hit = document.elementFromPoint(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2
      )
      return row.contains(hit)
    })
    assert(
      end?.same && end.lastSeen && finalRowHit && end.at >= end.all - end.height - 2,
      'Wheel input could not reach the last checklist row'
    )
    assert.deepEqual(errors, [], 'The renderer reported errors')
    console.log(
      `PASS the wheel reaches the last checklist row (${end.at} of ${end.all - end.height})`
    )
  } finally {
    await browser.close()
    server.close()
  }
  process.exit(0)
}
const touch = await context.newCDPSession(page)
// While the page itself is at work for two seconds: how long one turn of the wheel waits for its answer.
const waits = {}
for (const [name, css] of [
  ['checklist', '.am-list'],
  ['map', '.am-tree']
]) {
  const p = await look(css)
  await page.mouse.move(p.x, p.y)
  await page.evaluate(() => {
    setTimeout(() => {
      const end = performance.now() + 2000
      while (performance.now() < end);
    }, 50)
  })
  await page.waitForTimeout(150).catch(() => undefined)
  const began = Date.now()
  await touch.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: p.x,
    y: p.y,
    deltaX: 0,
    deltaY: 60
  })
  waits[name] = Date.now() - began
  await page.waitForTimeout(2300)
}
console.log(`wheel waits while the page works: ${JSON.stringify(waits)}`)
const rows = []
const sizes = [
  [1440, 814],
  [1512, 860],
  [1728, 1000],
  [1280, 720],
  [1100, 700],
  [1000, 700],
  [2560, 1300],
  [2290, 1200]
]
const often = [1440, 1000, 2560]
const only = process.env.SIZES?.split(',').map(Number)
for (const [w, h] of sizes) {
  if (only && !only.includes(w)) {
    continue
  }
  for (const [zoom, done] of [
    [1, false],
    [1, true],
    [1.5, false],
    [1.5, true]
  ]) {
    if ((zoom > 1 || done) && !often.includes(w)) {
      continue
    }
    await page.setViewportSize({ width: w, height: h })
    await page.evaluate(
      ([zoom, done]) => {
        document.querySelector('.am-team').style.setProperty('--zl', zoom)
        const b = document.querySelector('.am-list .am-done button')
        if (b && (b.getAttribute('aria-expanded') === 'true') !== done) {
          b.click()
        }
      },
      [zoom, done]
    )
    await page.evaluate(() => {
      for (const b of document.querySelectorAll(
        '.am-list > .am-section > .am-area[aria-expanded="false"]'
      )) {
        b.click()
      }
    })
    await page.waitForTimeout(900)
    for (const [name, css] of [
      ['checklist', '.am-list'],
      ['map', '.am-tree'],
      ['chat', '.chat article']
    ]) {
      const first = await look(css)
      if (!first) {
        rows.push({ w, h, zoom, done, name, missing: true })
        continue
      }
      await top(css)
      await page.mouse.move(first.x, first.y)
      for (let i = 0; i < 60; i++) {
        await page.mouse.wheel(0, 200)
      }
      await page.waitForTimeout(400)
      const end = await look(css)
      const row = { w, h, zoom, done, name, ...end, x: undefined, y: undefined }
      if (name === 'checklist') {
        if (!process.env.DATA) {
          await page.screenshot({ path: join(evidence, `${w}-${zoom}-${done}.png`) })
        }
        await top(css)
        for (let swipe = 0; swipe < 12; swipe++) {
          const finger = (y) => [{ x: Math.round(first.x), y: Math.round(first.y + y) }]
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: finger(120)
          })
          for (let y = 100; y >= -120; y -= 20) {
            await touch.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: finger(y)
            })
          }
          await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        }
        await page.waitForTimeout(300)
        row.touchTo = (await look(css)).at
        await top(css)
        await page.evaluate((css) => {
          document.activeElement?.blur()
          const all = [...document.querySelectorAll(`${css} :is(.am-task, .am-area)`)]
          all
            .filter((e) => !e.closest('[inert]'))
            .at(-1)
            .focus()
        }, css)
        await page.waitForTimeout(300)
        const key = await look(css)
        row.keySeen = key.lastSeen
        row.pushed = key.pushed
      }
      rows.push(row)
      console.log(JSON.stringify(row))
    }
  }
}
await browser.close()
server.close()
writeFileSync(join(evidence, 'result.json'), JSON.stringify(rows, null, 1))
const bad = rows.filter(
  (r) =>
    r.missing ||
    (r.name === 'checklist' &&
      (!r.lastSeen ||
        !r.keySeen ||
        !r.same ||
        r.touchTo < r.all - r.height - 2 ||
        r.pushed.length)) ||
    r.at < r.all - r.height - 2
)
console.log(bad.length ? `FAILED ${bad.length} of ${rows.length}` : `OK ${rows.length}`)
errors.forEach((e) => console.log(`page error: ${e}`))
process.exit(bad.length ? 1 : 0)

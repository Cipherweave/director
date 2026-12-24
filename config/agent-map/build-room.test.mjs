// Usage: node config/agent-map/build-room.test.mjs
// Every folder here is made up; no real build, install or Temp folder is read or changed.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MARK, mark as markAs, marked } from './build-mark.mjs'
import { checkInstall, finish, newBuild, noRoom } from './build-room.mjs'
import { inUse, mentions } from './in-use.mjs'
import { finished, keepTwo } from './keep-two.mjs'
import { testFolder } from './test-folder.mjs'
import { self } from './who-runs.mjs'

const base = testFolder('director-room-')
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
let next = 0
/** A made-up computer: an installed Director of `commit`, its board, and a folder of builds. */
function computer(nodes = [], commit = 'c9') {
  const home = join(base, `home ${++next}`)
  const drive = join(base, `drive ${next}`)
  const local = join(drive, 'Users/sam/AppData/Local')
  put(join(local, 'Director/app/resources/app/build.json'), JSON.stringify({ commit: id(commit) }))
  put(join(local, 'Director/data/director.json'), JSON.stringify({ board: { nodes } }))
  mkdirSync(join(local, 'Temp'))
  const cache = join(home, '.cache')
  const more = { home, drive, open: () => false }
  /** Made, written and finished, as packaging does it; what is older may go then. */
  const build = (name, commit, { parts = ['windows', 'linux'], ...own } = {}) => {
    const path = join(cache, name)
    newBuild(path)
    put(join(path, 'COMMIT'), `${id(commit)}\n`)
    let result
    for (const part of parts) {
      put(join(path, part, 'packages/file one.exe'), `setup ${name}`)
      put(join(path, part, "packages/deep/it's\n$(x) *"), name)
      result = finish(path, id(commit), [part], { ...more, ...own })
    }
    return { path, ...result }
  }
  return { home, drive, local, cache, build, more }
}
const id = (commit) => `${commit}`.padEnd(40, '0')
const names = (paths) => paths.map((path) => path.split('/').at(-1)).sort()
const why = (result, path) => result.kept.find((old) => old.path === path)?.why
const log = (cache) => readFileSync(join(cache, 'director-clean-up.log'), 'utf8')

{
  const { build } = computer([], 'c2')
  const made = ['c1', 'c2', 'c3', 'c4'].map((c) => build(`pkg ${c}`, c))
  // c2 is installed: the way back from the newest. c1 was the way back until c3 came.
  assert.equal(why(made[1], made[0].path), 'the one before the installed one')
  assert.equal(why(made[1], made[1].path), 'installed, and the newest')
  assert.deepEqual(names(made[2].removed), ['pkg c1'])
  assert.deepEqual(names(made[3].removed), ['pkg c3'])
  assert.equal(why(made[3], made[1].path), 'installed')
  assert.equal(why(made[3], made[3].path), 'the newest')
  const other = computer([], 'c4')
  put(join(other.cache, 'mine/work.txt'), 'x')
  const all = ['c1', 'c2', 'c3', 'c4', 'c5'].map((c) => other.build(`pkg-${c}`, c))
  assert.deepEqual(
    all.map((b) => names(b.removed)),
    [[], [], ['pkg-c1'], [], ['pkg-c3']]
  )
  assert.deepEqual(readdirSync(other.cache).sort(), [
    'director-clean-up.log',
    'mine',
    'pkg-c4',
    'pkg-c5'
  ])
  assert.match(log(other.cache), /removing pkg-c1 .*\n.* removed pkg-c1\n/)
  console.log('The newest and the way back from it stay; each removal is logged.')
}
{
  const { build, more, cache } = computer([], 'cf')
  const first = build('p1', 'c1')
  // No package of the installed one is here: the last two stay.
  build('p2', 'c2')
  assert.ok(existsSync(first.path))
  // Of the same commit only the newest stays, and a build of one system pushes out no whole one.
  assert.deepEqual(names(build('p3', 'c2').removed), ['p2'])
  assert.deepEqual(names(build('p4', 'c2').removed), ['p3'])
  const small = build('p5', 'c5', { parts: ['linux'] })
  assert.deepEqual(small.removed, [])
  assert.ok(existsSync(join(cache, 'p4')))
  // One that was cut short while it was made never counts, never pushes out, and stays.
  const half = join(cache, 'half')
  newBuild(half)
  put(join(half, 'windows/x'), 'x')
  assert.equal(why(build('p6', 'c6'), half), 'not finished')
  assert.deepEqual(readdirSync(cache).sort(), ['director-clean-up.log', 'half', 'p4', 'p5', 'p6'])
  // A clock that is wrong changes nothing: a number tells which is newer.
  const old = new Date(0)
  utimesSync(join(cache, 'p6/.director-files'), old, old)
  assert.deepEqual(names(build('p7', 'c7').removed), ['p4', 'p5'])
  assert.deepEqual(names(build('p8', 'c8').removed), ['p6'])
  assert.throws(() => finish(half, 'no commit', ['windows'], more), /not a list/)
  assert.throws(() => finish(half, id('c7'), ['../p6'], more), /Give the names/)
  assert.throws(() => finish(join(cache, 'p7'), id('c8'), ['linux'], more), /belongs to/)
  console.log('Only whole, finished builds of other commits push an old one out.')
}
{
  // Who uses it, a person's file at any depth, a changed one, KEEP: the whole folder stays.
  const { build, home, cache } = computer([
    { state: 'Working', task: { text: 'Look at ~/.cache/p1.' }, messages: [] },
    { state: 'Done', archived: true, folder: '/x', messages: [{ text: '~/.cache/p9' }] },
    {
      state: 'Done',
      archived: true,
      folder: `\\\\wsl.localhost\\Ubuntu${join(base, `home ${next + 1}`).replaceAll('/', '\\')}\\.cache\\p2\\linux`
    }
  ])
  const saved = process.env.HOME
  process.env.HOME = home
  const at = Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7, 8].map((n) => {
      const { path } = build(`p${n}`, `a${n}`)
      if (n === 3) {
        put(join(path, 'windows/packages/deep/my notes.docx'), 'mine')
      } else if (n === 4) {
        // The date of a file moves in steps of some milliseconds.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30)
        writeFileSync(join(path, 'linux/packages/file one.exe'), `SETUP p4`)
      } else if (n === 5) {
        put(join(path, 'KEEP'), '')
      } else if (n === 6) {
        const inner = join(path, 'linux/packages')
        renameSync(inner, join(base, 'elsewhere'))
        symlinkSync(join(base, 'elsewhere'), inner)
      } else if (n === 7) {
        rmSync(join(path, '.director-files'))
        put(
          join(path, '.director-files'),
          '{"number":1,"commit":"aaaaaaaa","parts":{"..":[["../p8"]]}}'
        )
      }
      return [`p${n}`, path]
    })
  )
  const open = (path) => path === at.p8
  const seen = (() => {
    build('q1', 'b1', { open })
    build('q2', 'b2', { open })
    return build('q3', 'b3', { open })
  })()
  process.env.HOME = saved
  assert.deepEqual(names(seen.removed), ['q1'])
  const added = 'something in it was added or changed'
  assert.deepEqual(
    Object.values(at).map((path) => why(seen, path)),
    [
      'an agent points to it',
      'an agent points to it',
      added,
      added,
      'marked KEEP',
      added,
      'it could not be read',
      'open now'
    ]
  )
  assert.ok(existsSync(join(base, 'elsewhere/file one.exe')) && existsSync(cache))
  console.log('Used, pointed to, kept, changed or added to by a person, or odd: all of it stays.')
}
{
  // An agent of a second open tab, or of a closed one, which can be opened again.
  const { build, cache, local } = computer([], 'cf')
  const data = join(local, 'Director/data')
  const node = (name) => ({ state: 'Done', folder: join(cache, name), messages: [] })
  const others = [{ board: { nodes: [node('p1')] } }]
  put(join(data, 'director.json'), JSON.stringify({ board: { nodes: [] }, others }))
  const run = (n) => join(data, `run-0000000${n}-1111-2222-3333-444444444444.json`)
  put(run(1), JSON.stringify({ board: { nodes: [node('p2')] }, closedAt: 1 }))
  put(run(2), JSON.stringify({ nodes: [node('p3')] }))
  for (const n of [1, 2, 3, 4, 5]) {
    build(`p${n}`, `c${n}`)
  }
  put(run(3), '{half')
  const third =
    /uses \(run-00000003-1111-2222-3333-444444444444\.json could not be read\), so nothing/
  assert.throws(() => build('p6', 'c6'), third)
  rmSync(run(3))
  build('p7', 'c7', { parts: ['windows'] })
  const { removed, kept } = build('p8', 'c8', { parts: ['windows'] })
  assert.deepEqual(names(removed), ['p6'])
  const pointed = kept.filter((old) => old.why === 'an agent points to it')
  assert.deepEqual(names(pointed.map((old) => old.path)), ['p1', 'p2', 'p3'])
  // A chat without a folder of its own stands in that of its tab.
  const plain = computer([], 'cf')
  const at = join(plain.local, 'Director/data')
  const nodes = [{ state: 'Done', messages: [] }]
  const stand = (name) => ({ folder: join(plain.cache, name), board: { nodes } })
  put(join(at, 'director.json'), JSON.stringify({ ...stand('p1'), others: [stand('p2')] }))
  put(join(at, 'run-00000001-1111-2222-3333-444444444444.json'), JSON.stringify(stand('p3')))
  for (const n of [1, 2, 3, 4, 5]) {
    plain.build(`p${n}`, `c${n}`)
  }
  // Said since the store was last written whole: it counts too, what was only talked about does not.
  const since = (at, steps, end = '\n') => {
    const mark = createHash('sha256').update(readFileSync(join(at, 'director.json')))
    put(join(at, 'director.json.changes'), `${mark.digest('hex')}\n${JSON.stringify(steps)}${end}`)
  }
  since(at, [[['board', 'nodes', 0, 'folder'], join(plain.cache, 'p4')]])
  assert.deepEqual(names(plain.build('p6', 'c6').removed), [])
  since(at, [[['board', 'nodes', 0, 'line'], join(plain.cache, 'p4')]])
  plain.build('p7', 'c7')
  const left = readdirSync(plain.cache).filter((name) => !name.endsWith('.log'))
  assert.deepEqual(left.sort(), ['p1', 'p2', 'p3', 'p6', 'p7'])
  // Put away in the store and opened again since: what its task names counts again.
  const again = computer([], 'cf')
  const there = join(again.local, 'Director/data')
  const text = `Look at ${join(again.cache, 'p1')}.`
  const away = [{ state: 'Done', archived: true, task: { text }, messages: [] }]
  put(join(there, 'director.json'), JSON.stringify({ board: { nodes: away } }))
  since(there, [[['board', 'nodes', 0, 'archived']]])
  for (const n of [1, 2, 3, 4]) {
    again.build(`p${n}`, `c${n}`)
  }
  assert.ok(existsSync(join(again.cache, 'p1')) && !existsSync(join(again.cache, 'p2')))
  // Cut off, or steps that do not fit: nothing goes.
  const stays = () => {
    const before = readdirSync(again.cache).length
    const unread = /director\.json could not be read\), so nothing/
    assert.throws(() => again.build(`q${before}`, `d${before}`, { parts: ['linux'] }), unread)
    assert.equal(readdirSync(again.cache).length, before + 1)
  }
  since(there, [[['board', 'nodes', 0, 'archived']]], '\n[[["cut o')
  stays()
  since(there, [[['board', 'gone', 0, 'archived']]])
  stays()
  rmSync(join(there, 'director.json.changes'))
  mkdirSync(join(there, 'director.json.changes'))
  stays()
  console.log('What any tab points to stays, open or closed; an unreadable one stops all.')
}
{
  // The one before the installed one stays whatever the installed one looks like now.
  for (const [change, parts] of [
    [(path) => put(join(path, 'KEEP'), '')],
    [(path) => put(join(path, 'notes.txt'), 'x')],
    [() => {}, ['windows']]
  ]) {
    const { build, cache } = computer([], 'c3')
    build('p1', 'c1')
    const before = build('p2', 'c2').path
    change(build('p3', 'c3', { parts }).path)
    keepTwo(cache, { commits: [id('c3')], busy: () => undefined })
    assert.ok(existsSync(join(before, 'windows/packages/file one.exe')))
    // With newer ones there, the installed one is itself the way back.
    build('p4', 'c4')
    build('p5', 'c5')
    const left = readdirSync(cache).filter((n) => !n.endsWith('.log'))
    assert.deepEqual(left.sort(), ['p3', 'p5'])
  }
  console.log('The one before the installed one stays, also when that one was changed.')
}
{
  // Of the way back only the installers stay; the newest is whole. Nothing else in it is touched.
  const { build, cache } = computer([], 'c1')
  const spare = ['windows/runtime/a', 'windows/packages/win-unpacked/b/c', 'linux/runtime/d']
  const make = (name, commit, open) => {
    const path = join(cache, name)
    newBuild(path)
    spare.forEach((file) => put(join(path, file), 'x'))
    put(join(path, 'windows/packages/Setup.exe'), 'x')
    put(join(path, 'linux/packages/App.AppImage'), 'x')
    finished(path, id(commit), ['windows', 'linux'])
    keepTwo(cache, { commits: [id('c1')], busy: open })
    return (file) => existsSync(join(path, file))
  }
  const free = () => undefined
  const one = make('p1', 'c1', free)
  assert.ok(spare.every(one))
  make('p2', 'c2', (path) => (path.endsWith('p1') ? 'open now' : undefined))
  assert.ok(spare.every(one))
  const three = make('p3', 'c3', free)
  assert.deepEqual([...spare, 'windows/runtime', 'linux/runtime'].filter(one), [])
  assert.ok(one('windows/packages/Setup.exe') && one('linux/packages/App.AppImage'))
  assert.ok(spare.every(three))
  // It is still a whole build: it stays as the way back, and goes when another one is installed.
  build('p4', 'c4')
  assert.ok(one('windows/packages/Setup.exe'))
  const { removed } = keepTwo(cache, { commits: [id('c4')], busy: free })
  assert.deepEqual(names(removed), [])
  build('p5', 'c5')
  const last = keepTwo(cache, { commits: [id('c5')], busy: free })
  assert.deepEqual(readdirSync(cache).sort(), ['director-clean-up.log', 'p1', 'p5'])
  assert.equal(why(last, join(cache, 'p1')), 'the one before the installed one')
  // Written without a clean-up, which would take the installed p5 for one nobody has.
  const six = join(cache, 'p6')
  newBuild(six)
  put(join(six, 'windows/x'), 'x')
  put(join(six, 'linux/x'), 'x')
  finished(six, id('c6'), ['windows', 'linux'])
  assert.deepEqual(names(keepTwo(cache, { commits: [id('c5')], busy: free }).removed), ['p1'])
  console.log('Of the way back only the installers stay, and it can still go in full.')
}
{
  // Something comes while others are being removed, or a person's folder has the name of a note.
  const { build, cache } = computer([], 'cf')
  for (const n of [1, 2, 3, 4, 5]) {
    build(`p${n}`, `c${n}`, { open: () => true })
  }
  const { kept, removed } = keepTwo(cache, {
    commits: [id('cf')],
    busy: (path) => {
      if (path.endsWith('p2')) {
        put(join(path, 'KEEP'), '')
      } else if (path.endsWith('p3')) {
        put(join(path, 'linux/mine.txt'), 'x')
      }
    }
  })
  assert.deepEqual(names(removed), ['p1'])
  assert.equal(why({ kept }, join(cache, 'p2')), 'marked KEEP')
  assert.equal(why({ kept }, join(cache, 'p3')), 'something in it was added or changed')
  assert.ok(existsSync(join(cache, 'p2/windows/packages/file one.exe')))
  for (const [n, name] of ['COMMIT', 'PASSED', 'SHA256SUMS'].entries()) {
    const other = computer([], 'cf')
    const { path } = other.build('p1', 'c1')
    rmSync(join(path, name), { force: true })
    if (n) {
      put(join(path, name, 'mine.txt'), 'x')
    } else {
      symlinkSync(cache, join(path, name))
    }
    other.build('p2', 'c2')
    assert.deepEqual(other.build('p3', 'c3').removed, [])
    assert.ok(existsSync(join(path, 'windows/packages/file one.exe')))
  }
  console.log('Each one is asked again right before it goes; a note counts only as a plain file.')
}
{
  // Only our mark for that very folder: not a folder that was there, a copy, or another's mark.
  const { build, cache, more } = computer([], 'cf')
  const mine = build('p1', 'c1').path
  cpSync(mine, join(cache, 'copy of p1'), { recursive: true, preserveTimestamps: true })
  const renamed = join(cache, 'p1 old')
  renameSync(mine, renamed)
  const theirs = join(cache, 'theirs')
  put(join(theirs, 'windows/x'), 'x')
  markAs(theirs, 'test-folder')
  assert.throws(() => finish(theirs, id('c1'), ['windows'], more), /was not made by/)
  assert.throws(() => newBuild(theirs), /EEXIST/)
  symlinkSync(theirs, join(cache, 'link'))
  build('p2', 'c2')
  const { removed } = build('p3', 'c3')
  assert.deepEqual(removed, [renamed])
  assert.deepEqual(
    [existsSync(join(cache, 'copy of p1/windows')), existsSync(join(theirs, 'windows/x'))],
    [true, true]
  )
  console.log(
    'One renamed where it stands is still ours; a copy, a link and another tool’s are not.'
  )
}
{
  // A link in a build goes, what it leads to stays.
  const { build, cache, more } = computer([], 'cf')
  const away = join(base, 'keep me')
  put(join(away, 'work.txt'), 'x')
  const { path } = build('p1', 'c1')
  symlinkSync(away, join(path, 'windows/away'))
  symlinkSync(away, join(path, 'dev'))
  finish(path, id('c1'), ['windows', 'dev'], more)
  build('p2', 'c2')
  assert.deepEqual(build('p3', 'c3').removed, [path])
  assert.ok(!existsSync(path) && existsSync(join(away, 'work.txt')))
  // A folder put in as a link after the look, and a file that comes during the removal.
  build('p4', 'c4', { open: () => true })
  const two = join(cache, 'p3')
  renameSync(join(two, 'linux/packages'), join(base, 'outside'))
  symlinkSync(join(base, 'outside'), join(two, 'linux/packages'))
  put(join(two, 'windows/late.txt'), 'mine')
  renameSync(join(two, '.director-files'), join(two, '.director-going'))
  renameSync(two, `${two}.going`)
  const result = build('p5', 'c5')
  assert.match(why(result, `${two}.going`), /put in it while/)
  assert.ok(existsSync(join(base, 'outside/file one.exe')))
  assert.equal(readFileSync(join(`${two}.going`, 'windows/late.txt'), 'utf8'), 'mine')
  console.log('Links are never followed, also one that comes in the middle of a removal.')
}
{
  // Killed at any point of a removal: what is left never counts, and the next run ends it.
  const script = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const [parent, left] = process.argv.slice(1)
    let n = Number(left)
    for (const name of ['unlinkSync', 'renameSync', 'rmdirSync']) {
      const real = fs[name]
      fs[name] = (...a) => { if (!n--) process.kill(process.pid, 'SIGKILL'); return real(...a) }
    }
    syncBuiltinESMExports()
    const { keepTwo } = await import(${JSON.stringify(new URL('./keep-two.mjs', import.meta.url).href)})
    keepTwo(parent, { commits: ['${id('cf')}'], busy: () => undefined })`
  let step = 0
  for (; ; step++) {
    const { build, cache } = computer([], 'cf')
    const one = build('p1', 'c1').path
    build('p2', 'c2')
    const last = join(cache, 'p3')
    newBuild(last)
    put(join(last, 'windows/x'), 'x')
    put(join(last, 'linux/x'), 'x')
    finished(last, id('c3'), ['windows', 'linux'])
    const run = (at) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', script, cache, `${at}`])
    const killed = run(step)
    assert.equal(run(-1).status, 0)
    const left = `${one}.going`
    assert.ok(!existsSync(one) && (!existsSync(left) || !readdirSync(left).length), `step ${step}`)
    assert.ok(existsSync(join(last, 'windows/x')) && existsSync(join(last, 'linux/x')))
    if (killed.signal !== 'SIGKILL') {
      assert.equal(killed.status, 0, killed.stderr.toString())
      break
    }
  }
  assert.ok(step > 12, `${step}`)
  console.log(`Killed at each of ${step} steps: the next run ends the removal, the others stay.`)
}
{
  // Nothing goes when what Director uses is not known; a full disk leaves no half list.
  const { build, cache, local, more } = computer()
  build('p1', 'c1')
  const last = join(cache, 'p3')
  newBuild(last)
  put(join(last, 'windows/x'), 'x')
  put(join(last, 'linux/x'), 'x')
  const end = () => finish(last, id('c3'), ['windows', 'linux'], more)
  const board = join(local, 'Director/data/director.json')
  put(board, '{half')
  assert.throws(end, /nothing was removed/)
  rmSync(board)
  assert.throws(end, /nothing was removed/)
  put(board, '{"board":{"nodes":[]}}')
  const made = join(local, 'Director/app/resources/app/build.json')
  put(made, '{"commit":""}')
  assert.throws(end, /nothing was removed/)
  rmSync(made)
  assert.throws(end, /nothing was removed/)
  assert.ok(existsSync(join(cache, 'p1')))
  put(made, JSON.stringify({ commit: id('cf') }))
  // As a full disk leaves it: the list aside is cut short, and there is no list.
  rmSync(join(last, '.director-files'))
  put(join(last, '.director-files.new'), '{"number":3')
  assert.equal(why(build('p4', 'c4'), last), 'not finished')
  assert.deepEqual(end().removed, [join(cache, 'p1')])
  if (process.platform === 'linux') {
    // The real thing: no byte more may be written.
    const full = spawnSync(
      'bash',
      [
        '-c',
        'ulimit -f 0; trap "" XFSZ; exec "$0" "$@"',
        process.execPath,
        fileURLToPath(new URL('./build-room.mjs', import.meta.url)),
        'finished',
        last,
        id('c3'),
        'windows'
      ],
      { env: { ...process.env, HOME: more.home }, encoding: 'utf8' }
    )
    assert.equal(full.status, 1)
    assert.match(full.stderr, /EFBIG|ENOSPC/)
    assert.ok(JSON.parse(readFileSync(join(last, '.director-files'), 'utf8')).number)
  }
  console.log('Nothing is removed without knowing what Director uses, or by a list cut short.')
}
if (process.platform !== 'darwin') {
  // The real packaging script, run where it finds nothing to build: it stops right after the mark.
  const { cache } = computer()
  const nothing = join(base, 'nothing to build')
  mkdirSync(nothing)
  const script = fileURLToPath(new URL('./package.mjs', import.meta.url))
  const pack = (name) => {
    const run = spawnSync(process.execPath, [script, join(cache, name, 'windows'), '--dir'], {
      cwd: nothing,
      env: { ...process.env, DIRECTOR_BUILD_FREE_GB: '0', HOME: nothing },
      encoding: 'utf8'
    })
    assert.match(run.stderr, /Cannot find module .*build\.mjs/)
    return run.stderr
  }
  // A release script notes the commit in a new folder first; any other folder is not ours.
  put(join(cache, 'noted/COMMIT'), 'c1\n')
  put(join(cache, 'theirs/work.txt'), 'x')
  put(join(cache, 'both/COMMIT'), 'c1\n')
  put(join(cache, 'both/work.txt'), 'x')
  for (const name of ['new', 'new', 'noted']) {
    assert.doesNotMatch(pack(name), /without the mark/)
    assert.ok(marked(join(cache, name), 'build-room'))
  }
  for (const name of ['theirs', 'both']) {
    assert.match(pack(name), /without the mark/)
    assert.ok(!existsSync(join(cache, name, MARK)))
  }
  console.log('Packaging marks the build folder it makes, never one with something in it.')
}
{
  const folder = join(base, 'open pkg')
  mkdirSync(folder)
  assert.equal(inUse(folder), false)
  const uses = [
    ['cwd', [], { cwd: folder }],
    ['argument', [join(folder, 'x')], {}],
    ['environment', [], { env: { ...process.env, F: folder } }]
  ]
  for (const [name, args, options] of uses) {
    const child = spawn(
      process.execPath,
      ['-e', 'console.log(1);setInterval(()=>{},999)', ...args],
      {
        ...options,
        stdio: ['ignore', 'pipe', 'inherit']
      }
    )
    await once(child.stdout, 'data')
    assert.equal(inUse(folder), true, name)
    child.kill()
    await once(child, 'exit')
  }
  assert.equal(inUse(folder), false)
  assert.equal(mentions(`${folder}2`, folder), false)
  assert.equal(mentions(`see ${folder}.`, folder), true)
  assert.equal(mentions('C:\\Users\\sam\\way back\\s', '/mnt/c/Users/sam/way back'), true)
  console.log('Sees a program that works in, was given or is building into a folder.')
}
{
  const { cache, local, drive } = computer([], 'c9')
  const folder = join(cache, 'build9')
  put(join(folder, 'COMMIT'), `${id('c9')}\n`)
  put(join(folder, 'windows/packages/Director-Setup-x64.exe'), 'setup build9')
  const copy = join(local, 'Temp/Director-Setup-b9.exe')
  const text = 'setup build9'
  put(copy, text)
  assert.equal(await checkInstall(folder, copy, { drive, seconds: 0 }), true)
  assert.equal(existsSync(copy), false)
  put(copy, text)
  put(join(local, 'Director/app/resources/app/build.json'), '{"commit":"c8"}')
  assert.equal(await checkInstall(folder, copy, { drive, seconds: 0 }), false)
  assert.equal(existsSync(copy), false)
  put(copy, 'another build')
  await assert.rejects(checkInstall(folder, copy, { drive, seconds: 0 }), /not the installer of/)
  assert.ok(existsSync(copy))
  const original = join(folder, 'windows/packages/Director-Setup-x64.exe')
  await assert.rejects(checkInstall(folder, original, { drive, seconds: 0 }), /Temp folder/)
  assert.ok(existsSync(original))
  console.log('The copied installer goes after a good and a failed install; no other file does.')
}
{
  assert.equal(noRoom(base, 0), undefined)
  assert.match(
    noRoom(base, 1e6),
    /^Build stopped: drive C: has \d+ GB free, and a new build needs 1000000 GB\. Remove/
  )
  assert.match(noRoom(join(base, 'absent'), 0), /could not check/)
  console.log('A build stops with a plain message without enough room, or when it cannot tell.')
}
{
  const at = join(base, 'temp')
  mkdirSync(at)
  const code = (end) =>
    `import { testFolder } from ${JSON.stringify(new URL('./test-folder.mjs', import.meta.url).href)}
     import { writeFileSync } from 'node:fs'
     writeFileSync(testFolder('director-w-load-', ${JSON.stringify(at)}) + '/copy', 'x')
     ${end}`
  const run = (end) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', code(end)], { encoding: 'utf8' })
  for (const [end, status] of [
    ['', 0],
    ['throw new Error("failed check")', 1],
    ['process.exit(3)', 3],
    ['process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 999)', 143]
  ]) {
    assert.equal(run(end).status, status)
    assert.deepEqual(readdirSync(at), [], end)
  }
  run('process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 999)')
  assert.equal(readdirSync(at).length, 1)
  mkdirSync(join(at, `director-w-load-p${process.pid}-abcdef`))
  mkdirSync(join(at, 'director-w-load-3JC94X'))
  // A dead process's name pattern, but no mark, or the mark of another folder, or a link.
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  const plain = `director-w-load-p${gone}-nomark`
  const copied = `director-w-load-p${gone}-copied`
  const linked = `director-w-load-p${gone}-linked`
  put(join(at, plain, 'work'), 'x')
  put(join(at, copied, 'work'), 'x')
  put(join(at, copied, MARK), JSON.stringify({ tool: 'test-folder', folder: join(at, plain) }))
  const away = join(base, 'away')
  put(join(away, 'work'), 'x')
  markAs(away, 'test-folder')
  symlinkSync(away, join(at, linked))
  run('')
  assert.deepEqual(
    readdirSync(at).sort(),
    [
      'director-w-load-3JC94X',
      `director-w-load-p${process.pid}-abcdef`,
      plain,
      copied,
      linked
    ].sort()
  )
  assert.ok(existsSync(join(away, 'work')))
  // A folder this tool had already renamed is still its own.
  run('process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 999)')
  const left = readdirSync(at).find((name) => !/nomark|copied|linked|abcdef|3JC94X/.test(name))
  renameSync(join(at, left), join(at, `${left}.old`))
  run('')
  assert.equal(readdirSync(at).length, 5)
  // The number of a killed run was given out again: only its start tells. A run still going, and one
  // of a sandbox with numbers of its own, are never touched.
  const put1 = (name, more) => {
    mkdirSync(join(at, name))
    markAs(join(at, name), 'test-folder', more)
    return name
  }
  const live = `director-w-load-p${process.pid}`
  const [reused, going, sandbox] = [
    put1(`${live}-reused`, { ...self(), start: '1' }),
    put1(`${live}-going1`, self()),
    put1(`director-w-load-p${gone}-other1`, { start: '1', space: 'pid:[1]' })
  ]
  run('')
  const known = process.platform !== 'win32'
  assert.deepEqual(
    [reused, going, sandbox].map((name) => existsSync(join(at, name))),
    [!known, true, true]
  )
  console.log(
    'A test folder goes after success, failure and a stop; a killed run is tidied next time.'
  )
}
if (process.platform !== 'win32') {
  // Where ps is asked, its text is in the caller's time zone: two runs may have two.
  const asMac = `
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const who = await import(${JSON.stringify(new URL('./who-runs.mjs', import.meta.url).href)})`
  const node = (code) => ['--input-type=module', '-e', `${asMac}\n${code}`]
  const zone = (TZ) => ({ env: { ...process.env, TZ } })
  const tokyo = spawn(
    process.execPath,
    node('console.log(JSON.stringify(who.self())); setInterval(() => {}, 999)'),
    zone('Asia/Tokyo')
  )
  const [line] = await once(tokyo.stdout, 'data')
  const asked = spawnSync(process.execPath, node(`console.log(who.gone(${line}))`), {
    ...zone('America/New_York'),
    encoding: 'utf8'
  })
  tokyo.kill()
  assert.ok(JSON.parse(line).start)
  assert.equal(asked.stdout, 'false\n', asked.stderr)
  console.log('A run is known as going also from another time zone.')
}

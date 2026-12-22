// Usage: node config/agent-map/build-room.test.mjs
// Every folder here is made up; no real build, install or Temp folder is read or changed.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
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
import { checkInstall, newBuild, noRoom, passed } from './build-room.mjs'
import { inUse, mentions } from './in-use.mjs'
import { testFolder } from './test-folder.mjs'

const base = testFolder('director-room-')
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
let next = 0
function computer(nodes = [], commit = 'c26') {
  const home = join(base, `home${++next}`)
  const drive = join(base, `drive${next}`)
  const local = join(drive, 'Users/sam/AppData/Local')
  put(join(local, 'Director/app/resources/app/build.json'), JSON.stringify({ commit }))
  put(join(local, 'Director/data/director.json'), JSON.stringify({ board: { nodes } }))
  mkdirSync(join(local, 'Temp'))
  const cache = join(home, '.cache')
  const build = (name, age, { mark = false, half = false, ours = true } = {}) => {
    const path = join(cache, name)
    if (ours) {
      newBuild(path)
    }
    put(join(path, 'windows/packages/Director-Setup-x64.exe'), `setup ${name}`)
    if (!half) {
      put(join(path, 'linux/packages/Director-x64.AppImage'), name)
    }
    if (mark) {
      put(join(path, 'PASSED'), '')
    }
    put(join(path, 'COMMIT'), `c${/\d+/.exec(name)[0]}\n`)
    const at = new Date(Date.now() - age * 60000)
    utimesSync(join(path, 'COMMIT'), at, at)
    return path
  }
  const pass = (path, more) => passed(path, { home, drive, open: () => false, ...more })
  return { home, drive, local, cache, build, pass }
}
const names = (paths) => paths.map((path) => path.split('/').at(-1)).sort()
const why = (result, path) => result.kept.find((old) => old.path === path)?.why

{
  const { build, pass, cache } = computer([], 'none')
  const [b23, b24, b25, b26, b27, b28] = [
    build('batch23pkg', 50, { mark: true }),
    build('batch24pkg', 40, { half: true }),
    build('batch25pkg', 30, { mark: true }),
    build('batch26pkg', 20),
    build('batch27pkg', 10),
    build('batch28pkg', 0, { half: true })
  ]
  put(join(cache, 'other/COMMIT'), 'x')
  put(join(cache, 'other/work.txt'), 'x')
  symlinkSync(b23, join(cache, 'linkpkg'))
  const result = pass(b27)
  assert.deepEqual(names(result.removed), ['batch23pkg', 'batch24pkg', 'batch26pkg'])
  assert.equal(why(result, b25), 'the one before')
  assert.ok(existsSync(b27) && existsSync(b28) && existsSync(join(cache, 'other/work.txt')))
  assert.throws(() => pass(b28), /not a finished build/)
  assert.ok(existsSync(b25) && !existsSync(b26) && !existsSync(b24))
  console.log('Keeps the passing build and the one passed before; a newer or unknown folder stays.')
}
{
  const home = 'cache/d21'
  const { build, pass, cache } = computer([
    { state: 'Done', archived: true, folder: '/x', messages: [{ text: '~/.cache/batch15pkg' }] },
    { state: 'Done', archived: true, folder: `${join(base, 'home2')}/.cache/batch16pkg/linux` },
    { state: 'Working', task: { text: 'Look at ~/.cache/batch17pkg.' }, messages: [] },
    {
      state: 'Working',
      folder: `\\\\wsl.localhost\\Ubuntu${join(base, 'home2').replaceAll('/', '\\')}\\.cache\\${home.split('/')[1]}\\b18`
    }
  ])
  const at = Object.fromEntries(
    [
      ['batch14pkg', 90],
      ['batch15pkg', 80],
      ['batch16pkg', 70],
      ['batch17pkg', 60],
      ['d21/b18/pkg', 50],
      ['batch19pkg', 45],
      ['d21/b20/pkg', 40],
      ['batch26pkg', 30],
      ['batch27pkg', 20],
      ['batch28pkg', 0]
    ].map(([name, age]) => [name, build(name, age)])
  )
  put(join(at.batch19pkg, 'KEEP'), '')
  put(join(cache, 'd21/b20/gate/log.txt'), 'proof')
  // The names of the fake home folders are only right for the default way to find them.
  const saved = process.env.HOME
  process.env.HOME = join(base, 'home2')
  const result = pass(at.batch28pkg, { open: (path) => path === at.batch14pkg })
  process.env.HOME = saved
  assert.deepEqual(result.removed.map((path) => path.slice(cache.length + 1)).sort(), [
    'batch15pkg',
    'd21/b20/pkg'
  ])
  assert.equal(why(result, at.batch27pkg), 'the one before')
  assert.equal(why(result, at.batch26pkg), 'installed')
  assert.equal(why(result, at.batch14pkg), 'open now')
  assert.equal(why(result, at.batch19pkg), 'marked KEEP')
  for (const name of ['batch16pkg', 'batch17pkg', 'd21/b18/pkg']) {
    assert.equal(why(result, at[name]), 'an agent points to it', name)
  }
  assert.ok(existsSync(join(cache, 'd21/b20/gate/log.txt')))
  console.log(
    'Never removes the installed, a kept, an open or a pointed at build; proof logs stay.'
  )
}
{
  const { build, pass, cache } = computer()
  const unmarked = build('batch1pkg', 60, { ours: false })
  const wrong = build('batch2pkg', 50, { ours: false })
  put(join(wrong, MARK), JSON.stringify({ tool: 'build-room', folder: unmarked }))
  const other = build('batch3pkg', 45, { ours: false })
  markAs(other, 'test-folder')
  const someone = join(cache, 'their-project')
  put(join(someone, 'COMMIT'), 'abc\n')
  put(join(someone, 'work.txt'), 'x')
  const old = new Date(Date.now() - 40 * 60000)
  utimesSync(join(someone, 'COMMIT'), old, old)
  const linking = build('batch4pkg', 30)
  const away = join(base, 'keep me')
  put(join(away, 'work.txt'), 'x')
  symlinkSync(away, join(linking, 'dev'))
  symlinkSync(away, join(linking, 'windows/away'))
  symlinkSync(join(away, 'work.txt'), join(linking, 'steady'))
  build('batch5pkg', 10)
  const result = pass(build('batch6pkg', 0))
  assert.deepEqual(names(result.removed), ['batch4pkg'])
  assert.deepEqual(names(result.listed), ['batch1pkg', 'batch2pkg', 'batch3pkg', 'their-project'])
  for (const path of [unmarked, wrong, other, someone]) {
    assert.ok(existsSync(join(path, 'COMMIT')), path)
  }
  assert.ok(existsSync(join(away, 'work.txt')))
  assert.throws(() => newBuild(someone), /EEXIST/)
  assert.ok(!existsSync(join(someone, MARK)))
  console.log(
    'Only our own mark for that path allows a removal; others are listed, links not followed.'
  )
}
if (process.platform !== 'darwin') {
  // The real packaging script, run where it finds nothing to build: it stops right after the mark.
  const { build, pass, cache } = computer()
  const nothing = join(base, 'nothing to build')
  mkdirSync(nothing)
  const script = fileURLToPath(new URL('./package.mjs', import.meta.url))
  const pack = (name) => {
    const run = spawnSync(process.execPath, [script, join(cache, name, 'windows'), '--dir'], {
      cwd: nothing,
      env: { ...process.env, DIRECTOR_BUILD_FREE_GB: '0' },
      encoding: 'utf8'
    })
    assert.match(run.stderr, /Cannot find module .*build\.mjs/)
    return run.stderr
  }
  const made = join(cache, 'batch1pkg')
  const theirs = join(cache, 'batch2pkg')
  mkdirSync(theirs, { recursive: true })
  assert.doesNotMatch(pack('batch1pkg'), /without the mark/)
  assert.ok(marked(made, 'build-room'))
  // The second package of the same build finds the mark and leaves it.
  assert.doesNotMatch(pack('batch1pkg'), /without the mark/)
  assert.match(pack('batch2pkg'), /without the mark/)
  assert.ok(!existsSync(join(theirs, MARK)))
  build('batch1pkg', 60, { ours: false })
  build('batch2pkg', 50, { ours: false })
  build('batch3pkg', 10)
  const result = pass(build('batch4pkg', 0))
  assert.deepEqual(names(result.removed), ['batch1pkg'])
  assert.deepEqual(names(result.listed), ['batch2pkg'])
  assert.ok(!existsSync(made) && existsSync(join(theirs, 'COMMIT')))
  console.log(
    'Packaging marks the build folder it makes, never one that was there; that one stays.'
  )
}
{
  const { build, pass, local } = computer()
  const old = build('batch1pkg', 9)
  build('batch2pkg', 5)
  const now = build('batch3pkg', 0)
  put(join(local, 'Director/data/director.json'), '{half')
  assert.throws(() => pass(now), /no old build was removed/)
  rmSync(join(local, 'Director/data'), { recursive: true })
  assert.throws(() => pass(now), /no old build was removed/)
  assert.ok(existsSync(old))
  console.log('Removes nothing when it cannot read what Director uses.')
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
  console.log('Sees a program that works in, was given or is building into a folder.')
}
{
  const { build, local, drive } = computer([], 'c9')
  const folder = build('batch9pkg', 0)
  const copy = join(local, 'Temp/Director-Setup-b9.exe')
  const text = 'setup batch9pkg'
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
  console.log(
    'A test folder goes after success, failure and a stop; a killed run is tidied next time.'
  )
}

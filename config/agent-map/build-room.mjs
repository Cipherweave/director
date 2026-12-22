// Keeps builds from filling the disk.
//   build-room.mjs new <build>                 makes a build folder and marks it as ours
//   build-room.mjs check                       stops when the Windows drive is too full to build
//   build-room.mjs passed <build>              keeps this build and the one before, removes older marked ones
//   build-room.mjs installed <build> <setup>   checks the install, then removes the copied installer
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statfsSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { MARK, mark, marked } from './build-mark.mjs'
import { inUse, mentions } from './in-use.mjs'

const GB = 1024 ** 3
const wsl = process.platform === 'linux' && /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
const DRIVE = process.platform === 'win32' ? `${process.env.SystemDrive ?? 'C:'}\\` : '/mnt/c'
const TOOL = 'build-room'
const PARTS =
  /^(\.director-made|COMMIT|PASSED|KEEP|(windows|linux)(-dev)?|dev|steady|appimage\.\w+)$/
const SETUP = 'windows/packages/Director-Setup-x64.exe'

/** Why a build may not start now, or undefined. */
export function noRoom(drive = DRIVE, needed = Number(process.env.DIRECTOR_BUILD_FREE_GB || 60)) {
  let free
  try {
    const { bavail, bsize } = statfsSync(drive)
    free = (bavail * bsize) / GB
  } catch {
    return 'Build stopped: could not check how much space drive C: has.'
  }
  if (!(free >= needed)) {
    return `Build stopped: drive C: has ${Math.floor(free)} GB free, and a new build needs ${needed} GB. Remove old builds or other large files, then try again.`
  }
}

export function requireRoom() {
  const why = !process.env.CI && (wsl || process.platform === 'win32') && noRoom()
  if (why) {
    console.error(why)
    process.exit(1)
  }
}

const folders = (path) => {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(path, entry.name))
  } catch (e) {
    if (e.code === 'ENOENT') {
      return []
    }
    throw e
  }
}

function build(path) {
  const commit = join(path, 'COMMIT')
  if (!existsSync(commit)) {
    return
  }
  return {
    path,
    // Holds something a build does not make.
    foreign: readdirSync(path).some((name) => !PARTS.test(name)),
    commit: readFileSync(commit, 'utf8').trim(),
    at: statSync(commit).mtimeMs,
    complete: [SETUP, 'linux/packages/Director-x64.AppImage'].every((f) =>
      existsSync(join(path, f))
    ),
    passed: existsSync(join(path, 'PASSED'))
  }
}

/** Every installed Director: its data and the commit it was built from. */
function installed(home, drive) {
  const places = folders(join(drive, 'Users')).flatMap((user) =>
    ['Director', 'Director Dev'].map((name) => {
      const at = join(user, 'AppData/Local', name)
      return [join(at, 'app/resources/app/build.json'), join(at, 'data/director.json')]
    })
  )
  for (const name of ['director', 'director-dev']) {
    const at = join(home, '.local/share', name)
    places.push([join(at, 'runtime/resources/app/build.json'), join(at, 'data/director.json')])
  }
  const read = (file) => (existsSync(file) ? [JSON.parse(readFileSync(file, 'utf8'))] : [])
  return {
    commits: places.flatMap(([file]) => read(file).map((made) => made.commit)),
    boards: places.flatMap(([, file]) => read(file).map((data) => data.board))
  }
}

// What an agent said long ago is not a pointer: a chat names every build there ever was.
const TALK = new Set(['messages', 'steps', 'line', 'queued', 'transcript', 'history'])
function pointers(boards) {
  const found = []
  const walk = (value, all) => {
    if (typeof value === 'string') {
      if (all || /^([/~$\\]|[A-Za-z]:)/.test(value)) {
        found.push(value)
      }
    } else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (!TALK.has(key)) {
          walk(inner, all)
        }
      }
    }
  }
  for (const board of boards) {
    for (const node of board.nodes) {
      walk(node, !node.retired && !node.archived)
    }
  }
  return found.join('\n')
}

/** Makes a new build folder. Only a folder made here may later be removed. */
export function newBuild(folder) {
  const path = resolve(folder)
  mkdirSync(dirname(path), { recursive: true })
  mkdirSync(path)
  mark(path, TOOL)
}

/** For packaging: marks the build folder around `part` when it is new. One that is there stays as it is. */
export function buildAround(part) {
  const path = dirname(resolve(part))
  try {
    newBuild(path)
  } catch (e) {
    if (e.code !== 'EEXIST') {
      throw e
    }
    if (!marked(path, TOOL)) {
      console.warn(`${path} was there without the mark, so no clean-up will ever remove it.`)
    }
  }
}

/** Marks a build as passed and removes the ones older than the one before it. */
export function passed(folder, { home = homedir(), drive = DRIVE, open = inUse } = {}) {
  const path = resolve(folder)
  const current = build(path)
  if (!current?.complete || current.foreign) {
    throw new Error(`${path} is not a finished build, so nothing was removed.`)
  }
  writeFileSync(join(path, 'PASSED'), `${new Date().toISOString()}\n`)
  let commits, points
  try {
    const now = installed(home, drive)
    if (!now.boards.length) {
      throw new Error('no Director data found')
    }
    commits = new Set(now.commits)
    points = pointers(now.boards)
  } catch (e) {
    throw new Error(
      `Could not read what Director uses (${e.message}), so no old build was removed.`
    )
  }
  const cache = join(home, '.cache')
  const checked = folders(join(cache, 'd21'))
  const older = [...new Set([...folders(cache), ...checked, ...checked.map((f) => join(f, 'pkg'))])]
    .filter((f) => f !== path && existsSync(f) && lstatSync(f).isDirectory())
    .flatMap((f) => build(f) ?? [])
    .filter((b) => b.at < current.at)
    .sort((a, b) => b.at - a.at)
  const whole = older.filter((b) => b.complete && !b.foreign)
  const before = whole.find((b) => b.passed) ?? whole[0]
  const kept = []
  const removed = []
  const listed = []
  for (const old of older) {
    // The checked build around a package counts as the package.
    const names = basename(old.path) === 'pkg' ? [old.path, dirname(old.path)] : [old.path]
    const why =
      (old === before && 'the one before') ||
      (commits.has(old.commit) && 'installed') ||
      (names.some((f) => existsSync(join(f, 'KEEP'))) && 'marked KEEP') ||
      (names.some((f) => mentions(points, f)) && 'an agent points to it') ||
      (names.some((f) => open(f)) && 'open now')
    if (why) {
      kept.push({ path: old.path, why })
      continue
    }
    // A folder is never removed for its name: only our own mark, for this very path, allows it.
    if (old.foreign || !marked(old.path, TOOL)) {
      listed.push(old.path)
      continue
    }
    // COMMIT and the mark go last, so a removal that was cut short is finished next time.
    // rmSync removes a link itself and never what it points to.
    for (const name of readdirSync(old.path).filter((f) => f !== 'COMMIT' && f !== MARK)) {
      rmSync(join(old.path, name), { recursive: true, force: true })
    }
    rmSync(join(old.path, 'COMMIT'))
    rmSync(join(old.path, MARK))
    rmdirSync(old.path)
    removed.push(old.path)
  }
  return { kept, removed, listed }
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) {
    hash.update(part)
  }
  return hash.digest('hex')
}

/** Waits for the install, then removes the copied installer whether or not it worked. */
export async function checkInstall(folder, setup, { drive = DRIVE, seconds = 120 } = {}) {
  const made = build(resolve(folder))
  const original = join(resolve(folder), SETUP)
  if (!made?.complete) {
    throw new Error(`${folder} is not a finished build.`)
  }
  const file = resolve(setup)
  const local = folders(join(drive, 'Users'))
    .map((user) => join(user, 'AppData/Local'))
    .find((at) => join(at, 'Temp') === dirname(file))
  if (!local || !/^Director-Setup-[\w.-]+\.exe$/.test(basename(file))) {
    throw new Error(`${file} is not a Director installer in the Windows Temp folder.`)
  }
  if ((await digest(file)) !== (await digest(original))) {
    throw new Error(`${file} is not the installer of this build, so it stays.`)
  }
  let ok = false
  for (const end = Date.now() + seconds * 1000; ; await wait(1000)) {
    try {
      const now = readFileSync(join(local, 'Director/app/resources/app/build.json'), 'utf8')
      ok = JSON.parse(now).commit === made.commit
    } catch {
      // The installer is replacing the file.
    }
    if (ok || Date.now() >= end) {
      break
    }
  }
  rmSync(file, { maxRetries: 20, retryDelay: 500 })
  return ok
}

async function main([command, folder, setup]) {
  if (command === 'check' && !folder) {
    requireRoom()
  } else if (command === 'new' && folder) {
    newBuild(folder)
  } else if (command === 'passed' && folder) {
    const { kept, removed, listed } = passed(folder)
    kept.forEach((old) => console.log(`Kept ${old.path}: ${old.why}`))
    removed.forEach((path) => console.log(`Removed ${path}`))
    listed.forEach((path) =>
      console.log(`Left ${path}: not marked as made here; a person has to look at it`)
    )
  } else if (command === 'installed' && folder && setup) {
    const ok = await checkInstall(folder, setup)
    console.log(`Removed ${setup}; the same installer is in ${join(folder, SETUP)}`)
    if (!ok) {
      throw new Error('This build is not the installed one: the install did not work.')
    }
    console.log('This build is installed.')
  } else {
    throw new Error(
      'Use: new <build>, check, passed <build>, or installed <build> <copied installer>'
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}

// Keeps builds from filling the disk.
//   build-room.mjs new <build>                 makes a build folder and marks it as ours
//   build-room.mjs check                       stops when the Windows drive is too full to build
//   build-room.mjs finished <folder> <commit> <name>...
//                                              lists these finished parts, then keeps the last two (keep-two.mjs)
//   build-room.mjs installed <build> <setup>   checks the install, then removes the copied installer
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { mark, marked } from './build-mark.mjs'
import { inUse, mentions } from './in-use.mjs'
import { finished, keepTwo, TOOL } from './keep-two.mjs'
import { apply } from '../../src/director/state-changes.ts'

const GB = 1024 ** 3
const wsl = process.platform === 'linux' && /microsoft/i.test(readFileSync('/proc/version', 'utf8'))
const DRIVE = process.platform === 'win32' ? `${process.env.SystemDrive ?? 'C:'}\\` : '/mnt/c'
const SETUP = 'windows/packages/Director-Setup-x64.exe'

/** The store with what changed since on top, as the app opens it (state-journal.ts). */
export function store(file) {
  const since = () => {
    try {
      return readFileSync(`${file}.changes`, 'utf8')
    } catch (e) {
      if (e.code === 'ENOENT') {
        return ''
      }
      throw e
    }
  }
  // Written whole or added to while it is read here: once more.
  for (let tries = 0; tries < 20; tries++) {
    const small = since()
    const bytes = readFileSync(file)
    const [mark, ...lines] = small.split('\n')
    const fits = mark === createHash('sha256').update(bytes).digest('hex')
    if (since() === small) {
      const state = JSON.parse(bytes.toString('utf8'))
      if (fits) {
        // A last line that is cut off cannot be read either: then nothing goes.
        lines.filter(Boolean).forEach((line) => apply(state, JSON.parse(line)))
      }
      return state
    }
  }
  throw new Error('it changes all the time')
}

/**
 * Free space a build needs on drive C:, in GB: the one place for this number.
 * Measured on 1.4.14: a package leaves 2.4 GB (0.9 the build, 1.4 the way back), its rehearsal takes
 * about 1 GB more for a time. The rest is room for Windows and for programs that write meanwhile.
 */
const NEEDED = 40

/** Why a build may not start now, or undefined. Only the tests set DIRECTOR_BUILD_FREE_GB. */
export function noRoom(drive = DRIVE, needed = Number(process.env.DIRECTOR_BUILD_FREE_GB || NEEDED)) {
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

/** Every installed Director: its data and the commit it was built from. */
function installed(home, drive) {
  const places = folders(join(drive, 'Users')).flatMap((user) =>
    ['Director', 'Director Dev'].map((name) => {
      const at = join(user, 'AppData/Local', name)
      return [join(at, 'app/resources/app/build.json'), join(at, 'data/director.json')]
    })
  )
  for (const name of ['director', 'director-dev', 'director-appimage', 'director-dev-appimage']) {
    const at = join(home, '.local/share', name)
    places.push([join(at, 'runtime/resources/app/build.json'), join(at, 'data/director.json')])
  }
  const read = (file, take, parsed = (path) => JSON.parse(readFileSync(path, 'utf8'))) => {
    try {
      return existsSync(file) ? take(parsed(file)) : []
    } catch {
      throw new Error(`${basename(file)} could not be read`)
    }
  }
  const tab = (data) => {
    const { nodes } = data.board ?? data
    if (!Array.isArray(nodes)) {
      throw new Error('no board')
    }
    return { nodes, folder: data.folder }
  }
  return {
    commits: places.flatMap(([file]) => read(file, (made) => [made.commit])),
    open: places.flatMap(([, file]) =>
      read(file, (data) => [data, ...(data.others ?? [])].map((one) => tab(one)), store)
    ),
    // One that is closed can be opened again.
    closed: places.flatMap(([, file]) =>
      existsSync(dirname(file))
        ? readdirSync(dirname(file))
            .filter((name) => /^run-[0-9a-f-]{36}\.json$/i.test(name))
            .flatMap((name) => read(join(dirname(file), name), (data) => [tab(data)]))
        : []
    )
  }
}

// What an agent said long ago is not a pointer: a chat names every build there ever was.
const TALK = new Set(['messages', 'steps', 'line', 'queued', 'transcript', 'history'])
function pointers(tabs) {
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
  for (const { nodes, folder } of tabs) {
    // A chat without a folder of its own stands in that of its tab.
    walk(folder, true)
    for (const node of nodes) {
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
    if (marked(path, TOOL)) {
      return
    }
    // A release script notes the commit first: nothing else is in it, so all that comes is ours.
    if (readdirSync(path).join() === 'COMMIT') {
      mark(path, TOOL)
    } else {
      console.warn(`${path} was there without the mark, so no clean-up will ever remove it.`)
    }
  }
}

/** What may not go now: a folder an agent points to or a program uses. */
function inTheWay(points, open) {
  return (path) => {
    // On a Mac it cannot be seen here. Windows itself refuses to move a folder in use.
    if (process.platform === 'darwin') {
      return 'what uses it cannot be seen here'
    }
    // One whose removal was cut short is known by its first name too.
    const names = [path, path.replace(/\.going$/, '')]
    return names.some((f) => mentions(points, f))
      ? 'an agent points to it'
      : names.some((f) => open(f))
        ? 'open now'
        : undefined
  }
}

/** Lists the finished parts of a folder made by `new`, then removes what is older than the last two. */
export function finish(
  folder,
  commit,
  names,
  { home = homedir(), drive = DRIVE, open = inUse } = {}
) {
  finished(folder, commit, names)
  let now
  let points
  try {
    now = installed(home, drive)
    points = pointers([...now.open, ...now.closed])
    if (!now.open.length || !now.commits.every((c) => /^[0-9a-f]{7,}$/.test(c))) {
      throw new Error('its board or its build is not known')
    }
  } catch (e) {
    throw new Error(`Could not read what Director uses (${e.message}), so nothing was removed.`)
  }
  if (!now.commits.length) {
    throw new Error('No installed Director was found, so nothing was removed.')
  }
  return keepTwo(dirname(resolve(folder)), {
    commits: now.commits,
    busy: inTheWay(points, open)
  })
}

/** For packaging: the same for the part it has just made. It never fails a build that is good. */
export function finishPart(part, commit) {
  try {
    report(finish(dirname(resolve(part)), commit, [basename(part)]))
  } catch (e) {
    console.warn(`Old builds were not cleaned up: ${e.message}`)
  }
}

function report({ kept, removed }) {
  kept.forEach((old) => console.log(`Kept ${old.path}: ${old.why}`))
  removed.forEach((path) => console.log(`Removed ${path}`))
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
  const original = join(resolve(folder), SETUP)
  const commit = join(resolve(folder), 'COMMIT')
  if (!existsSync(original) || !existsSync(commit)) {
    throw new Error(`${folder} is not a finished build.`)
  }
  const made = readFileSync(commit, 'utf8').trim()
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
      ok = JSON.parse(now).commit === made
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

async function main([command, folder, setup, ...names]) {
  if (command === 'check' && !folder) {
    requireRoom()
  } else if (command === 'new' && folder) {
    newBuild(folder)
  } else if (command === 'finished' && folder && setup && names.length) {
    report(finish(folder, setup, names))
  } else if (command === 'installed' && folder && setup) {
    const ok = await checkInstall(folder, setup)
    console.log(`Removed ${setup}; the same installer is in ${join(folder, SETUP)}`)
    if (!ok) {
      throw new Error('This build is not the installed one: the install did not work.')
    }
    console.log('This build is installed.')
  } else {
    throw new Error(
      'Use: check, new <folder>, finished <folder> <commit> <name>..., or installed <build> <copied installer>'
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}

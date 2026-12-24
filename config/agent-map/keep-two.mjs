// Keeps one of what Director's own build and install steps make (builds, way-back folders), and the
// way back from it: the installed one, or the one before it when it is the installed one itself. Of a
// build that is only the way back the installers stay; the open copy of what is in them goes.
// A folder can go only when all of this is true; anything else, and every doubt, keeps it:
//   - it was marked when a tool made it (build-mark.mjs), and never moved to another place;
//   - it was finished: a list in it names every file with its size and date, and all still fit;
//   - it holds nothing else, so a person's own or changed file keeps the whole folder;
//   - a newer finished one is there, it is not the way back, has no file KEEP, no agent points to
//     it and no program uses it.
// Only files on the list are deleted, one by one. A link is removed itself, never followed.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { MARK, marked } from './build-mark.mjs'

export const TOOL = 'build-room'
const LIST = '.director-files'
/** The list under its other name: this folder is being removed and no longer counts as one. */
const GOING = '.director-going'
/** Small notes the release steps write beside the parts. Only as plain files. */
const NOTES = new Set([MARK, LIST, `${LIST}.new`, GOING, 'COMMIT', 'SHA256SUMS', 'PASSED'])
const isNote = (path, name) => NOTES.has(name) && lstatSync(join(path, name)).isFile()
const CHANNEL = /^(windows|linux)(-dev)?$/
const LOG = 'director-clean-up.log'
/** In a build: what its installers hold too, open for the checks of the newest one. */
const SPARE = /^(?:windows|linux)(?:-dev)?\/(?:runtime|packages\/(?:win|linux)-unpacked)(?:\/|$)/

const look = (path) => {
  try {
    return lstatSync(path)
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') {
      return
    }
    throw e
  }
}

/** One row for each thing at `name` and below: name, kind, and what tells it is unchanged. */
function rows(folder, name) {
  const path = join(folder, name)
  const at = lstatSync(path)
  if (at.isSymbolicLink()) {
    return [[name, 'link', readlinkSync(path)]]
  }
  if (at.isFile()) {
    return [[name, 'file', at.size, at.mtimeMs]]
  }
  if (!at.isDirectory()) {
    throw new Error(`${path} is not a file or folder.`)
  }
  return [[name, 'dir'], ...readdirSync(path).flatMap((inner) => rows(folder, `${name}/${inner}`))]
}

const sound = (name) =>
  typeof name === 'string' && name.split('/').every((part) => part && part !== '.' && part !== '..')

function readList(folder, name) {
  if (!look(join(folder, name))?.isFile()) {
    return
  }
  const list = JSON.parse(readFileSync(join(folder, name), 'utf8'))
  const ok =
    Number.isSafeInteger(list.number) &&
    /^[0-9a-f]{7,64}$/.test(list.commit) &&
    Object.entries(list.parts).every(
      ([part, all]) =>
        sound(part) &&
        all.every(([row]) => sound(row) && (row === part || row.startsWith(`${part}/`)))
    )
  if (!ok) {
    throw new Error(`${join(folder, name)} is not a list this tool wrote.`)
  }
  return list
}

/** Everything in `parent` that carries our mark, and why one that cannot be judged stays. */
const ours = (parent) =>
  readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && marked(join(parent, entry.name), TOOL))
    .map(({ name }) => judge(join(parent, name)))

/** `why`: it stays whatever else is there. Its number and commit are told also then. */
function judge(path) {
  let one = { path }
  try {
    const going = readList(path, GOING)
    const list = going ?? readList(path, LIST)
    if (list) {
      one = { path, going: !!going, ...list, all: Object.values(list.parts).flat() }
    }
    if (look(join(path, 'KEEP'))) {
      return { ...one, why: 'marked KEEP' }
    }
    if (!list) {
      // Stopped at the very end of a removal: only our mark is left of it.
      const over = path.endsWith('.going') && readdirSync(path).join() === MARK
      return over
        ? { path, going: true, commit: '', parts: {}, all: [] }
        : { path, why: 'not finished' }
    }
    return going || whole(one) ? one : { ...one, why: 'something in it was added or changed' }
  } catch {
    return { ...one, why: 'it could not be read' }
  }
}

function whole({ path, parts, slim }) {
  const same = (list) => JSON.stringify(slim ? list.filter(([row]) => !SPARE.test(row)) : list)
  return readdirSync(path).every(
    (name) =>
      isNote(path, name) ||
      (Object.hasOwn(parts, name) && same(rows(path, name)) === same(parts[name]))
  )
}

/**
 * Call when `names` in a folder this tool made are written in full. Called again for what a later
 * step added. Nothing that is not named here can ever be deleted.
 */
export function finished(folder, commit, names) {
  const path = resolve(folder)
  if (!marked(path, TOOL)) {
    throw new Error(`${path} was not made by build-room.mjs new, so no clean-up will remove it.`)
  }
  if (existsSync(join(path, GOING)) || !names.length || !names.every((n) => sound(n))) {
    throw new Error(`Give the names in ${path} that are finished.`)
  }
  const before = readList(path, LIST)
  if (before && before.commit !== commit) {
    throw new Error(`${path} belongs to ${before.commit}, not to ${commit}.`)
  }
  // A number and not the clock tells which is newer.
  const numbers = ours(dirname(path)).map((one) => one.number ?? 0)
  const list = {
    number: before?.number ?? Math.max(0, ...numbers) + 1,
    commit,
    slim: before?.slim,
    parts: {
      ...before?.parts,
      ...Object.fromEntries(names.map((name) => [name, rows(path, name)]))
    }
  }
  writeList(path, list)
}

function writeList(path, list) {
  // Aside first: a list cut short, also by a full disk, is no list.
  writeFileSync(join(path, `${LIST}.new`), JSON.stringify(list))
  renameSync(join(path, `${LIST}.new`), join(path, LIST))
  readList(path, LIST)
}

const channels = (one) => Object.keys(one.parts).filter((name) => CHANNEL.test(name))
const sameKind = (a, b) => !!channels(a).length === !!channels(b).length
/** A build of only one system never pushes out one that has more. */
const stands = (newer, old) =>
  newer.number > old.number &&
  sameKind(newer, old) &&
  channels(old).every((name) => channels(newer).includes(name))

const WAY_BACK = ['installed', 'the one before the installed one']
/** Why it stays although it is finished, or undefined. */
function needed(one, all, { commits, busy }) {
  const isInstalled = (o) => commits.some((c) => c.startsWith(o.commit) || o.commit.startsWith(c))
  const use = busy(one.path)
  if (use || one.going) {
    return use
  }
  const good = all.filter((o) => !o.why && !o.going)
  const newer = good.filter((o) => stands(o, one))
  if (isInstalled(one)) {
    return newer.length ? WAY_BACK[0] : 'installed, and the newest'
  }
  if (!newer.some((o) => o.commit !== one.commit)) {
    return newer.length ? undefined : 'the newest'
  }
  // With no package of the installed one here, there is no way back to tell: the last two stay.
  if (!all.some((o) => o.commit && isInstalled(o))) {
    const sameAgain = newer.some((o) => o.commit === one.commit)
    return !sameAgain && new Set(newer.map((o) => o.commit)).size === 1
      ? 'one of the last two, and none here is the installed one'
      : undefined
  }
  // Also when the installed one is marked KEEP, was changed or was built for one system only. With a
  // newer one there, the installed one is the way back itself.
  const before = all.some(
    (now) =>
      now.number > one.number &&
      isInstalled(now) &&
      sameKind(now, one) &&
      !good.some((o) => stands(o, now) && o.commit !== now.commit) &&
      !newer.some((o) => o.number < now.number && o.commit !== now.commit)
  )
  return before ? WAY_BACK[1] : undefined
}

/** Every folder on the way down is still a real one: a link would lead outside. */
const straight = (path, name) =>
  name
    .split('/')
    .slice(0, -1)
    .every((_, i, all) => look(join(path, ...all.slice(0, i + 1)))?.isDirectory())

/** Takes away what these rows name and nothing else. False: it was marked KEEP meanwhile. */
function clear(path, list) {
  for (const row of list.filter(([, kind]) => kind !== 'dir')) {
    const [name] = row
    if (look(join(path, 'KEEP'))) {
      return false
    }
    if (straight(path, name) && look(join(path, name))) {
      if (JSON.stringify(rows(path, name)) === JSON.stringify([row])) {
        unlinkSync(join(path, name))
      }
    }
  }
  for (const [name] of list.filter(([, kind]) => kind === 'dir').toReversed()) {
    if (straight(path, name)) {
      empty(join(path, name))
    }
  }
  return true
}

function empty(folder) {
  try {
    rmdirSync(folder)
  } catch (e) {
    if (!['ENOTEMPTY', 'EEXIST', 'ENOENT', 'ENOTDIR'].includes(e.code)) {
      throw e
    }
  }
}

/** Of a build that is only the way back: the open copy of what its installers hold goes. */
function slim({ path, all, number, commit, parts }) {
  const spare = all.filter(([row]) => SPARE.test(row))
  if (!spare.some(([row]) => look(join(path, row)))) {
    return false
  }
  // Noted first: cut short, it is still a whole build and the rest goes next time.
  writeList(path, { number, commit, slim: true, parts })
  return clear(path, spare)
}

function remove(one) {
  let { path } = one
  if (!one.going) {
    renameSync(join(path, LIST), join(path, GOING))
  }
  if (!path.endsWith('.going')) {
    // Windows refuses this while a program has anything in it open.
    try {
      renameSync(path, `${path}.going`)
    } catch {
      renameSync(join(path, GOING), join(path, LIST))
      return { kept: 'open now' }
    }
    path += '.going'
  }
  if (!clear(path, one.all)) {
    return { kept: 'marked KEEP while it was removed', path }
  }
  if (readdirSync(path).some((name) => !isNote(path, name))) {
    return { kept: 'something was put in it while it was removed', path }
  }
  // The list and the mark go last, so a removal that was cut short is finished next time.
  for (const name of [...NOTES].filter((n) => n !== MARK && n !== GOING).concat(GOING, MARK)) {
    if (look(join(path, name))) {
      unlinkSync(join(path, name))
    }
  }
  empty(path)
  return {}
}

/**
 * Looks at what stands in `parent` and removes what is no longer needed. `commits`: of every
 * installed Director. `busy`: why a folder may not go now, or undefined.
 */
export function keepTwo(parent, { commits, busy }) {
  const all = ours(resolve(parent))
  const kept = []
  const removed = []
  for (const one of all) {
    let why = one.why ?? needed(one, all, { commits, busy })
    // The removals before it took a while: is it still as it was?
    why ??= judge(one.path).why
    let at = one.path
    if (!why) {
      note(parent, `removing ${basename(at)} (${one.commit.slice(0, 8)})`)
      try {
        const end = remove(one)
        why = end.kept
        at = end.path ?? at
      } catch (e) {
        why = `its removal stopped: ${e.message}`
      }
      note(parent, why ? `NOT removed in full, ${at}: ${why}` : `removed ${basename(at)}`)
    }
    if (WAY_BACK.includes(why) && !judge(one.path).why) {
      try {
        if (slim(one)) {
          note(parent, `only the installers stay of ${basename(at)}`)
        }
      } catch (e) {
        note(parent, `NOT made smaller, ${at}: ${e.message}`)
      }
    }
    if (why) {
      kept.push({ path: at, why })
    } else {
      removed.push(one.path)
    }
  }
  return { kept, removed }
}

function note(parent, text) {
  try {
    appendFileSync(join(parent, LOG), `${new Date().toISOString()} ${text}\n`)
  } catch (e) {
    console.warn(`Could not write ${join(parent, LOG)}: ${e.message}`)
  }
}

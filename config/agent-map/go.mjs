// Go for Director's own builds and tests:  node config/agent-map/go.mjs test ./...
// It runs in config/agent-map/host. What it makes on the way is in one folder that goes at the end.
// Compiled parts are kept in a store of their own, not in the person's, and it is emptied when it
// has grown over its limit. On CI the computer is thrown away and Go keeps its usual store.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runFolder } from './test-folder.mjs'
import { gone, self } from './who-runs.mjs'

const LIMIT_MB = 1024

// Always a folder of our own: what is in it is deleted, and a person's folder holds their own things.
const place = () =>
  join(
    process.env.DIRECTOR_GO_STORE ||
      process.env.XDG_CACHE_HOME ||
      (process.platform === 'win32' && process.env.LOCALAPPDATA) ||
      join(homedir(), '.cache'),
    'director-go-store'
  )

function size(folder) {
  let bytes = 0
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    try {
      bytes += entry.isDirectory() ? size(path) : lstatSync(path).size
    } catch (e) {
      if (e.code !== 'ENOENT') {
        throw e
      }
    }
  }
  return bytes
}

/** Empties the store when it is over its limit and no other run is using it. */
function tidy(store, limit, own) {
  // Measured before the look: it takes long, and a run can start meanwhile.
  const over = size(join(store, 'kept')) > limit
  const users = join(store, 'users')
  let others = 0
  for (const name of readdirSync(users)) {
    try {
      const who = JSON.parse(readFileSync(join(users, name), 'utf8'))
      if (gone(who)) {
        rmSync(join(users, name), { force: true })
      } else if (name !== own) {
        others++
      }
    } catch {
      others++ // Being written, or gone this moment.
    }
  }
  if (others) {
    return
  }
  // Aside first: a run that starts now gets a new one, and what a killed one left aside goes too.
  if (over) {
    renameSync(join(store, 'kept'), join(mkdtempSync(join(store, 'old-')), 'kept'))
    mkdirSync(join(store, 'kept'))
  }
  for (const name of readdirSync(store).filter((n) => n.startsWith('old-'))) {
    rmSync(join(store, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

let ready
/** What a program that calls Go adds to its environment. */
export function goEnv() {
  if (process.env.CI) {
    return {}
  }
  if (!ready) {
    const store = place()
    const mb = Number(process.env.DIRECTOR_GO_STORE_MB || LIMIT_MB)
    const limit = (Number.isNaN(mb) ? LIMIT_MB : mb) * 1024 ** 2
    // Two sandboxes can have the same program number.
    const own = `${process.pid}-${randomUUID().slice(0, 8)}`
    const note = join(store, 'users', own)
    const clean = () => {
      try {
        tidy(store, limit, own)
      } catch (e) {
        console.warn(`The Go store ${store} was not looked through: ${e.message}`)
      }
    }
    try {
      mkdirSync(join(store, 'users'), { recursive: true })
      mkdirSync(join(store, 'kept'), { recursive: true })
      // First the note, then the look: two runs that start together see each other. One that starts
      // between the look and the move of another may find the store empty.
      writeFileSync(note, JSON.stringify(self()))
    } catch (e) {
      console.warn(`The Go store ${store} cannot be written, so Go keeps its own: ${e.message}`)
      ready = {}
      return ready
    }
    clean()
    process.once('exit', () => {
      clean()
      rmSync(note, { force: true })
    })
    ready = { GOCACHE: join(store, 'kept') }
  }
  return ready
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let child
  const windows = process.platform === 'win32'
  // Before the folder goes, all that could still write to it.
  process.once('exit', () => {
    try {
      if (windows) {
        child?.kill()
      } else if (child?.pid) {
        process.kill(-child.pid, 'SIGKILL')
      }
    } catch {
      // All of it has ended.
    }
  })
  runFolder()
  const [command, ...rest] = process.argv.slice(2)
  // A result Go may use again comes with a log of every file and variable the tests read: gigabytes
  // when one is read in a loop. Asked for once, Go writes none.
  const args = command === 'test' ? [command, '-count=1', ...rest] : [command ?? 'help', ...rest]
  child = spawn('go', args, {
    cwd: join(import.meta.dirname, 'host'),
    env: { ...process.env, ...goEnv() },
    stdio: 'inherit',
    windowsHide: true,
    detached: !windows
  })
  child.on('error', (e) => {
    console.error(`Go could not be started: ${e.message}`)
    process.exit(1)
  })
  child.on('exit', (code) => process.exit(code ?? 1))
}

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from './runtime'
import { writeLatest } from './file-writer'
import { read } from './remote-store'
import { easy } from './remote-easy'
import { deviceName } from './remote-state'
import type { Rights } from './remote-rules'

const MINUTE = 60000
const HOUR = 60 * MINUTE
/** Minutes to wait after 6, 12, 18 and each further 6 wrong passwords in a row. */
const WAITS = [1, 5, 15, 60]
const TRIES = 6
/** So many wrong in a row are no mistakes any more: the device is not trusted from then on. */
const MOST_WRONG = 100
/** A file that cannot be written this long: the person hears of it. It goes on being tried. */
const SLOW = 5000
const SHORTEST = 12
const MOST_VISITS = 30
/**
 * Where something was taken away and the file itself could not be written, this one counts at the
 * next start. Written in part only, it lets nobody in, like any damaged file.
 */
const UNSAVED = 'remote-trust-unsaved.json'
const LONGEST = 256

export type Trusted = {
  name: string
  key: string
  write: boolean
  added: number
  ends: number
  last: number
  /** Wrong passwords in a row, and until when the next one is not looked at. */
  wrong: number
  until: number
}
type Digest = { salt: string; hash: string }
/** A Director that goes on being reachable: found again under the same id. */
type Kept = { id: string; rights: Rights; address: string; on: boolean; port?: number }
/**
 * Somebody connected (twice: while the same device was connected already), or a trusted device had
 * the password wrong so many times.
 */
export type Visit = {
  at: number
  /** The device; lines of older versions have only its name. */
  id?: string
  name: string
  write: boolean
  wrong?: number
  twice?: true
}
type File = {
  password?: Digest
  devices: Record<string, Trusted>
  stay: boolean
  shares: Record<string, Kept>
  visits: Visit[]
  /** Visits up to then were seen by the person here. */
  seen: number
  /** The latest time this file knows: a clock that was put back does not make a trust last longer. */
  time: number
}
export type TrustState = {
  password: boolean
  stay: boolean
  devices: { id: string; name: string; write: boolean; added: number; ends: number; last: number }[]
  visits: Visit[]
  /** How many of them were not seen yet. */
  fresh: number
  /** The clock of this computer was put back: nobody is let in by trust. */
  clock: boolean
}
/** Three months later on the calendar; from a day the other month lacks, its last day. */
export function threeMonths(from: number) {
  const day = new Date(from)
  const date = day.getDate()
  day.setMonth(day.getMonth() + 3)
  if (day.getDate() !== date) {
    day.setDate(0)
  }
  return day.getTime()
}
const digest = (text: string, salt: Buffer) =>
  new Promise<Buffer>((done, fail) => {
    const cost = { N: 131072, r: 8, p: 1, maxmem: 256 * 1048576 }
    // The same letters typed on a Mac and on Windows can be different bytes.
    scrypt(text.normalize('NFC'), salt, 32, cost, (error, key) => (error ? fail(error) : done(key)))
  })
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const record = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
/** What does not have its exact form is left out: a damaged file lets nobody in. */
function load(): File {
  const saved = read<File>(existsSync(join(root, UNSAVED)) ? UNSAVED : 'remote-trust.json')
  const { salt, hash } = record(saved.password) as Partial<Digest>
  const whole = /^[\w-]{43}$/
  const devices = Object.entries(record(saved.devices) as File['devices']).filter(([, d]) =>
    [d?.added, d?.ends, d?.last, d?.wrong, d?.until].every((v) => time(v) !== undefined)
  )
  const shares = Object.entries(record(saved.shares) as File['shares']).filter(
    ([, s]) => /^[\w-]{12}$/.test(s?.id) && typeof s.address === 'string'
  )
  return {
    password:
      whole.test(salt ?? '') && whole.test(hash ?? '') ? { salt: salt!, hash: hash! } : undefined,
    devices: Object.fromEntries(devices),
    stay: saved.stay === true,
    shares: Object.fromEntries(shares),
    visits: Array.isArray(saved.visits) ? saved.visits.filter((v) => time(v?.at)) : [],
    seen: time(saved.seen) ?? 0,
    time: time(saved.time) ?? 0
  }
}
/**
 * Who may come back to this computer, and its one password. A trusted device needs both, each
 * time. The password is kept as a slow salted digest only; it is set at this computer and never
 * appears in a view, a log or an error. All of it changes only by what the person here does.
 */
export function trustStore() {
  let file = load()
  let saves = 0
  let unsaved = false
  /** The copy aside is there. Asking the drive at every save held the window up when it was busy. */
  let copied = existsSync(join(root, UNSAVED))
  async function save() {
    file.time = Math.max(file.time, Date.now())
    const mine = ++saves
    unsaved = true
    await writeLatest(join(root, 'remote-trust.json'), JSON.stringify(file), true)
    // An older one that got through late says nothing about what came after it.
    if (mine === saves) {
      unsaved = false
      if (copied) {
        rmSync(join(root, UNSAVED), { force: true })
        copied = false
      }
    }
  }
  function aside() {
    copied = true
    try {
      writeFileSync(join(root, UNSAVED), JSON.stringify(file), { mode: 0o600 })
    } catch {
      // Nothing can be written here at all: the person hears that it is not saved.
    }
  }
  /**
   * A change that could not be saved did not happen: edit gives back how to undo it. That undoes
   * its own part only, and never gives back what was taken away while it was being saved.
   */
  async function change(edit: () => () => void) {
    const undo = edit()
    try {
      await save()
    } catch {
      undo()
      if (copied) {
        aside()
      }
      throw new Error('This could not be saved. Try again.')
    }
  }
  /** When there are too many, the oldest of the device with the most goes: none pushes out others. */
  function add(visit: Visit) {
    file.visits.push(visit)
    if (file.visits.length > MOST_VISITS) {
      const of = (v: Visit) => v.id ?? v.name
      const count = (v: Visit) => file.visits.filter((x) => of(x) === of(v)).length
      const most = Math.max(...file.visits.map(count))
      file.visits = file.visits.filter((v) => v !== file.visits.find((x) => count(x) === most))
    }
  }
  const later = () => void save().catch(() => undefined)
  /** What is taken from a device stays taken, also when the file cannot be written now. */
  async function out() {
    const saving = save()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([saving, new Promise((_, no) => (timer = setTimeout(no, SLOW)))])
    } catch {
      aside()
      saving.catch(aside)
      throw new Error(
        'This holds now, but it could not be saved. Do it again before you close Director.'
      )
    } finally {
      clearTimeout(timer)
    }
  }
  const back = () => Date.now() < file.time - HOUR
  function find(id = '', key = ''): Trusted | undefined {
    const d = Object.hasOwn(file.devices, id) ? file.devices[id] : undefined
    const now = Date.now()
    if (!file.password || !d || d.key !== key || back() || now < d.added - HOUR) {
      return
    }
    if (now >= d.ends) {
      delete file.devices[id]
      later()
      return
    }
    return d
  }
  // One after the other: a check takes 128 MB for a moment, and no try may run beside another.
  let line: Promise<unknown> = Promise.resolve()
  function queued<T>(job: () => Promise<T>) {
    const turn = line.then(job)
    line = turn.catch(() => undefined)
    return turn
  }
  const need = () => {
    if (!file.password) {
      throw new Error('Set a password for this computer first.')
    }
  }
  return {
    find,
    /** Seconds until the next password of this device is looked at. */
    wait: (id = '') => Math.max(0, Math.ceil(((file.devices[id]?.until ?? 0) - Date.now()) / 1000)),
    /** gone: not trusted any more, or the password was changed meanwhile. */
    check: (id: string, key: string, text: string) =>
      queued(async (): Promise<'right' | 'wrong' | 'wait' | 'gone'> => {
        const d = find(id, key)
        const password = file.password
        if (!d || !password) {
          return 'gone'
        }
        if (d.until > Date.now()) {
          return 'wait'
        }
        // Counted and saved before it is looked at: ending the line or the program gives no free try.
        d.wrong++
        if (d.wrong % TRIES === 0) {
          const step = Math.min(d.wrong / TRIES, WAITS.length) - 1
          d.until = Date.now() + WAITS[step] * MINUTE
        }
        await save()
        const right =
          text.length <= LONGEST &&
          timingSafeEqual(
            await digest(text, Buffer.from(password.salt, 'base64url')),
            Buffer.from(password.hash, 'base64url')
          )
        if (find(id, key) !== d || file.password !== password) {
          return 'gone'
        }
        if (right) {
          Object.assign(d, { wrong: 0, until: 0, last: Date.now() })
        } else {
          const known = file.visits.at(-1)
          if (known?.wrong && known.id === id) {
            Object.assign(known, { at: Date.now(), wrong: known.wrong + 1 })
          } else {
            add({ at: Date.now(), id, name: d.name, write: d.write, wrong: 1 })
          }
          if (d.wrong >= MOST_WRONG) {
            delete file.devices[id]
          }
        }
        await save()
        return right ? 'right' : d.wrong >= MOST_WRONG ? 'gone' : 'wrong'
      }),
    /** Sets the password. If there was one before, `cut` runs before the new one is saved. */
    setPassword: (text: string, cut = () => {}) =>
      queued(async () => {
        if ([...text.normalize('NFC')].length < SHORTEST) {
          throw new Error(`Use ${SHORTEST} characters or more.`)
        }
        if (text.length > LONGEST) {
          throw new Error(`Use ${LONGEST} characters or fewer.`)
        }
        if (easy(text, [deviceName()])) {
          throw new Error('This password is easy to guess. Choose another one.')
        }
        const { password: before, time } = file
        const salt = randomBytes(32)
        const hash = (await digest(text, salt)).toString('base64url')
        await change(() => {
          const counts = Object.values(file.devices).map((d) => [d, d.wrong, d.until] as const)
          file.password = { salt: salt.toString('base64url'), hash }
          counts.forEach(([d]) => Object.assign(d, { wrong: 0, until: 0 }))
          // The person is here: what the clock says now counts again.
          file.time = Date.now()
          if (before) {
            cut()
          }
          return () => {
            file.password = before
            file.time = Math.max(file.time, time)
            counts.forEach(([d, wrong, until]) => Object.assign(d, { wrong, until }))
          }
        })
        return !!before
      }),
    needPassword: need,
    trust(id: string, d: Pick<Trusted, 'name' | 'key' | 'write'>) {
      need()
      const now = Date.now()
      return change(() => {
        const dates = { added: now, ends: threeMonths(now), last: now }
        const { [id]: before } = file.devices
        const { time } = file
        const given = (file.devices[id] = { ...d, ...dates, wrong: 0, until: 0 })
        file.time = now
        return () => {
          file.time = Math.max(file.time, time)
          if (file.devices[id] === given) {
            delete file.devices[id]
            if (before) {
              before.write &&= given.write
              file.devices[id] = before
            }
          }
        }
      })
    },
    /** Rights are taken away at once, given only when that is saved. */
    write(id: string, write: boolean) {
      const d = Object.hasOwn(file.devices, id) ? file.devices[id] : undefined
      if (d && write) {
        return change(() => {
          const before = d.write
          d.write = true
          return () => (d.write &&= before)
        })
      }
      if (d) {
        d.write = false
      }
      return out()
    },
    remove(id: string) {
      delete file.devices[id]
      return out()
    },
    visit(id: string, name: string, write: boolean, twice?: true) {
      add({ at: Date.now(), id, name, write, twice })
      later()
    },
    seen: () =>
      change(() => {
        const before = file.seen
        file.seen = Math.max(0, ...file.visits.map((v) => v.at))
        return () => (file.seen = before)
      }),
    /** What could not be saved is tried again; while somebody may come in the file follows the clock. */
    tick: (shared: boolean) => (unsaved || (shared && Date.now() - file.time > HOUR)) && later(),
    saved: save,
    stay(on: boolean) {
      if (on) {
        return change(() => {
          const before = file.stay
          file.stay = true
          return () => (file.stay &&= before)
        })
      }
      file.stay = false
      file.shares = {}
      return out()
    },
    staying: () => file.stay,
    /** The port of this address before the restart: the other computers look for it there. */
    port(address: string) {
      const known = Object.values(file.shares).filter((s) => s.address === address && s.port)
      // One that was stopped may still name a port from before.
      const last = (known.find((s) => s.on) ?? known.at(-1))?.port
      return Number.isInteger(last) && last! > 1023 && last! < 65536 ? last! : 0
    },
    kept: (run: string) => (Object.hasOwn(file.shares, run) ? file.shares[run] : undefined),
    /** Remembers a share for the next start; nothing without the switch. */
    async keep(run: string, share?: Kept) {
      if (file.stay) {
        if (share) {
          file.shares[run] = share
        } else {
          delete file.shares[run]
        }
        await out()
      }
    },
    /** What is shared again by itself after a restart: only where somebody could come in by trust. */
    again: () =>
      file.stay && Object.entries(file.devices).some(([id, d]) => find(id, d.key))
        ? Object.entries(file.shares).filter(([, s]) => s.on)
        : [],
    state: (): TrustState => ({
      password: !!file.password,
      stay: file.stay,
      devices: Object.entries(file.devices).map(([id, d]) => {
        const { name, write, added, ends, last } = d
        return { id, name, write, added, ends, last }
      }),
      visits: file.visits,
      fresh: file.visits.filter((v) => v.at > file.seen).length,
      clock: back()
    })
  }
}
export type Trust = ReturnType<typeof trustStore>

import { runProcess } from '@orca/process-host'
import { recorder, helperDiagnostic } from './signals'
import { inspectNative } from './native-launch'
import { inspectDisplay } from './message-display'
import { cli, probe } from './runtime'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { accessSync, constants, chmodSync, existsSync, unlinkSync, lstatSync } from 'node:fs'
import type { OnDelivery } from './news'
import type { Chat, View } from './shared'

export const requestLimit = 256 * 1024

export function tooLong(bytes: number) {
  const kb = Math.ceil(bytes / 1024)
  return `This request is ${kb} KB; the most is ${requestLimit / 1024} KB. Put the long text in a file and pass its path.`
}

export function serve(
  path: string,
  execute: (args: string[], caller: string | undefined, delivered: OnDelivery) => Promise<unknown>
) {
  if (process.platform !== 'win32' && existsSync(path)) {
    if (!lstatSync(path).isSocket()) {
      throw new Error('Director socket path occupied')
    }
    unlinkSync(path)
  }
  const server = createServer((socket) => {
    const receipts: ((sent: boolean) => void)[] = []
    const settle = (sent: boolean) => {
      for (const done of receipts.splice(0)) {
        done(sent)
      }
    }
    socket.once('close', () => settle(false))
    let line = ''
    let seen = 0
    let refused = false
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      if (refused) {
        return
      }
      line += chunk
      seen += Buffer.byteLength(chunk)
      if (seen > requestLimit) {
        refused = true
        line = ''
        socket.end(JSON.stringify({ ok: false, error: tooLong(seen) }))
        return
      }
      if (!line.includes('\n')) {
        return
      }
      socket.pause()
      void Promise.resolve()
        .then(() => {
          const input = JSON.parse(line)
          if (
            !Array.isArray(input.args) ||
            !input.args.every((x: unknown) => typeof x === 'string')
          ) {
            throw new Error('Invalid arguments')
          }
          return execute(input.args, input.caller, (done) => {
            if (socket.destroyed) {
              done(false)
            } else {
              receipts.push(done)
            }
          })
        })
        .then((result) => {
          const reply = JSON.stringify({ ok: true, result })
          socket.once('finish', () => settle(!!result))
          socket.end(reply)
        })
        .catch((error) => socket.end(JSON.stringify({ ok: false, error: String(error) })))
    })
  })
  server.listen(path, () => {
    if (process.platform !== 'win32') {
      chmodSync(path, 0o600)
    }
  })
  return server
}
export function flags(args: string[]) {
  const opts = new Map<string, string>()
  const every: [string, string][] = []
  for (let i = 0; i < args.length; i++) {
    const name = args[i]
    if (name === '--json') {
      continue
    }
    if (name === '--force' && (!args[i + 1] || args[i + 1].startsWith('--'))) {
      throw new Error('Write --force yes.')
    }
    // `--waits ""` and `--after ""` clear what they set; `--clear-wait` needs no value.
    if (CLEARING.has(name) && (args[i + 1] === undefined || args[i + 1].startsWith('--'))) {
      opts.set(name, name === '--clear-wait' ? 'yes' : '')
      continue
    }
    const value = args[++i]
    if (CLEARING.has(name) && name !== '--clear-wait' && value?.trim() === '') {
      opts.set(name, '')
      continue
    }
    if (!name.startsWith('--') || !value?.trim() || value.startsWith('--')) {
      throw new Error(`Missing value for ${name}`)
    }
    opts.set(name, value.trim())
    every.push([name, value.trim()])
  }
  const arg = (name: string, required = true) => {
    const value = opts.get(`--${name}`)
    if (!value && required) {
      throw new Error(`Missing --${name}`)
    }
    return value ?? ''
  }
  /** Every value of a flag that may be said more than once. */
  const all = (name: string) => every.filter((x) => x[0] === `--${name}`).map((x) => x[1])
  /** Given at all, also empty: `--waits ""` is a clear, not a missing flag. */
  return Object.assign(arg, { has: (name: string) => opts.has(`--${name}`), all })
}
const CLEARING = new Set(['--waits', '--after', '--clear-wait'])
export const help = {
  command: 'director orchestration',
  examples: [
    'help',
    'resources --json',
    'models --json',
    'checklist --json',
    'checklist --doing "words of the item" --progress "Reading"',
    'checklist --ready "words of the item" --proof "How it was checked"',
    'checklist --started "words of the item"',
    'checklist --failed "words of the item" --proof "What is wrong"',
    'checklist --link "words of the item" --agent "Review"',
    'checklist --unlink "words of the item" --agent "Review"',
    'checklist --waits "Sam: the price" --item "words of the item"',
    'checklist --clear-wait "words of the item"',
    'checklist --after "words of the first item" --item "words of the item"',
    'checklist --done "words of the item" --proof "Checked the real thing"',
    'checklist --release "1.4" --take next',
    'checklist --add "Read the notes" --set doing',
    'checklist --area "Review" --add "Read the notes" --why "Check changes" --done-when "Reviewed"',
    'checklist --id ID --set open',
    'checklist --id ID --drop yes',
    'worker-start --task-title "Review" --spec "Check the change" --item "words of its item" --item "a second one"',
    'worker-start --task-title "Budget" --spec "Add March" --files "Budget.xlsx, notes/"',
    'worker-start --task-title "Review" --spec "Read the notes" --reads yes',
    'heavy -- npm test',
    'team-size --at-most 4',
    'go-hold --minutes 10',
    'worker-move --name "Review" --under "Web site"',
    'worker-message --name "Review" --spec "Report progress"',
    'worker-stop --name "Review" --reason "Finished"',
    'team --json',
    'team --name "Review"',
    'worker-done --result "What you did and found"',
    'worker-done --result "Built and tested" --in COMMIT --proof "Test passed"',
    'task-update --note "Checking the notes"',
    'manager-start --name "Review" --spec "Check changes"',
    'manager-attach --name "Research" --session SESSION_ID',
    'manager-message --name "Review" --spec "Report progress"',
    'manager-message --name "Review" --spec "Check progress" --every-minutes 15 --count 32',
    'manager-pause --name "Review"',
    'manager-resume --name "Review"',
    'manager-reload --name "Review"',
    'manager-stop --name "Review" --force yes',
    'manager-rename --name "Review" --to "Checks"',
    'manager-remove --name "Review" --force yes',
    'checklist --area "Review" --manager "Checks"'
  ],
  notes: [
    'Directly under the Director stand only managers, one per subject, each with its own checklist section. A subject is what the person would call one: School, Marketing, Customer 1. A single task is never a subject: it goes to the manager of its subject, small ones too, and that manager gives it to a helper.',
    'Every manager- command also works for a helper, and takes --id instead of --name.',
    'The Director can use them for any agent under it, a manager for its own helpers.',
    'Managers bring work together: they split what the Director asks between helpers, pass on what one helper needs from another, join the results and report back. The work itself, small jobs included, is for helpers.',
    'Pause closes the program and keeps its place. Resume goes on where it was. Stop also drops its waiting messages and timer. Remove takes it off the map. The checklist and the saved chat always stay.',
    'A helper that changes a git project works in its own copy and branch: join the branch, then Director removes the copy. Elsewhere one helper at a time changes a file or folder: name them with --files, or the whole folder is meant.',
    'A start waits by itself when the computer is full or its files are taken, and starts when it can: do not start it again.',
    '--force yes is needed to stop or remove an agent that is working, and gets one that is stuck to obey.'
  ]
}
export function guidance(op: string, error: unknown) {
  const message = error instanceof Error ? error.message : 'Command failed.'
  const example = help.examples.find((x) => x.startsWith(`${op} `)) ?? 'help'
  return new Error(`${message} Try director orchestration ${example}`)
}

export const helperError = 'Director’s helper did not start.'

export function verify(cli: string) {
  try {
    if (!lstatSync(cli).isFile()) {
      throw new Error('Invalid helper path')
    }
    accessSync(cli, constants.X_OK)
  } catch {
    recorder('startup')('helper missing or not executable')
    throw new Error(helperError)
  }
}

export async function preflight(view: View, probes: Set<string>, timeoutMs = 12000) {
  verify(cli)
  const director = view.board.nodes[0]
  if (director?.interactive) {
    await inspectNative(view.folder, director.agent)
  }
  if (view.available.includes('claude')) {
    await inspectDisplay(view.folder)
  }
  const key = randomUUID()
  const record = recorder('startup')
  probes.add(key)
  try {
    const r = await runProcess({ ...probe(key, view.folder), timeoutMs })
    if (r.code === 0 && r.stdout.trim() === JSON.stringify(view.board.run)) {
      record('helper ping passed')
      return
    }
    record(
      helperDiagnostic(r.stderr) ??
        (r.timedOut ? 'helper ping timed out' : `helper ping mismatch, exit ${r.code}`)
    )
  } catch (err) {
    record(`helper spawn failed ${(err as NodeJS.ErrnoException).code ?? ''}`)
  } finally {
    probes.delete(key)
  }
  throw new Error(helperError)
}

export function schedule(target: Chat, text: string, arg: ReturnType<typeof flags>) {
  const when = arg('at', false)
  const repeat = arg('every-minutes', false)
  if (repeat || arg('count', false)) {
    const interval = Number(repeat) * 60000
    const left = Number(arg('count', false))
    if (
      when ||
      target.wake ||
      !Number.isInteger(interval) ||
      interval < 900000 ||
      interval > 86400000 ||
      !Number.isInteger(left) ||
      left < 1 ||
      left > 96
    ) {
      throw new Error(
        'Use manager-message with --every-minutes 15 to 1440 and --count 1 to 96 when no timer is pending.'
      )
    }
    target.wake = { at: Date.now() + interval, interval, left, text }
    return true
  } else if (when) {
    const at = Date.parse(when)
    if (!Number.isFinite(at) || at <= Date.now() || target.wake) {
      throw new Error('Choose a future ISO time with no pending timer.')
    }
    target.wake = { at, text }
    return true
  }
  return false
}

import { runProcess } from '@director/process-host'
import { critical, recorder, helperDiagnostic } from './signals'
import { inspectNative } from './native-launch'
import { inspectDisplay } from './message-display'
import { cli, probe } from './runtime'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { accessSync, constants, chmodSync, existsSync, unlinkSync, lstatSync } from 'node:fs'
import { agentJson, untagged } from './quoted'
import type { View } from './shared'

export const requestLimit = 256 * 1024

export function tooLong(bytes: number) {
  const kb = Math.ceil(bytes / 1024)
  return `This request is ${kb} KB; the most is ${requestLimit / 1024} KB. Put the long text in a file and pass its path.`
}

export function serve(
  path: string,
  execute: (args: string[], caller: string | undefined) => Promise<unknown>
) {
  if (process.platform !== 'win32' && existsSync(path)) {
    if (!lstatSync(path).isSocket()) {
      throw new Error('Director socket path occupied')
    }
    unlinkSync(path)
  }
  const server = createServer((socket) => {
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
          return execute(input.args, input.caller)
        })
        .then((result) => socket.end(agentJson({ ok: true, result })))
        .catch((error) => socket.end(JSON.stringify({ ok: false, error: untagged(String(error)) })))
    })
  })
  server.listen(path, () => {
    if (process.platform !== 'win32') {
      chmodSync(path, 0o600)
    }
  })
  return server
}
const ONE = ['name', 'id', 'force', 'reason']
const START = 'name task-title spec agent model exact effort item add under files reads'.split(' ')
const REOPEN = [...ONE, 'model', 'exact', 'effort']
/**
 * What each command about an agent takes, and the only place that says so. One it does not know was
 * swallowed, and nobody saw it. command-options.test.ts holds this, the instructions and the code together:
 * `files`, `reads` and `reason` are written by every agent for the one who reads the command.
 */
export const TAKES: Record<string, string[]> = {
  start: START,
  reload: REOPEN,
  resume: REOPEN,
  continue: REOPEN,
  pause: ONE,
  stop: ONE,
  remove: ONE,
  rename: [...ONE, 'to'],
  move: [...ONE, 'under']
}
export function knownOptions(op: string, given: string[]) {
  const takes = TAKES[op.replace(/^(?:manager|worker|agent)-/, '')]
  const unknown = takes && given.find((name) => !takes.includes(name.slice(2)))
  if (unknown) {
    throw new Error(
      `${op} does not know ${unknown}, so nothing was done. It takes ${takes.map((x) => `--${x}`).join(', ')}.`
    )
  }
}
export function flags(args: string[]) {
  const opts = new Map<string, string>()
  const every: [string, string][] = []
  for (let i = 0; i < args.length; i++) {
    const name = args[i]
    if (name === '--json') {
      continue
    }
    if (name === '--no-task') {
      opts.set(name, 'yes')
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
  return Object.assign(arg, {
    has: (name: string) => opts.has(`--${name}`),
    all,
    names: () => [...opts.keys()]
  })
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
    'checklist --progress "Half read" --item "words of the item"',
    'checklist --ready "words of the item"',
    'checklist --ready "words of the item" --release "1.4" --proof "How it was checked"',
    'checklist --started "words of the item"',
    'checklist --failed "words of the item" --proof "What is wrong"',
    'checklist --link "words of the item" --agent "Review"',
    'checklist --unlink "words of the item" --agent "Review"',
    'checklist --waits "Sam: the price" --item "words of the item"',
    'checklist --clear-wait "words of the item"',
    'checklist --after "words of the first item" --item "words of the item"',
    'checklist --done "words of the item" --proof "What you saw"',
    'checklist --release "1.4" --take next',
    'checklist --release "1.4" --live yes',
    'checklist --add "Read the notes" --set doing',
    'checklist --add "Read the notes" --manager "Review"',
    'checklist --task-of "Read the notes" --message 1',
    'checklist --no-task --message 2',
    'checklist --area "Review" --add "Read the notes" --why "Check changes" --done-when "Reviewed"',
    'checklist --id ID --set open',
    'checklist --id ID --drop yes',
    'worker-start --task-title "Review" --spec "Check the change" --item "words of its item" --item "a second one"',
    'heavy -- npm test',
    'worker-move --name "Review" --under "Web site"',
    'worker-resume --name "Review"',
    'worker-stop --name "Review" --reason "Finished"',
    'team --json',
    'team --name "Review"',
    'worker-done --result "What you did and found"',
    'worker-done --result "Built and tested" --in COMMIT --proof "Test passed"',
    'manager-start --name "Review" --spec "Check changes"',
    'manager-pause --name "Review"',
    'manager-resume --name "Review"',
    'manager-reload --name "Review" --effort xhigh',
    'manager-stop --name "Review" --force yes',
    'manager-rename --name "Review" --to "Checks"',
    'manager-remove --name "Review" --force yes',
    'checklist --area "Review" --manager "Checks"'
  ],
  notes: [
    'Director delivers nothing. Claude agents write to each other with their own SendMessage and ListAgents tools.',
    'A GPT helper runs in Codex and cannot write to you: name a file in its task for the whole answer.',
    'Write to it again with the command of Codex itself: codex queue --thread ID --message "text". team --name "Name" shows the ID as thread.',
    'After an interruption look at the helper before sending again.',
    'worker-resume opens a paused helper or one that has yet to start. A start waits for room and shows the reason. A request larger than the computer can allow is refused.',
    'heavy -- queues a build or a test and runs it at low priority when its turn comes and memory is available. If memory cannot be checked for a minute, it reports the cause and exits.',
    'Every manager- command also works for a helper, and takes --id instead of --name.',
    'The Director can control any agent under it. Managers can control their own helpers.',
    'Pause closes the program and keeps its chat. Stop also clears unread messages for a manager. Remove takes an agent off the map and keeps its saved chat and checklist.',
    'manager-reload and manager-resume take --model ID and --effort LEVEL too. team --json shows what each agent runs with.',
    'Add --force yes to stop or remove an agent while it is working.',
    'Reload waits for helpers of the chat itself and for its heavy build or test; --force yes stops them. Other commands it left running end, and the new chat is told which.'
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
    critical('helper failed', 'commands')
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
    critical('helper failed', 'commands')
    record(
      helperDiagnostic(r.stderr) ??
        (r.timedOut ? 'helper ping timed out' : `helper ping mismatch, exit ${r.code}`)
    )
  } catch (err) {
    record(`helper spawn failed ${(err as NodeJS.ErrnoException).code ?? ''}`)
    critical('helper failed', 'commands', err)
  } finally {
    probes.delete(key)
  }
  throw new Error(helperError)
}

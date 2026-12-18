import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { chmodSync, existsSync, unlinkSync, lstatSync } from 'node:fs'
import type { Board, Chat } from './shared'

export function serve(
  path: string,
  execute: (args: string[], caller?: string) => Promise<unknown>
) {
  if (process.platform !== 'win32' && existsSync(path)) {
    if (!lstatSync(path).isSocket()) {
      throw new Error('Director socket path occupied')
    }
    unlinkSync(path)
  }
  const server = createServer((socket) => {
    let line = ''
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      line += chunk
      if (line.length > 65536) {
        socket.destroy()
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
        .then((result) => socket.end(JSON.stringify({ ok: true, result })))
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
  for (let i = 0; i < args.length; i++) {
    const name = args[i]
    if (name === '--json') {
      continue
    }
    if (name === '--force') {
      opts.set(name, 'true')
      continue
    }
    const value = args[++i]
    if (!name.startsWith('--') || !value?.trim() || value.startsWith('--')) {
      throw new Error(`Missing value for ${name}`)
    }
    opts.set(name, value.trim())
  }
  return (name: string, required = true) => {
    const value = opts.get(`--${name}`)
    if (!value && required) {
      throw new Error(`Missing --${name}`)
    }
    return value ?? ''
  }
}
export const help = {
  command: 'director orchestration',
  examples: [
    'help',
    'resources --json',
    'models --json',
    'worker-stop --id ID --reason "Finished"',
    'manager-start --name "Review" --spec "Check changes"',
    'checklist --id ID --revision 0 --drop yes',
    'worker-start --task-title "Review" --spec "Check the change"',
    'checklist --json',
    'checklist --area "Review" --add "Read patch" --why "Check changes" --done-when "Reviewed"',
    'checklist --id ID --revision 0 --set doing --progress "Reading"',
    'checklist --id ID --revision 1 --set done --proof "Reviewed"',
    'task-update --note "Checking the patch"',
    'manager-message --name "Review" --spec "Report progress"',
    'manager-remove --name "Review"'
  ]
}
export function checklist(board: Board, n: Chat, arg: ReturnType<typeof flags>) {
  const id = arg('id', false)
  if (id) {
    const t = board.areas.flatMap((a) => a.checks).find((x) => x.id === id)
    if (!t || Number(arg('revision')) !== t.revision) {
      throw new Error('Read the current checklist and revision.')
    }
    if (id.startsWith('todos-')) {
      throw new Error('Use the program’s own todo tool to edit this item.')
    }
    if (arg('drop', false) === 'yes') {
      for (const area of board.areas) {
        area.checks = area.checks.filter((x) => x !== t)
      }
      return { dropped: id }
    }
    const state = arg('set')
    if (state !== 'doing' && state !== 'done' && state !== 'open') {
      throw new Error('Invalid state')
    }
    t.proof = state === 'done' ? arg('proof') : undefined
    t.completed = state === 'done' ? Date.now() : undefined
    t.progress = arg('progress', false) || t.progress
    t.state = state
    t.revision++
    t.updated = Date.now()
    return t
  }
  const text = arg('add', false)
  if (!text) {
    return board.areas
  }
  const name = arg('area')
  const owner = arg('assign', false) || n.id
  if (!board.nodes.some((x) => x.id === owner)) {
    throw new Error('Unknown assignee')
  }
  const item = {
    id: randomUUID(),
    text,
    state: 'open' as const,
    why: arg('why'),
    doneWhen: arg('done-when'),
    files: arg('files', false),
    assignee: owner,
    created: Date.now(),
    revision: 0
  }
  let area = board.areas.find((a) => a.name === name)
  if (!area) {
    const manager = board.nodes.find((x) => x.depth === 1 && x.name === name && !x.archived)
    area = {
      id: randomUUID(),
      name,
      manager: manager?.id ?? (n.depth === 1 ? n.id : (n.parent ?? undefined)),
      checks: []
    }
    board.areas.push(area)
  }
  area.checks.push(item)
  return item
}

export function guidance(op: string, error: unknown) {
  const message = error instanceof Error ? error.message : 'Command failed.'
  const example = help.examples.find((x) => x.startsWith(`${op} `)) ?? 'help'
  return new Error(`${message} Try director orchestration ${example}`)
}

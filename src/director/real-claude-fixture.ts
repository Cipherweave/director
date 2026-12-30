// The real Claude Code under the app's own sessions and its real terminal owner and hooks, against a
// stand-in for Claude's server on this computer: an empty home, a made-up key, no plan. Used by
// real-claude.test.ts only. DIRECTOR_HOST is the built config/agent-map/host, named `director`.
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import http from 'node:http'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signal } from './program-events'
import { setRelayHandler } from './hook-relay'

const KEY = 'sk-ant-api03-madeup-0000000000000000000000000000000000000000'
type Block = { type: string; [k: string]: unknown }
type Ask = { chat: string; main: boolean; sub: boolean; all: string; tail: string }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** What a chat reports when its words ask for it: long, with signs that programs mark up. */
export const reportOf = (mark: string, size: number) =>
  `BEGIN-${mark} “ü” 🚀 <b>&</b> "q" \\ \n${Array.from({ length: size / 9 }, (_, i) => `${mark}${String(i).padStart(6, '0')}`).join(' ')}\nEND-${mark}`
/** What both stand-ins answer to these words: a report, or what a reload asks for. */
export function wished(words: string) {
  const [, mark, size] = /DO:report:([A-Za-z0-9]+):(\d+)/.exec(words) ?? []
  return mark
    ? reportOf(mark, Number(size))
    : words.includes('You were just reloaded. Here are your notes:')
      ? 'Reloaded, ready.'
      : /Director is about to reload this chat|Write your notes|End of notes/.test(words)
        ? 'Still owed:\n- none\nDecisions:\n- none\nRules:\n- none\n\nEnd of notes.'
        : undefined
}

export function world(data?: string) {
  const dir = mkdtempSync(join(process.env.DIRECTOR_TEST_ROOT ?? tmpdir(), 'real-'))
  const [home, config, run] = ['home', 'config', 'run'].map((name) => join(dir, name))
  ;[home, config, run].forEach((path) => mkdirSync(path, { mode: 0o700 }))
  process.env.CLAUDE_CONFIG_DIR = process.env.DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR = config
  const asks: Ask[] = []
  const held: { ms: number; hook: string }[] = []
  // The longest time this process stood still, and how much of it was its own work.
  const stood = { ms: 0, own: 0 }
  let [last, cpu] = [Date.now(), process.cpuUsage()]
  const pulse = setInterval(() => {
    const [now, used] = [Date.now(), process.cpuUsage(cpu)]
    if (now - last > stood.ms) {
      Object.assign(stood, { ms: now - last, own: (used.user + used.system) / 1000 })
    }
    ;[last, cpu] = [now, process.cpuUsage()]
  }, 50)
  const running = new Map<string, ReturnType<typeof spawn>>()
  const tokens = new Map<string, string>()
  /** What a test does to the hooks of one chat on their way into the app. */
  const bend = new Map<string, (hook: { inbox?: { socket: string; token: string } }) => void>()
  /** Chats that are opened with every permission given. */
  const bypass = new Set<string>()
  const projects: Record<string, object> = {}

  async function reply(req: http.IncomingMessage, res: http.ServerResponse, body: string) {
    const [, chat = '', rest = ''] = /^\/chat\/([^/]+)(.*)$/.exec(req.url ?? '') ?? []
    if (!rest.includes('/v1/messages') || rest.includes('count_tokens')) {
      res.end(rest.includes('count') ? '{"input_tokens":10}' : '{}')
      return
    }
    const ask = JSON.parse(body)
    const rows: { role: string; content: string | Block[] }[] = ask.messages
    const main = (ask.tools?.length ?? 0) > 3
    const sub = JSON.stringify(rows[0]).includes('SUBTASK')
    const tail = rows.slice(rows.findLastIndex((m) => m.role === 'assistant') + 1)
    const text = JSON.stringify(tail)
    const ended = tail.some(
      (m) => Array.isArray(m.content) && m.content.some((x) => x.type === 'tool_result')
    )
    asks.push({ chat, main, sub, all: JSON.stringify(rows), tail: text })
    const wish = ended ? undefined : /DO:(\w+)/.exec(text)?.[1]
    const tool = (name: string, input: object): Block => ({
      type: 'tool_use',
      id: `toolu_${Math.random().toString(36).slice(2, 12)}`,
      name,
      input
    })
    const wait = (s: number) =>
      tool('Bash', { command: `python3 -c "import time;time.sleep(${s})"`, description: 'wait' })
    let out: Block[] = [{ type: 'text', text: `REPLY${asks.length}` }]
    let slow = 0
    if (text.includes('DO:slowly')) {
      out = [{ type: 'text', text: `<summary>${'word '.repeat(60)}</summary>` }]
      slow = 10000
    } else if (!main) {
      out = [{ type: 'text', text: 'ok' }]
    } else if (!ended && wished(text)) {
      out = [{ type: 'text', text: wished(text)! }]
    } else if (sub && !ended) {
      out = [wait(9)]
    } else if (wish === 'sleep') {
      out = [wait(12)]
    } else if (wish === 'halt') {
      out = [wait(90)]
    } else if (wish === 'long') {
      out = [{ type: 'text', text: 'word '.repeat(60) }]
      slow = 10000
    } else if (wish === 'eight') {
      out = Array.from({ length: 8 }, (_, i) =>
        tool('Agent', {
          description: `helper ${i}`,
          prompt: `SUBTASK ${i}`,
          subagent_type: 'general-purpose',
          run_in_background: true
        })
      )
    } else if (wish === 'ask') {
      out = [tool('Bash', { command: 'touch made.txt', description: 'make' })]
    } else if (wish === 'menu') {
      const options = ['Red', 'Blue'].map((label) => ({ label, description: label }))
      const question = { question: 'Which colour?', header: 'Colour', multiSelect: false, options }
      out = [tool('AskUserQuestion', { questions: [question] })]
    }
    const stop = out.some((x) => x.type === 'tool_use') ? 'tool_use' : 'end_turn'
    const message = {
      id: `msg_${Math.random().toString(36).slice(2)}`,
      type: 'message',
      role: 'assistant',
      model: ask.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 }
    }
    if (!ask.stream) {
      res.end(JSON.stringify({ ...message, content: out, stop_reason: stop }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message })
    for (const [index, x] of out.entries()) {
      const tooled = x.type === 'tool_use'
      const content_block = tooled ? { ...x, input: {} } : { type: 'text', text: '' }
      send('content_block_start', { index, content_block })
      const parts = tooled ? [JSON.stringify(x.input)] : String(x.text).match(/.{1,25}/gs)!
      for (const part of parts) {
        const delta = tooled
          ? { type: 'input_json_delta', partial_json: part }
          : { type: 'text_delta', text: part }
        send('content_block_delta', { index, delta })
        await sleep(slow / parts.length)
      }
      send('content_block_stop', { index })
    }
    const delta = { stop_reason: stop, stop_sequence: null }
    send('message_delta', { delta, usage: { output_tokens: 5 } })
    send('message_stop', {})
    res.end()
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => void reply(req, res, body).catch(() => res.destroy()))
  })
  setRelayHandler(async (args, token) => {
    const start = Date.now()
    const chat = [...tokens].find((x) => x[1] === token)?.[0] ?? ''
    const hook = JSON.parse(args[1])
    bend.get(chat)?.(hook)
    signal(token, JSON.stringify(hook))
    held.push({ ms: Date.now() - start, hook: `${chat} ${hook.hook_event_name}` })
  })
  /** Takes every line and does nothing with it. */
  const deaf = createServer((c) => void c.resume().on('error', () => undefined))
  const port = () => (server.address() as AddressInfo).port
  return {
    asks,
    held,
    stood,
    dir,
    bend,
    bypass,
    deaf: join(run, 'deaf.sock'),
    /** Ends the owner of one chat as a crash would; Claude goes with it. */
    kill: (chat: string) => running.get(chat)?.kill('SIGKILL'),
    /** Claude itself, the child of that owner. */
    claude: (chat: string) => {
      const tasks = `/proc/${running.get(chat)!.pid}/task`
      const pid = readdirSync(tasks)
        .flatMap((id) => readFileSync(`${tasks}/${id}/children`, 'utf8').trim().split(' '))
        .map(Number)
        .find((n) => n > 1)
      // A signal to "0" would go to this test itself.
      if (!pid) {
        throw new Error('No Claude under its owner')
      }
      return pid
    },
    async open(chats: string[]) {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      await new Promise<void>((done) => deaf.listen(join(run, 'deaf.sock'), done))
      for (const chat of chats) {
        mkdirSync(join(dir, chat))
        projects[join(dir, chat)] = {
          hasTrustDialogAccepted: true,
          hasCompletedProjectOnboarding: true
        }
      }
      writeFileSync(
        join(config, '.claude.json'),
        JSON.stringify({
          hasCompletedOnboarding: true,
          bypassPermissionsModeAccepted: true,
          theme: 'dark',
          lastOnboardingVersion: '2.1.357',
          numStartups: 5,
          customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
          projects
        })
      )
    },
    async close() {
      clearInterval(pulse)
      running.forEach((p) => p.kill('SIGKILL'))
      setRelayHandler(undefined)
      server.close()
      deaf.close()
      server.closeAllConnections()
      // The app still writes a last file or two, and would make the folder anew.
      await sleep(1500)
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
    /** What the app starts: its own terminal owner, as for a chat in Ubuntu, with an empty home. */
    launch(folder: string, _agent: string, args: readonly string[], mode: string, token = '') {
      const chat = folder.split('/').at(-1)!
      tokens.set(chat, token)
      const at = (flag: string) => args[args.indexOf(flag) + 1]
      const settings = {
        ...JSON.parse(at('--settings')),
        permissions: { allow: ['Bash(python3 *)', 'Agent'], ask: ['Bash(touch *)'] },
        spinnerTipsEnabled: false
      }
      const session = args.includes('--resume') ? '--resume' : '--session-id'
      const child = spawn(
        process.env.DIRECTOR_HOST!,
        [
          '--host',
          mode,
          'guest',
          'claude',
          '--permission-mode',
          bypass.has(chat) ? 'bypassPermissions' : 'default',
          '--model',
          'claude-sonnet-5-6',
          '--settings',
          JSON.stringify(settings),
          session,
          at(session)
        ],
        {
          cwd: folder,
          stdio: 'pipe',
          env: {
            PATH: process.env.PATH,
            HOME: home,
            CLAUDE_CONFIG_DIR: config,
            XDG_RUNTIME_DIR: run,
            TMPDIR: run,
            LANG: 'C.UTF-8',
            SHELL: '/bin/bash',
            USER: 'tester',
            DIRECTOR_FOLDER: folder,
            DIRECTOR_DATA: data ?? dir,
            DIRECTOR_CALLER: token,
            DIRECTOR_HOOK_RELAY: '1',
            DIRECTOR_WINDOWS: '/bin/false',
            ANTHROPIC_API_KEY: KEY,
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${port()}/chat/${chat}`,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            DISABLE_AUTOUPDATER: '1',
            DISABLE_TELEMETRY: '1'
          }
        }
      )
      running.set(chat, child)
      child.once('exit', () => running.get(chat) === child && running.delete(chat))
      return child
    },
    /** Everything the saved chats of one folder hold. */
    saved(chat: string) {
      const base = join(config, 'projects')
      return (existsSync(base) ? readdirSync(base) : [])
        .filter((d) => d.endsWith(`-${chat}`))
        .flatMap((d) => readdirSync(join(base, d)).map((f) => join(base, d, f)))
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n')
    }
  }
}

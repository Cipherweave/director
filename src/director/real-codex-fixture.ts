// The real Codex under the app's own sessions and its real terminal owner and hooks, against a
// stand-in for its server on this computer: an empty home, no account, nothing paid. Used by
// real-codex.test.ts only. DIRECTOR_HOST is the built config/agent-map/host, named `director`;
// DIRECTOR_CODEX is the folder that holds the `codex` to try. DIRECTOR_CODEX_HOME is a signed-in home
// for the case "signed in" alone: it asks the real server a few words.
import { spawn } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signal } from './program-events'
import { setRelayHandler } from './hook-relay'
import { wished } from './real-claude-fixture'

type Item = { type: string; [k: string]: unknown }
type Ask = { chat: string; all: string; tail: string; tools: string[] }
/** No shell around it is left: Codex's own replaces itself with the one program it was asked for. */
const LEFT = `python3 -c 'import time; time.sleep(20)' pytest`
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function world(data?: string) {
  const dir = mkdtempSync(join(process.env.DIRECTOR_TEST_ROOT ?? tmpdir(), 'codex-'))
  const [home, own, run] = ['home', 'codex', 'run'].map((name) => join(dir, name))
  ;[home, own, run].forEach((path) => mkdirSync(path, { mode: 0o700 }))
  const signed = process.env.DIRECTOR_CODEX_HOME
  const codex = signed ?? own
  process.env.CODEX_HOME = process.env.DIRECTOR_MAP_TERMINAL_CODEX_HOME = codex
  // Room enough, whatever else this computer does: a new chat would wait for it.
  const ram = { free: 20 * 1024 ** 3, total: 32 * 1024 ** 3 }
  process.env.APP_TEST_COMPUTER = join(dir, 'computer.json')
  writeFileSync(
    process.env.APP_TEST_COMPUTER,
    JSON.stringify({ memory: ram, wsl: ram, windows: ram })
  )
  const asks: Ask[] = []
  let opened = 0
  const running = new Map<string, ReturnType<typeof spawn>>()
  const tokens = new Map<string, string>()

  async function reply(req: http.IncomingMessage, res: http.ServerResponse, body: string) {
    const [, chat = '', rest = ''] = /^\/chat\/([^/]+)(.*)$/.exec(req.url ?? '') ?? []
    if (req.method !== 'POST' || !rest.startsWith('/responses') || rest.includes('compact')) {
      res.writeHead(404).end('{}')
      return
    }
    const ask = JSON.parse(body)
    const rows: Item[] = ask.input
    const last = rows.at(-1)!
    const ended = last.type.endsWith('_output')
    const tools: string[] = (ask.tools ?? []).map((t: { name?: string; type: string }) =>
      String(t.name ?? t.type)
    )
    const said = rows.findLastIndex((r) => r.role === 'assistant' || r.type.endsWith('_call'))
    const tail = JSON.stringify(rows.slice(said + 1))
    asks.push({ chat, tools, all: JSON.stringify(rows), tail })
    const wish = ended ? undefined : /DO:(\w+)/.exec(JSON.stringify(last))?.[1]
    const run = (cmd: string, more: object = {}): Item => {
      const call_id = `call_${asks.length}`
      if (!tools.length) {
        // Since 0.180 the newer models get one tool, and write what it is to run.
        const input = `text(await tools.exec_command(${JSON.stringify({ cmd, yield_time_ms: 30000, ...more })}))`
        return { type: 'custom_tool_call', name: 'exec', namespace: 'functions', call_id, input }
      }
      if (tools.includes('exec_command')) {
        const args = { cmd, yield_time_ms: 30000, ...more }
        return {
          type: 'function_call',
          name: 'exec_command',
          call_id,
          arguments: JSON.stringify(args)
        }
      }
      const args = { command: cmd, timeout_ms: 60000, ...more }
      return {
        type: 'function_call',
        name: 'shell_command',
        call_id,
        arguments: JSON.stringify(args)
      }
    }
    const say = (text: string): Item => ({
      type: 'message',
      role: 'assistant',
      id: `msg_${asks.length}`,
      content: [{ type: 'output_text', text }]
    })
    const item =
      wish === 'sleep'
        ? run('sleep 8')
        : wish === 'halt'
          ? run('sleep 90')
          : wish === 'back'
            ? // It answers while the command runs on, as a long test does.
              run(LEFT, { yield_time_ms: 1000 })
            : wish === 'ask'
              ? run('touch made.txt', {
                  sandbox_permissions: 'require_escalated',
                  justification: 'May it make a file?'
                })
              : say((!ended && wished(tail)) || `REPLY${asks.length}`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    const id = `resp_${asks.length}`
    send('response.created', { response: { id } })
    await sleep(wish === 'long' ? 8000 : 300)
    send('response.output_item.done', { output_index: 0, item })
    const usage = {
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 15
    }
    send('response.completed', { response: { id, usage, output: [item] } })
    res.end()
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => void reply(req, res, body).catch(() => res.destroy()))
  })
  setRelayHandler(async (args, token) => signal(token, args[1]))
  return {
    asks,
    dir,
    kill: (chat: string) => running.get(chat)?.kill('SIGKILL'),
    async open(chats: string[]) {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      const { port } = server.address() as AddressInfo
      const trusted = chats.map((chat) => {
        mkdirSync(join(dir, chat), { recursive: true })
        return `[projects."${join(dir, chat)}"]\ntrust_level = "trusted"\n`
      })
      writeFileSync(
        join(own, 'config.toml'),
        [
          'model = "gpt-6.2-sol"\nmodel_provider = "here"\napproval_policy = "on-request"',
          'check_for_update_on_startup = false',
          '[tui]\nscreen_reader_detection_done = true\nrecap_2026_seen = true',
          '[analytics]\nenabled = false',
          `[model_providers.here]\nname = "here"\nwire_api = "responses"\nbase_url = "http://127.0.0.1:${port}/v1"`,
          ...trusted
        ].join('\n')
      )
    },
    async close() {
      running.forEach((p) => p.kill('SIGKILL'))
      setRelayHandler(undefined)
      server.close()
      server.closeAllConnections()
      await sleep(1500)
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
    /** What the app starts: its own terminal owner, as for a chat in Ubuntu, with an empty home. */
    launch(folder: string, _agent: string, args: readonly string[], mode: string, token = '') {
      const chat = folder.split('/').at(-1)!
      const { port } = server.address() as AddressInfo
      const queues = args[0] === 'queue'
      if (!queues) {
        tokens.set(chat, token)
      }
      const at = `model_providers.here.base_url="http://127.0.0.1:${port}/chat/${chat}"`
      // The hooks are the app's own: nobody sits here to trust them, nor the empty folder.
      const more = signed
        ? ['-c', `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`]
        : ['--dangerously-bypass-hook-trust', '-c', at]
      const child = spawn(
        process.env.DIRECTOR_HOST!,
        ['--host', '--start-anyway', mode, 'guest', 'codex', ...args, ...(queues ? [] : more)],
        {
          cwd: folder,
          stdio: 'pipe',
          env: {
            PATH: `${process.env.DIRECTOR_CODEX}:${process.env.PATH}`,
            HOME: signed ? process.env.HOME : home,
            CODEX_HOME: codex,
            XDG_RUNTIME_DIR: run,
            TMPDIR: run,
            LANG: 'C.UTF-8',
            TERM: 'xterm-256color',
            SHELL: '/bin/bash',
            USER: 'tester',
            DIRECTOR_FOLDER: folder,
            DIRECTOR_DATA: data ?? dir,
            DIRECTOR_CALLER: token,
            DIRECTOR_HOOK_RELAY: '1',
            DIRECTOR_WINDOWS: '/bin/false'
          }
        }
      )
      if (process.env.RAW) {
        child.stdout.pipe(createWriteStream(`${process.env.RAW}.${++opened}`))
      }
      if (queues) {
        return child
      }
      running.set(chat, child)
      child.once('exit', () => running.get(chat) === child && running.delete(chat))
      return child
    },
    log: () =>
      existsSync(join(dir, 'signals.log')) ? readFileSync(join(dir, 'signals.log'), 'utf8') : ''
  }
}

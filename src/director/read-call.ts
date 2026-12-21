// One small call to the program an agent runs anyway, with its cheapest model: no tools, no saved
// chat, nothing of the person's own settings. Its answer is only text for read-ask.ts.
import { readFile } from 'node:fs/promises'
import { fileWork, replaceFile } from './file-writer'
import { join } from 'node:path'
import { catalog } from './catalog'
import { launchProgram, providerPath, root, stopProgram } from './runtime'
import type { Program, View } from './shared'

const PATIENCE = 45000
const LARGEST = 400000
const ROLE = 'You read texts and answer with JSON only.'
const SMALL = /(?:^|[-_])(?:haiku|luna|mini|nano)(?:[-_]|$)/i
const OFF = ['shell_tool', 'unified_exec', 'plugins', 'apps', 'multi_agent']

/** The newest small model the program itself lists; none known: the one its sessions use. */
async function small(view: View, agent: Program) {
  const list = await catalog(view, agent).catch(() => [])
  const ids = list.map((m) => m.id).filter((id) => SMALL.test(id))
  const newest = ids.toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  return newest ?? (agent === 'claude' ? 'haiku' : '')
}

export function callArgs(agent: Program, model: string, role: string) {
  return agent === 'claude'
    ? [
        '-p',
        '--output-format',
        'json',
        '--model',
        model,
        '--tools=',
        '--setting-sources=',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--system-prompt',
        ROLE
      ]
    : [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--ignore-rules',
        '-s',
        'read-only',
        '--json',
        ...(model ? ['-m', model] : []),
        ...[
          'model_reasoning_effort="low"',
          'project_doc_max_bytes=0',
          `model_instructions_file=${JSON.stringify(role)}`
        ].flatMap((c) => ['-c', c]),
        ...OFF.flatMap((f) => ['--disable', f]),
        '-'
      ]
}

export type Spent = { in: number; out: number }
/** What the model said and what it took, from the program's own lines. */
export function reply(agent: Program, output: string): { text: string; spent: Spent } | undefined {
  let text = ''
  const spent = { in: 0, out: 0 }
  for (const line of output.split('\n')) {
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const u = row?.usage
    if (agent === 'claude' && row?.type === 'result' && !row.is_error) {
      text = String(row.result ?? '')
    } else if (row?.type === 'item.completed' && row.item?.type === 'agent_message') {
      text = String(row.item.text ?? '')
    }
    if (u) {
      spent.in +=
        (u.input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0)
      spent.out += u.output_tokens ?? 0
    }
  }
  return text ? { text, spent } : undefined
}

/** Several read at once: the file is whole at every moment, and written only once. */
export function roleFile(file: string) {
  return fileWork(file, async () => {
    if ((await readFile(file, 'utf8').catch(() => '')) !== ROLE) {
      await replaceFile(file, ROLE)
    }
  })
}

export type Ask = (agent: Program, folder: string, question: string) => ReturnType<typeof run>
export const caller =
  (view: View): Ask =>
  async (agent, folder, question) =>
    run(agent, folder, question, await small(view, agent))

async function run(agent: Program, folder: string, question: string, model: string) {
  const file = join(root, 'reader.txt')
  if (agent === 'codex') {
    await roleFile(file)
  }
  const child = launchProgram(
    folder,
    agent,
    callArgs(agent, model, providerPath(folder, file)),
    'list'
  )
  return new Promise<ReturnType<typeof reply>>((resolve) => {
    let output = ''
    const finish = () => {
      clearTimeout(timer)
      resolve(reply(agent, output))
    }
    const timer = setTimeout(() => {
      stopProgram(child)
      finish()
    }, PATIENCE)
    timer.unref()
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (output.length < LARGEST) {
        output += data
      }
    })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.on('error', finish).on('close', finish)
    child.stdin.end(question)
  })
}

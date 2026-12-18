import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'
import {
  CLAUDE_MODEL_LIST_ARGS,
  CLAUDE_MODEL_LIST_STDIN,
  parseClaudeModelList
} from '../shared/agent-session/options/model-catalog/claude-model-list-probe'
import { modelLabel, modelError, type Choice, type Program, type View } from './shared'

const lists = new Map<string, Promise<Choice[]>>()
export function catalog(view: View, agent: Program) {
  if (!view.folder || !view.available.includes(agent)) {
    throw new Error('Select an available program and folder.')
  }
  const key = JSON.stringify([view.folder, agent])
  let list = lists.get(key)
  if (!list) {
    list = discover(view.folder, agent).catch(() => [])
    lists.set(key, list)
  }
  return list
}

function discover(folder: string, agent: Program) {
  return new Promise<Choice[]>((resolve) => {
    const claude = agent === 'claude'
    const child = spawnProcess({
      program: join(process.env.ORCA_MAP_ROOT!, 'programs', agent),
      args: claude ? CLAUDE_MODEL_LIST_ARGS : ['app-server', '--listen', 'stdio://'],
      cwd: folder,
      env: { ...process.env },
      stdio: 'pipe'
    })
    let closed = false
    const timer = setTimeout(() => finish([]), 7000)
    function finish(rows: Choice[]) {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timer)
      child.kill()
      resolve(rows.filter((r) => /^[a-z0-9][a-z0-9._:/[\]-]{0,95}$/i.test(r.id)))
    }
    child.on('error', () => finish([])).on('close', () => finish([]))
    child.stdin.on('error', () => finish([]))
    child.stderr.resume()
    const send = (o: object) => child.stdin.write(`${JSON.stringify(o)}\n`)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (closed) {
        return
      }
      if (claude) {
        const rows = parseClaudeModelList(line)
        if (rows.length) {
          finish(rows.map(({ id, label }) => ({ id, label })))
        }
        return
      }
      try {
        const frame = JSON.parse(line)
        if (frame.error) {
          finish([])
        } else if (frame.id === 1 && frame.result) {
          send({ method: 'initialized', params: {} })
          send({ id: 2, method: 'model/list', params: { limit: 100 } })
        } else if (frame.id === 2 && Array.isArray(frame.result?.data)) {
          const rows: Choice[] = []
          for (const item of frame.result.data) {
            const id = item?.model || item?.id
            if (typeof id === 'string' && !item.hidden) {
              rows.push({ id, label: modelLabel(id) })
            }
          }
          finish(rows)
        }
      } catch {
        finish([])
      }
    })
    if (claude) {
      child.stdin.end(CLAUDE_MODEL_LIST_STDIN)
    } else {
      send({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'director', title: 'Director', version: '1.0.0' } }
      })
    }
  })
}

export async function validateModel(view: View, agent: Program, id: string) {
  const error = modelError(agent, id, await catalog(view, agent))
  if (error) {
    throw new Error(error)
  }
}

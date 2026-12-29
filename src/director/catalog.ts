import { createInterface } from 'node:readline'
import { launchProgram, stopProgram } from './runtime'
import {
  CLAUDE_MODEL_LIST_ARGS,
  CLAUDE_MODEL_LIST_STDIN,
  parseClaudeModelList
} from '../shared/agent-session/options/model-catalog/claude-model-list-probe'
import { patience } from './start-aside'
import {
  efforts,
  known,
  modelLabel,
  modelError,
  type Choice,
  type Program,
  type View
} from './shared'

/** A program may be updated while the app is open: its list is asked for again after so long. */
const VALID = 60000
type List = { at: number; rows: Promise<Choice[]> }
const lists = new Map<string, List>()
export function catalog(view: View, agent: Program) {
  if (!view.folder || !view.available.includes(agent)) {
    throw new Error('Select an available program and folder.')
  }
  const key = JSON.stringify([view.folder, agent, view.wsl])
  const last = lists.get(key)
  if (last && Date.now() - last.at < VALID) {
    return last.rows
  }
  const rows = discover(view.folder, agent)
    .then((found) => (found.length || !last ? found : last.rows))
    .catch(() => last?.rows ?? [])
  lists.set(key, { at: Date.now(), rows })
  return rows
}

function discover(folder: string, agent: Program) {
  return new Promise<Choice[]>((resolve) => {
    const claude = agent === 'claude'
    const child = launchProgram(
      folder,
      agent,
      claude ? CLAUDE_MODEL_LIST_ARGS : ['app-server', '--listen', 'stdio://'],
      'list'
    )
    let closed = false
    const enough = patience(child, 7000, () => finish([]))
    function finish(rows: Choice[]) {
      if (closed) {
        return
      }
      closed = true
      enough()
      stopProgram(child)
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
              rows.push({
                id,
                label: modelLabel(id),
                efforts: item.supportedReasoningEfforts?.map(
                  (x: { reasoningEffort: string }) => x.reasoningEffort
                )
              })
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

export async function models(view: View) {
  const result: Partial<Record<Program, unknown>> = {}
  for (const agent of view.available) {
    const list = await catalog(view, agent)
    result[agent] = (list.length ? list : known[agent]).map((m) => ({
      id: m.id,
      efforts: m.efforts ?? efforts(m.id, agent),
      cost: /haiku|mini|nano/i.test(m.id)
        ? 'cheap'
        : /opus|fable|pro|astra/i.test(m.id)
          ? 'strongest'
          : 'balanced',
      source: list.length ? 'program' : 'fallback'
    }))
  }
  return result
}

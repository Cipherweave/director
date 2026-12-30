import { vi } from 'vitest'
type Start = {
  id: string
  prompt: string
  resume?: string
  continueTurn?: boolean
  receive: (e: object) => void
  stop: () => void
}
const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { starts: [] as Start[], asked: [] as string[], helper: '', have: ['claude'] }
})
export { fake }
vi.mock('./signals', () => ({
  critical: vi.fn(),
  recorder: () => () => undefined,
  audit: () => undefined,
  configureSignals: () => undefined,
  claudeContextEnabled: () => false,
  helperDiagnostic: () => undefined,
  hookName: (name: string) => name
}))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  discover: async (v: object) => Object.assign(v, { available: fake.have })
}))
vi.mock('./first-run', () => ({ ubuntuInstalled: async () => false }))
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined,
  preflight: async () => {
    if (fake.helper) {
      throw new Error(fake.helper)
    }
  }
}))
vi.mock('./provider', () => ({
  provider: (
    _folder: string,
    n: { id: string },
    prompt: string,
    receive: Start['receive'],
    resume: string | undefined,
    _files: unknown,
    _settings: unknown,
    _autoReview: unknown,
    continueTurn?: boolean
  ) => {
    let closed: (() => void) | undefined
    const stop = vi.fn(() => closed?.())
    fake.starts.push({ id: n.id, prompt, resume, continueTurn, receive, stop })
    return {
      token: n.id,
      screen: `screen-${fake.starts.length}`,
      watchStart: (output: () => void, close: () => void) => {
        closed = close
        output()
      },
      stop,
      canWake: () => true,
      ask: (text: string) => fake.asked.push(`${n.id}: ${text}`)
    }
  }
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { comeback, expectAll } from './comeback'
import { sessions } from './sessions'
import { find, rest } from './setup'
import { saveBoard, type Chat, type View } from './shared'

export const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    conversation: `chat-${id.toLowerCase()}`,
    state: 'Idle',
    line: 'Ready',
    start: 0,
    depth: parent ? (parent === 'Director' ? 1 : 2) : 0,
    messages: [{ from: 'You', text: 'Hello', at: 1 }],
    interactive: true,
    kept: parent === 'Director',
    ...extra
  }) as Chat
/** What the next start reads from the file, whatever way the app ended. */
export const reopened = (nodes: Chat[], extra: Partial<View> = {}) => {
  const board = JSON.parse(JSON.stringify(saveBoard({ nodes, areas: [], run: 'r' })))
  return {
    board,
    folder: process.cwd(),
    available: [],
    roles: { director: '', manager: '' },
    quotas: {},
    ...extra
  } as unknown as View
}
export async function start(
  views: View[],
  room: () => Promise<string> = async () => '',
  before?: string,
  over = () => false
) {
  const tabs = []
  for (const view of views) {
    rest(view)
    expectAll(view)
  }
  for (const view of views) {
    await find(view)
    tabs.push({ view, host: sessions(view, () => undefined) })
  }
  const back = comeback(
    () => undefined,
    () => views[0],
    over,
    undefined,
    room
  )
  return { tabs, back, done: back.open(tabs, before) }
}
export const by = (view: View, id: string) => view.board.nodes.find((n) => n.id === id)!
export const prompt = (id: string) =>
  fake.starts.findLast((s) => s.id === id)!.receive({ screenState: 'ready' })

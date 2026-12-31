import { readFile, writeFile } from 'node:fs/promises'
import { retryFile } from './file-writer'
import { join } from 'node:path'
import { providerPath, windows } from './runtime'
import { basePath } from './program-events'
import { buildHandover } from './handover-data'
import { agentJson } from './quoted'
import { conversation } from './transcript-turns'
import { earlierChat, reloadWork, wordsBefore, writeEarlier, writeRest } from './earlier-chat'
import { progressText } from './progress-note'
import { assignments, duties, reloadNote, reloadText, sameWords, type Notes } from './readback'
import type { Chat, View } from './shared'
import { isDeepStrictEqual } from 'node:util'

/** Who does what. Who is busy right now and how far along moves all the time in a working team. */
const duty = ({ tasks, helpers, ...facts }: ReturnType<typeof assignments>) => ({
  ...facts,
  tasks: tasks.map(({ section, text, owner }) => ({ section, text, owner })),
  helpers: helpers.map(({ name, parent, item, job }) => ({ name, parent, item, job }))
})

/** The page about who does what and what the person already allowed, in the project's memory folder. */
const PAGE = 'project_roles_and_yeses.md'
async function rolePage(folder: string) {
  try {
    const project = folder.replace(/[^a-zA-Z0-9]/g, '-')
    const base = basePath(true, windows && folder.startsWith('/'))
    const text = (await readFile(join(base, project, 'memory', PAGE), 'utf8')).trim()
    return text.length > 5000 ? `Too long to stand here. Read it first: ${PAGE}` : text
  } catch {
    // Not every project has one.
    return ''
  }
}

export async function record(
  view: View,
  n: Chat,
  root: string,
  next: string,
  notes: Notes,
  role: string,
  model?: string
) {
  const folder = n.folder || view.folder
  const source = n.interactive ? await conversation(n, folder).catch(() => undefined) : undefined
  const chat = n.messages
    .filter((m) => !m.tool && !m.note && !m.speed && m.text.trim())
    .map(({ from, text, at }) => ({ from, text, at }))
  const all = source?.turns.length ? source.turns : chat
  const asked = all.findLastIndex((t) => sameWords(t.text, duties))
  const turns = (asked === -1 ? all : all.slice(0, asked)).filter((t) => !reloadText(t.text))
  const file = join(root, `handover-${next}.json`)
  const history = join(root, `history-${next}.json`)
  const settings = { mode: 0o600, flag: 'wx', flush: true }
  const facts = assignments(view.board, n)
  const confirmation = next
  const payload = buildHandover({
    node: n,
    nodes: view.board.nodes,
    areas: view.board.areas,
    folder,
    model: model ?? n.reported?.model ?? n.model,
    turns,
    first: source?.first && !reloadText(source.first.text) ? source.first : undefined,
    earlier: source?.earlier,
    notes: JSON.stringify(notes),
    transcript: source?.transcript,
    fullHistory: providerPath(folder, history),
    confirmation
  })
  const asks = (rows: typeof all) =>
    rows.findLast((t) => ![n.name, 'Director app'].includes(t.from) && !reloadText(t.text))?.text
  const above = view.board.nodes.find((x) => x.id === n.parent)?.name
  // Of the Director and its managers: what a helper needs stands in its task.
  const talk =
    n.depth < 2
      ? await earlierChat(n, folder, above, await wordsBefore(root, n)).catch(() => undefined)
      : undefined
  const earlier = talk && (await writeEarlier(talk, root, next, n, folder))
  const work = await reloadWork(n, folder)
  const { prompt, rest, matches } = reloadNote(facts, notes, {
    about: earlier?.about,
    work,
    codex: n.agent === 'codex',
    file: providerPath(folder, file),
    history: providerPath(folder, history),
    request: asks(chat) ?? asks(turns),
    progress: progressText(n),
    role,
    page: await rolePage(folder)
  })
  const more = rest.length ? await writeRest(rest, root, next, n, folder) : undefined
  const beside = [more, earlier].filter((x) => x !== undefined)
  await retryFile(() => writeFile(history, agentJson({ turns, runningWork: work }), settings))
  await retryFile(() => writeFile(file, agentJson({ ...payload, facts, notes }), settings))
  const given = duty(facts)
  return {
    matches,
    // Before the last line: the program takes a message as a whole, and the note ends with the order.
    prompt: beside.length
      ? prompt.replace(/(?=Do no work yet: [^\n]*$)/, () =>
          beside.map(({ text }) => `${text}\n\n`).join('')
        )
      : prompt,
    names: beside.flatMap(({ names }) => names),
    unchanged: () => isDeepStrictEqual(given, duty(assignments(view.board, n)))
  }
}

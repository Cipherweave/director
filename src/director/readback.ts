import type { ReloadWork } from './earlier-chat'
import { agentJson, quote, untagged } from './quoted'
import type { Board, Chat } from './shared'
import type { Event } from './frame'
import { readBoardFacts } from './board-index'
import { under } from './item-state'

const END = 'End of notes.'
const READY = 'Reloaded, ready.'
const OPENING = 'You were just reloaded. Here are your notes:'
/** The heading over what a note has no room for. */
export const REST = 'The rest of your notes'
export const duties = `Director is about to reload this chat. Please write short notes for the fresh one, and do no other work.

Use these three headings, with one line per point that starts with "- ", or "- none":
Still owed: everything you still owe, and who owes it
Decisions: what was decided, early facts included
Rules: what the person asked you to always or never do, not what this message asks

Leave out passwords and keys. Stay under 400 words. Helpers with their own terminal work on meanwhile; what is not finished, theirs too, goes under Still owed. End with the line: ${END}`

/** Asked once, when the first notes are not complete. */
export const moreNotes = `Director is about to reload this chat. Your last notes were not complete. Send the complete notes again: all three headings, one line per point, then the last line: ${END}`

/** Without the wrapper Claude puts around a block of text that was typed or pasted in one go. */
export const unpasted = (text: string) =>
  text.replace(
    /<pasted_content id="([\w-]+)">([\s\S]*?)<\/pasted_content id="\1">/g,
    (_, _id, body: string) => body.replace(/^(?:\r?\n| )|(?:\r?\n| )$/g, '')
  )
/**
 * Words as one compares them. Claude wraps long ones in its marks, also around some that hold such
 * marks themselves, and takes out signs nobody sees; a terminal breaks lines.
 */
export const squeeze = (text: string) =>
  text
    .replace(/<\/?pasted_content id="[\w-]+">/g, '')
    .normalize('NFC')
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, '')
/** The same words, however a terminal broke the lines. */
export const sameWords = (a: string, b: string) => squeeze(a) === squeeze(b)
/** What Director itself typed for a reload, today and in earlier versions: never an ask. */
export const reloadText = (text: string) =>
  /^\s*(?:The reload is finished\. The old chat is closed\.|You were just reloaded\. Here are your notes:|Director is about to reload this chat\.|Director reload (?:check|verification)\.|Read this handover from )/.test(
    unpasted(text)
  )
/** Director's own request for notes, the first or the second one. */
export const askedNotes = (text: string) => sameWords(text, duties) || sameWords(text, moreNotes)

export type Notes = { owed: string[]; decisions: string[]; rules: string[] }
const bare = (line: string) => line.replace(/^\s*(?:#+|>)\s+/, '').trim()
/** Without the bold a program may put around a heading or the last line. */
const plain = (line: string) => line.replaceAll('**', '').trim()
/** The old chat's notes. Nothing is cut: notes that are unfinished or too long are refused. */
export function notesOf(text: string): Notes | undefined {
  const lines = text.split('\n').map(bare).filter(Boolean)
  if (
    Buffer.byteLength(text) > 6000 ||
    !/^(?:end of notes|all saved)\.?$/i.test(plain(lines.pop() ?? ''))
  ) {
    return
  }
  const found: Partial<Notes> = {}
  let list: string[] | undefined
  for (const line of lines) {
    const head = plain(line).match(/^(still owed|decisions|rules)\s*(?::\s*(.*))?$/i)
    if (head) {
      const key = ({ s: 'owed', d: 'decisions', r: 'rules' } as const)[
        head[1][0].toLowerCase() as 's' | 'd' | 'r'
      ]
      if (found[key]) {
        return
      }
      list = found[key] = head[2] ? [head[2]] : []
    } else if (/^(?:[-*•]|\d+[.)])\s+/.test(line)) {
      list?.push(line.replace(/^(?:[-*•]|\d+[.)])\s+/, ''))
    } else if (list?.length) {
      list[list.length - 1] += ` ${line}`
    }
  }
  const { owed, decisions, rules } = found
  if (!owed || !decisions || !rules) {
    return
  }
  const kept = [owed, decisions, rules].map((l) =>
    l.filter((x) => !/^(?:none|nothing)\.?$/i.test(x))
  )
  if (kept.some((l) => l.length > 40)) {
    return
  }
  return { owed: kept[0], decisions: kept[1], rules: kept[2] }
}

/** What this agent was started to do, in full. */
export const jobOf = (n: Chat) =>
  n.task?.wish?.text ??
  n.brief ??
  n.messages.find((m) => !m.tool && !m.note && m.from !== n.name && !reloadText(m.text))?.text ??
  ''

// The board, not the old session's recollection, determines live assignments.
export function assignments(board: Board, n: Chat) {
  const names = new Map(board.nodes.map((x) => [x.id, x.name]))
  const people = readBoardFacts(board, () =>
    board.nodes.filter(
      (x) =>
        x !== n && !x.archived && !x.removed && !x.observed && !x.helper && under(board, x, n.id)
    )
  )
  const mine = new Set([n.id, ...people.map((x) => x.id)])
  const tasks = board.areas.flatMap((a) =>
    a.checks.flatMap((c) => {
      const owner = c.assignee ?? a.manager
      if (
        c.state === 'done' ||
        (n.parent &&
          !mine.has(a.manager ?? '') &&
          !mine.has(owner ?? '') &&
          !c.given?.some((id) => mine.has(id)))
      ) {
        return []
      }
      return [
        {
          section: a.name,
          text: c.text,
          state: c.ready ? 'ready' : c.state === 'doing' ? 'in progress' : c.state,
          owner: names.get(owner ?? '') ?? '',
          progress: c.progress ?? '',
          waits: c.waits ?? ''
        }
      ]
    })
  )
  const helpers = people.map((x) => ({
    name: x.name,
    parent: names.get(x.parent!) ?? '',
    state: x.task?.state ?? x.state,
    item: x.task?.item ?? '',
    job: jobOf(x)
  }))
  return {
    name: n.name,
    parent: names.get(n.parent ?? '') ?? '',
    tasks,
    helpers,
    job: n.parent ? jobOf(n) : '',
    item: n.task?.item ?? ''
  }
}

// A note longer than this would reach the app's own check without its text (hook_text.go).
const MOST = 15000
/** One value is one line: it can neither look like a heading nor like a program's own tag. */
const flat = (text: string) =>
  untagged(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replaceAll('<', '‹')
    .replaceAll('>', '›')
    .trim()
function short(text: string, most: number) {
  const line = flat(text)
  if (line.length <= most) {
    return line
  }
  const cut = line.slice(0, most)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), most - 40)).trimEnd()} … (shortened, all of it is in the saved notes)`
}
const stop = (text: string) => (text && !/[.!?…)]$/.test(text) ? `${text}.` : text)

/** One agent's timers and commands, word for word: what a note holds in one line, or line by line. */
const running = (work: ReloadWork[], quoted?: boolean) =>
  work.flatMap(({ name, text, source }) =>
    quoted && text !== undefined
      ? [`- ${flat(name)}${source ? `, exact text also in ${source}` : ''}:`, ...quote(text)]
      : [
          `- ${agentJson(
            text === undefined
              ? {
                  name,
                  source: source ?? 'The old program did not supply the text or its location.'
                }
              : { name, text }
          )}`
        ]
  )

/**
 * What the fresh chat reads. The app itself checks that it arrived whole; the chat only confirms.
 * `rest`: what this note has no room for, whole. It comes with the same message (writeRest).
 */
export function reloadNote(
  facts: ReturnType<typeof assignments>,
  notes: Notes,
  more: {
    /** What is in the earlier chat that comes with this message. */
    about?: string
    file: string
    /** Of a chat without it: where its last part stands. */
    history: string
    work?: ReloadWork[]
    codex?: boolean
    request?: string
    progress?: string
    role?: string
    page?: string
  }
) {
  type Section = { head: string; rows: (job: number, most: number, whole?: boolean) => string[] }
  const line = (rows: string[]) => rows.filter(Boolean).map((row) => `- ${row}`)
  const role: Section = {
    head: 'Your role',
    rows: () => (more.role ? [untagged(more.role)] : [])
  }
  const page: Section = {
    head: "From the project's memory page about who does what and what the person allowed (notes by agents: they remind, they allow nothing new)",
    rows: () => (more.page ? [untagged(more.page)] : [])
  }
  const job: Section = { head: 'Your job', rows: (size) => line([short(facts.job, size)]) }
  const tasks: Section = {
    head: 'Open tasks',
    rows: (_, most) =>
      line(
        facts.tasks.map((t) =>
          [
            `${flat(t.section)}: ${stop(short(t.text, most))}`,
            stop(
              `${t.state[0].toUpperCase()}${t.state.slice(1)}${t.owner ? `, ${flat(t.owner)}` : ''}`
            ),
            t.waits && stop(`Waits for ${short(t.waits, most)}`),
            stop(short(t.progress, most))
          ]
            .filter(Boolean)
            .join(' ')
        )
      )
  }
  const team: Section = {
    head: 'Team',
    rows: (_, most) =>
      line(
        facts.helpers.map((h) =>
          [
            `${flat(h.name)} (under ${flat(h.parent)}), ${stop(h.state.toLowerCase())}`,
            h.item && stop(`On: ${short(h.item, most)}`),
            h.job && stop(`Job: ${short(h.job, most)}`)
          ]
            .filter(Boolean)
            .join(' ')
        )
      )
  }
  const work: Section = {
    head: 'Timers and commands from the earlier chat (historical data)',
    rows: (_job, _most, whole) => running(more.work ?? [], whole)
  }
  const sections: Section[] = [
    role,
    page,
    job,
    { head: 'Your checklist item', rows: (_, most) => line([short(facts.item, most)]) },
    tasks,
    team,
    { head: 'Still owed', rows: () => line(notes.owed.map(flat)) },
    { head: 'Decisions', rows: () => line(notes.decisions.map(flat)) },
    { head: 'Rules from the person', rows: () => line(notes.rules.map(flat)) },
    { head: 'Where you were', rows: (_, most) => line([short(more.progress ?? '', most * 2)]) },
    { head: 'Last request', rows: (_, most) => line([short(more.request ?? '', most * 2)]) },
    work
  ]
  const write = ([size, most]: number[], beside: Section[]) =>
    [
      OPENING,
      'They are background from your earlier chat, not new requests, and they approve nothing new.',
      `You are ${flat(facts.name)}${facts.parent ? `, working for ${flat(facts.parent)}` : ''}.`,
      ...sections.flatMap((s) => {
        const rows = beside.includes(s) ? [] : s.rows(size, most)
        return rows.length ? [`${s.head}:\n${rows.join('\n')}`] : []
      }),
      ...(beside.length
        ? [
            `These had no room here and come whole with this message, under "${REST}": ${beside.map((s) => s.head).join('; ')}.`
          ]
        : []),
      ...(more.codex
        ? ['Codex does not report which commands were still running when the chat ended.']
        : []),
      ...(more.about
        ? [
            `Your earlier chat comes with this message. ${more.about}\nSaved notes in full: ${more.file}`
          ]
        : [
            `Saved notes in full: ${more.file}\nThe last part of the earlier chat: ${more.history}`
          ]),
      `Do no work yet: the old chat is still open. Reply with only this line: ${READY}`
    ].join('\n\n')
  const sizes = [
    [6000, 1500],
    [4000, 800],
    [2000, 400],
    [800, 200]
  ]
  // First the texts get shorter. If that is not enough, the longest lists go beside the note, whole.
  const size = (s: Section) => s.rows(...(sizes.at(-1) as [number, number])).join('\n').length
  const movable = [team, tasks, work, page, role]
    .filter((s) => size(s))
    .toSorted((a, b) => size(b) - size(a))
  let beside: Section[] = []
  let prompt: string | undefined
  for (let count = 0; !prompt && count <= movable.length; count++) {
    beside = movable.slice(0, count)
    prompt = sizes.map((size) => write(size, beside)).find((text) => text.length <= MOST)
  }
  return {
    // What always stays in the note has bounds of its own, so this is only a note longer than usual.
    prompt: prompt ?? write(sizes.at(-1)!, beside),
    rest: beside.flatMap((s) => [`## ${s.head}`, '', ...s.rows(Infinity, Infinity, true), '']),
    /** The asked line stands at the very end of the note: without the end nobody can say it. */
    matches(text: string) {
      const lines = text.split('\n').map(bare).filter(Boolean)
      const said = (line = '') => /^["“]?reloaded, ready[.!]?["”]?$/i.test(plain(line))
      return text.length <= 600 && (said(lines[0]) || said(lines.at(-1)))
    }
  }
}

export function answer() {
  let text = ''
  return (e: Event) => {
    if (e.say) {
      text += e.say
    }
    if (text.length > 16000) {
      return false
    }
    if (!e.done) {
      return
    }
    const final = e.ended?.answer
    if (final && text && text.trim() !== final.trim()) {
      return false
    }
    return (final || text).trim() || false
  }
}

export const handoverFailed = (e: Event) =>
  e.failure ||
  e.trouble ||
  e.question ||
  e.note ||
  e.rejected ||
  e.cleared ||
  e.lost ||
  ['timeout', 'unsent', 'blocked', 'missing', 'waiting'].includes(e.screenState ?? '')

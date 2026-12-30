// The way back: puts the rows that went to old-RUN.jsonl back on the board, each where it stood.
// With Director closed: node old-rows-back.mjs DATA_FOLDER
// It writes director.json.with-old-rows beside the state, the same for each closed run that has any,
// and changes no other file.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Changes `board`. What stands on the board counts more than what is in the file. */
export function putBack(board, text) {
  const latest = new Map()
  for (const part of text.split('\n')) {
    let line
    try {
      line = JSON.parse(part)
    } catch {
      continue
    }
    // One that came back and left again counts where it left last.
    latest.delete(line.row.id)
    latest.set(line.row.id, line)
  }
  const rounds = new Map()
  const there = new Set(board.nodes.map((n) => n.id))
  let count = 0
  for (const line of latest.values()) {
    if (!there.has(line.row.id)) {
      rounds.set(line.round, [...(rounds.get(line.round) ?? []), line])
      count++
    }
  }
  // The last round first: then everyone finds the one it stood behind.
  for (const [, lines] of [...rounds].sort((a, b) => b[0] - a[0])) {
    const behind = new Map()
    const known = new Set(board.nodes.map((n) => n.id))
    let last
    for (const line of lines) {
      // One behind the other: they go in together.
      const at = last && line.after === last ? behind.at : line.after
      const place = known.has(at) || at === null ? at : undefined
      behind.at = place
      behind.set(place, [...(behind.get(place) ?? []), line.row])
      last = line.row.id
    }
    const nodes = [...(behind.get(null) ?? [])]
    for (const n of board.nodes) {
      nodes.push(n, ...(behind.get(n.id) ?? []))
      // An id that stands on the board twice gets them once.
      behind.delete(n.id)
    }
    board.nodes = [...nodes, ...(behind.get(undefined) ?? [])]
  }
  return count
}

/** The state with its small file on top, as Director reads it (state-journal.ts). */
function whole(path) {
  const bytes = readFileSync(path)
  const state = JSON.parse(bytes)
  const small = `${path}.changes`
  const [mark, ...lines] = existsSync(small) ? readFileSync(small, 'utf8').split('\n') : []
  if (mark !== createHash('sha256').update(bytes).digest('hex')) {
    return state
  }
  for (const line of lines.filter(Boolean)) {
    let steps
    try {
      steps = JSON.parse(line)
    } catch {
      // Cut off by a crash: everything before it is whole.
      break
    }
    for (const [place, ...what] of steps) {
      const key = place.at(-1)
      const holder = place.slice(0, -1).reduce((v, k) => v[k], state)
      if (what.length === 3) {
        const [at, gone, added] = what
        holder[key] = [...holder[key].slice(0, at), ...added, ...holder[key].slice(at + gone)]
      } else if (what.length) {
        holder[key] = what[0]
      } else {
        delete holder[key]
      }
    }
  }
  return state
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2]
  const names = readdirSync(folder).filter((n) => /^(?:director|run-[0-9a-f-]{36})\.json$/i.test(n))
  // A closed run that is open again: its place is the state, the older file beside it stays as it is.
  const opened = new Set()
  for (const name of names.sort()) {
    const path = join(folder, name)
    const next = `${path}.next`
    if (
      name === 'director.json' &&
      existsSync(next) &&
      statSync(next).mtimeMs >= statSync(path).mtimeMs
    ) {
      throw new Error(`${next} is newer: open Director once and close it, then try again.`)
    }
    const all = whole(path)
    if (opened.has(all.board?.run)) {
      continue
    }
    let count = 0
    for (const { board } of [all, ...(all.others ?? [])]) {
      if (name === 'director.json') {
        opened.add(board?.run)
      }
      const file = join(folder, `old-${board?.run}.jsonl`)
      if (existsSync(file)) {
        count += putBack(board, readFileSync(file, 'utf8'))
      }
    }
    if (count) {
      const to = `${path}.with-old-rows`
      if (existsSync(to)) {
        throw new Error(`${to} is there already: move it away first.`)
      }
      // Under its name only once it is whole: a full disk leaves none that looks finished.
      writeFileSync(`${to}.part`, JSON.stringify(all), { mode: 0o600 })
      renameSync(`${to}.part`, to)
      console.log(`${count} rows back: ${name}.with-old-rows`)
    }
  }
}

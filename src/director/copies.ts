// An own git copy and branch for each helper that changes files. A copy is removed only when its
// work is joined and nothing in it would be lost. Every doubt, also a failed check, keeps it.
import { lstat, readdir } from 'node:fs/promises'
import { git, innerGitInUbuntu, type Git, type Result } from './git-run'
import { hostPath, inside, native } from './claims'
import { locateAsync } from './claims-async'
import type { Board, Chat } from './shared'

type Copy = NonNullable<NonNullable<Chat['task']>['copy']>
export { git, type Git }

const line = (r: Result) => r.out.replace(/\r?\n$/, '')
const items = (r: Result) => r.out.split('\0').filter(Boolean)

export type Project =
  | { copies: true; top: string; sub: string; head: string }
  /** One writer at a time here. */
  | { copies: false; why: string }
/** Can a helper get a copy of this folder? */
export async function project(folder: string, run = git): Promise<Project> {
  const no = (why: string): Project => ({ copies: false, why })
  const found = await run(folder, 'rev-parse', '--show-toplevel')
  if (found.code !== 0 || !line(found)) {
    return no(/dubious ownership/.test(found.error) ? 'Git does not trust this folder.' : 'No git.')
  }
  const top = line(found)
  const head = await run(folder, 'rev-parse', '--verify', '-q', 'HEAD^{commit}')
  if (head.code !== 0) {
    return no('No commit yet.')
  }
  const sub = line(await run(folder, 'rev-parse', '--show-prefix')).replace(/\/$/, '')
  // A folder inside a bigger repository that does not know it: the copy would be without it.
  if (sub && (await run(top, 'cat-file', '-e', `HEAD:${sub}`)).code !== 0) {
    return no('Git does not have this folder yet.')
  }
  return { copies: true, top, sub, head: line(head) }
}

/** What is in the folder and not in its last commit: changed, new, ignored, projects inside. */
async function outside(top: string, run: Git) {
  const ask = ['status', '--porcelain=v1', '-z', '--ignore-submodules=none', '--no-renames']
  const status = await run(top, ...ask, '--untracked-files=normal', '--ignored=traditional')
  const staged = await run(top, 'ls-files', '-s', '-z')
  if (status.code !== 0 || staged.code !== 0) {
    return
  }
  const rows = items(status)
  const pick = (is: (code: string) => boolean) =>
    rows.filter((r) => is(r.slice(0, 2))).map((r) => r.slice(3))
  return {
    unsaved: pick((c) => c !== '!!'),
    ignored: pick((c) => c === '!!'),
    inner: items(staged)
      .filter((r) => r.startsWith('160000'))
      .map((r) => r.slice(r.indexOf('\t') + 1))
  }
}
const few = (list: string[], most = 8) =>
  list.slice(0, most).join(', ') + (list.length > most ? ` and ${list.length - most} more` : '')

export type Made = { copy: Copy; folder: string; told: string }
/** `base`: where the app keeps copies, never inside the project. `id` makes the name its own. */
export async function makeCopy(
  from: Extract<Project, { copies: true }>,
  base: string,
  who: { name: string; id: string },
  now: number,
  run = git
): Promise<Made> {
  const root = native(await locateAsync(base, '/'), from.top).replace(/\/$/, '')
  if (inside(root, from.top)) {
    throw new Error('Copies cannot be kept inside the project.')
  }
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  const name = [
    plain(who.name.normalize('NFKD').replace(/\p{M}/gu, '')).slice(0, 30),
    plain(who.id).slice(0, 8)
  ]
    .filter(Boolean)
    .join('-')
  const folder = `${root}/${name}`
  const branch = `director-${name}`
  if (await lstat(hostPath(folder)).catch(() => undefined)) {
    throw new Error(`${folder} is there already.`)
  }
  const lacks = await outside(from.top, run)
  const made = await run(from.top, 'worktree', 'add', '-b', branch, folder, from.head)
  if (made.code !== 0) {
    // A hook of the project that fails says nothing about the copy: look at the copy.
    const clean = await run(folder, 'status', '--porcelain', '--untracked-files=no')
    const at = await run(folder, 'symbolic-ref', '-q', 'HEAD')
    if (clean.code !== 0 || clean.out || line(at) !== `refs/heads/${branch}`) {
      throw new Error(
        `Could not make a copy: ${made.error.trim().split('\n').at(-1) || 'no answer'}`
      )
    }
  }
  const copy: Copy = { folder, branch, from: from.top, at: now }
  const missing = lacks && [
    lacks.unsaved.length && `not in a commit: ${few(lacks.unsaved)}`,
    lacks.ignored.length && `ignored by git: ${few(lacks.ignored)}`,
    lacks.inner.length && `projects inside it: ${few(lacks.inner)}`
  ]
  const list = missing ? missing.filter(Boolean).join('; ') : 'could not be listed'
  const told = [
    `You work in your own copy of the project: ${folder}, branch ${branch}.`,
    list &&
      `It is the last commit, so it lacks what is only in ${from.top} (${list}). Read that there, never change it there.`,
    'Commit your work on this branch before you hand in. Your manager joins it.'
  ]
  return {
    copy,
    folder: from.sub ? `${folder}/${from.sub}` : folder,
    told: told.filter(Boolean).join(' ')
  }
}

export type Joined = { joined: boolean; commits: number; why?: string }
/** Is every commit of the copy in the branch its project folder is on, also one by one? */
export async function joined(copy: Copy, run = git): Promise<Joined> {
  const no = (why: string, commits = 0) => ({ joined: false, commits, why })
  const tip = `refs/heads/${copy.branch}`
  const own = await run(copy.from, 'rev-list', '--count', `HEAD..${tip}`)
  const on = await run(copy.from, 'symbolic-ref', '-q', 'HEAD')
  if (own.code !== 0) {
    return no('its commits could not be compared')
  }
  if (on.code !== 0 || line(on) === tip) {
    return no('its project folder is on no branch of its own', Number(line(own)))
  }
  const commits = Number(line(own))
  if (!commits) {
    return { joined: true, commits }
  }
  const more = no(`${commits} commit${commits === 1 ? '' : 's'} not joined`, commits)
  // Taken over one by one they have other numbers. A merge made in the copy is not listed: doubt.
  const each = await run(copy.from, 'cherry', 'HEAD', tip)
  const rows = line(each).split('\n')
  const all = each.code === 0 && rows.length === commits
  return all && rows.every((r) => r.startsWith('- ')) ? { joined: true, commits } : more
}

/** A `.git` in a folder below: another repository, which the one around it may not even show. */
async function innerRepository(folder: string): Promise<boolean> {
  for (const e of await readdir(hostPath(folder), { withFileTypes: true })) {
    if (!e.isDirectory()) {
      continue
    }
    const path = `${folder}/${e.name}`
    const at = await lstat(hostPath(`${path}/.git`)).catch(() => undefined)
    if (at || (e.name !== '.git' && (await innerRepository(path)))) {
      return true
    }
  }
  return false
}
/** Commits made here that no branch has: left behind by a reset or on no branch at all. */
async function leftBehind(copy: Copy, run: Git) {
  const log = await run(copy.folder, 'log', '-g', '--format=%H %gs', 'HEAD')
  const lost = await run(
    copy.folder,
    'rev-list',
    '--reflog',
    '--not',
    '--branches',
    '--tags',
    '--remotes'
  )
  if (log.code !== 0 || lost.code !== 0) {
    return
  }
  const gone = new Set(line(lost).split('\n'))
  const steps = line(log).split('\n')
  // Newest first. Amend and rebase put a newer commit in its place; those are no loss.
  return steps.filter(
    (s, i) => gone.has(s.slice(0, 40)) && (!i || /^\S+ (?:reset|checkout)/.test(steps[i - 1]))
  ).length
}

/** Everything in the copy that would be lost with it, in words. Empty: nothing. */
export async function unsaved(copy: Copy, run = git): Promise<string[]> {
  const doubt = (what: string) => [`${what} could not be checked`]
  const top = await run(copy.folder, 'rev-parse', '--show-toplevel')
  const on = await run(copy.folder, 'symbolic-ref', '-q', 'HEAD')
  if (top.code !== 0 || !inside(await locateAsync(line(top), '/'), copy.folder)) {
    return doubt('the folder')
  }
  const now = await outside(copy.folder, run)
  const flags = await run(copy.folder, 'ls-files', '-v', '-z')
  const stashes = await run(copy.folder, 'stash', 'list', '--format=%ct %gs')
  const behind = await leftBehind(copy, run)
  if (!now || flags.code !== 0 || stashes.code !== 0 || behind === undefined) {
    return doubt('its files')
  }
  const asked = await innerGitInUbuntu(copy.folder)
  const inner = asked === null ? await innerRepository(copy.folder).catch(() => undefined) : asked
  // Stashes are shared by all copies: its own name the branch, or none since it was made.
  const stashed = line(stashes)
    .split('\n')
    .filter((s) => {
      const [, at, text] = /^(\d+) (.*)$/.exec(s) ?? []
      return (
        new RegExp(`\\bon ${copy.branch}:`, 'i').test(text) ||
        (!!text &&
          !/^(?:WIP on|On) (?!\(no branch\))[^:]+:/.test(text) &&
          Number(at) * 1000 >= copy.at - 1000)
      )
    }).length
  const hidden = items(flags).filter((f) => !f.startsWith('H ')).length
  return [
    now.unsaved.length && `not in a commit: ${few(now.unsaved)}`,
    now.ignored.length && `ignored by git: ${few(now.ignored)}`,
    stashed && `${stashed} stashed`,
    behind && `${behind} commit${behind === 1 ? '' : 's'} on no branch`,
    line(on) !== `refs/heads/${copy.branch}` && 'it is on another branch',
    hidden && `${hidden} files git was told to overlook`,
    inner && 'another repository inside it',
    inner === undefined && 'its folders could not be read'
  ].filter((w): w is string => !!w)
}

/** Removes the copy and its branch, or says why it stays. */
export async function removeCopy(
  boards: Board[],
  n: Chat,
  run = git
): Promise<{ removed: boolean; why: string[] }> {
  const copy = n.task?.copy
  const stays = (...why: string[]) => ({ removed: false, why })
  if (!copy) {
    return stays('there is no copy')
  }
  for (const c of boards.flatMap((b) => b.nodes)) {
    if (
      !c.archived &&
      (c.id === n.id || (c.folder && inside(await locateAsync(c.folder, '/'), copy.folder)))
    ) {
      return stays(`${c.name} still uses it`)
    }
  }
  const tip = line(await run(copy.from, 'rev-parse', '--verify', '-q', `refs/heads/${copy.branch}`))
  const state = await joined(copy, run)
  // It stays in any case: the questions about its files read the whole history, so ask them later.
  if (!tip || !state.joined) {
    return stays(
      ...(tip ? [] : ['its branch could not be found']),
      ...(state.joined ? [] : [state.why!])
    )
  }
  const why = await unsaved(copy, run)
  if (why.length) {
    return stays(...why)
  }
  // Without force: git looks for changed and new files once more itself.
  const gone = await run(copy.from, 'worktree', 'remove', copy.folder)
  if (gone.code !== 0) {
    return stays(gone.error.trim().split('\n').at(-1) || 'git did not remove it')
  }
  // Only as it was checked, and not while someone has it open elsewhere.
  const used = await run(
    copy.from,
    'for-each-ref',
    '--format=%(worktreepath)',
    `refs/heads/${copy.branch}`
  )
  if (used.code === 0 && !line(used)) {
    await run(copy.from, 'update-ref', '-d', `refs/heads/${copy.branch}`, tip)
  }
  return { removed: true, why: [] }
}

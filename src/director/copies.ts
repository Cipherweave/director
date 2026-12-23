// The copies earlier versions made for helpers (nothing makes one now). One is removed only when its
// work is joined and nothing in it would be lost. Every doubt, also a failed check, keeps it.
import { lstat, readdir } from 'node:fs/promises'
import { posix } from 'node:path'
import { git, innerGitSearch, type Git, type Result } from './git-run'
import { hostPath, inside, normal } from './claims'
import { locateAsync } from './claims-async'
import { canLook, inTheWay } from './copy-look'
import { openUse, savedUse, type OpenTab } from './copy-use'
import type { Chat } from './shared'

type Copy = NonNullable<NonNullable<Chat['task']>['copy']>
export { git, type Git }

const line = (r: Result) => r.out.replace(/\r?\n$/, '')
const items = (r: Result) => r.out.split('\0').filter(Boolean)

/** What is in the folder and not in its last commit: changed, new, ignored, projects inside. */
async function outside(top: string, run: Git) {
  const ask = ['status', '--porcelain=v1', '-z', '--ignore-submodules=none', '--no-renames']
  const status = await run(top, ...ask, '--untracked-files=normal', '--ignored=traditional')
  const staged = await run(top, 'ls-files', '-s', '-z')
  // Git compares such a file only after a filter: what the filter leaves out would be lost unseen.
  const any = [':(exclude,attr:!filter)', ':(exclude,attr:-filter)']
  const filtered = await run(top, 'ls-files', '-z', '--', ...any)
  if (status.code !== 0 || staged.code !== 0 || filtered.code !== 0) {
    return
  }
  const rows = items(status)
  const pick = (is: (code: string) => boolean) =>
    rows.filter((r) => is(r.slice(0, 2))).map((r) => r.slice(3))
  return {
    unsaved: pick((c) => c !== '!!'),
    ignored: pick((c) => c === '!!'),
    filtered: items(filtered),
    inner: items(staged)
      .filter((r) => r.startsWith('160000'))
      .map((r) => r.slice(r.indexOf('\t') + 1))
  }
}
const few = (list: string[], most = 8) =>
  list.slice(0, most).join(', ') + (list.length > most ? ` and ${list.length - most} more` : '')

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
// Signatures would stand between the lines when the person asked git to show them.
const LOG = ['-c', 'log.showSignature=false']
const LEFT = /^\S+ (?:reset|checkout|am --abort|rebase: checkout|rebase\b.*\babort)/
/** Commits made here that no branch has: left behind by a reset or on no branch at all. */
async function leftBehind(copy: Copy, run: Git) {
  const log = await run(copy.folder, ...LOG, 'log', '-g', '--format=%H %gs', 'HEAD')
  const lost = await run(
    copy.folder,
    'rev-list',
    '--reflog',
    '--not',
    '--branches',
    '--tags',
    '--remotes'
  )
  // Making the copy is the first line of its history: none at all means git keeps none here.
  if (log.code !== 0 || lost.code !== 0 || !line(log)) {
    return
  }
  const gone = new Set(line(lost).split('\n'))
  const steps = line(log).split('\n')
  // Newest first. Amend and a rebase that ended put a newer commit in its place; those are no loss.
  return steps.filter((s, i) => gone.has(s.split(' ')[0]) && (!i || LEFT.test(steps[i - 1]))).length
}

/** Begun and not ended, which the list of changed files does not show. undefined: not known. */
async function halfDone(copy: Copy, run: Git) {
  for (const mark of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
    const { code } = await run(copy.folder, 'rev-parse', '--verify', '-q', mark)
    if (code !== 1) {
      return code === 0 ? true : undefined
    }
  }
  // Between two commits of a series only these tell it.
  const kept = ['rebase-apply', 'rebase-merge', 'sequencer']
  const at = await run(copy.folder, 'rev-parse', ...kept.flatMap((name) => ['--git-path', name]))
  const paths = line(at).split(/\r?\n/)
  if (at.code !== 0 || paths.length !== kept.length) {
    return
  }
  for (const path of paths) {
    const full = normal(path, copy.folder)
    const there = await lstat(hostPath(full)).then(
      () => true,
      (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? false : undefined)
    )
    // The folder it would be in has to be seen, or "not there" says nothing.
    if (there !== false || !(await lstat(hostPath(posix.dirname(full))).catch(() => undefined))) {
      return there || undefined
    }
  }
  // Commits only this copy has a name for.
  const own = await run(copy.folder, 'for-each-ref', 'refs/worktree', 'refs/bisect')
  return own.code === 0 ? !!own.out : undefined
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
  const stashes = await run(copy.folder, ...LOG, 'stash', 'list', '--format=%ct %gs')
  const behind = await leftBehind(copy, run)
  const half = await halfDone(copy, run)
  if (
    !now ||
    flags.code !== 0 ||
    stashes.code !== 0 ||
    behind === undefined ||
    half === undefined
  ) {
    return doubt('its files')
  }
  const asked = await innerGitSearch(copy.folder)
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
    now.filtered.length && `git sees these only through a filter: ${few(now.filtered)}`,
    stashed && `${stashed} stashed`,
    behind && `${behind} commit${behind === 1 ? '' : 's'} on no branch`,
    line(on) !== `refs/heads/${copy.branch}` && 'it is on another branch',
    half && 'a merge or the like is begun in it, or it has marks of its own',
    hidden && `${hidden} files git was told to overlook`,
    inner && 'another repository inside it',
    inner === undefined && 'its folders could not be read'
  ].filter((w): w is string => !!w)
}

/** Why the copy still holds work: not joined, or something in it that is nowhere else. */
export async function holdsWork(copy: Copy, run = git): Promise<string[]> {
  const state = await joined(copy, run)
  // It stays in any case: the questions about its files read the whole history, so ask them later.
  return state.joined ? unsaved(copy, run) : [state.why!]
}

/** Removes the copy, or says why it stays. Its branch always stays. `begin` is called just before. */
export async function removeCopy(
  boards: () => OpenTab[],
  n: Chat,
  { run = git, look = inTheWay, begin = () => {} } = {}
): Promise<{ removed: boolean; why: string[] }> {
  const copy = n.task?.copy
  const stays = (...why: string[]) => ({ removed: false, why })
  if (!copy) {
    return stays('there is no copy')
  }
  const { folder } = copy
  // The one shape in which the app made them.
  if (copy.branch !== `director-${posix.basename(folder)}`) {
    return stays('it is not a copy the app made')
  }
  if (!canLook(folder)) {
    return stays('what uses it can be seen only inside Linux')
  }
  const list = await run(copy.from, 'worktree', 'list', '--porcelain')
  const trees = list.out
    .split(/\r?\n/)
    .flatMap((l) => (l.startsWith('worktree ') ? l.slice(9) : []))
  // The first one is the project itself.
  if (list.code !== 0 || trees.indexOf(folder) < 1) {
    return stays('git does not list it as a copy')
  }
  const questions = async () => {
    // The open ones last: they can change at any moment.
    const user = (await savedUse(boards(), folder)) || (await openUse(boards(), n, folder))
    return user ? [user] : holdsWork(copy, run)
  }
  let why = await questions()
  if (why.length) {
    return stays(...why)
  }
  const other = await look(folder, trees)
  if (other) {
    return stays(other)
  }
  // That took its time: everything is asked once more, programs last, and the removal follows at once.
  why = await questions()
  const late = why.length ? undefined : await look(folder)
  if (why.length || late) {
    return stays(...why, ...(late ? [late] : []))
  }
  // That look took a while too, and a click is enough to open the chat again.
  // Only the open boards: reading all saved ones once more would make the wait longer again.
  const again = await openUse(boards(), n, folder)
  if (again) {
    return stays(again)
  }
  begin()
  // Without force: git refuses changed and new files itself, whatever the person has set.
  const gone = await run(
    copy.from,
    '-c',
    'status.showUntrackedFiles=normal',
    'worktree',
    'remove',
    folder
  )
  return gone.code === 0
    ? { removed: true, why: [] }
    : stays(gone.error.trim().split('\n').at(-1) || 'git did not remove it')
}

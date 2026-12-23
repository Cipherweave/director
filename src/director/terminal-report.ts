import { stripVTControlCharacters } from 'node:util'
import { nativeCheck, nativeInfo } from './native-launch'
import { targetFor } from './runtime'
import type { Chat } from './shared'

function plain(text: string) {
  return stripVTControlCharacters(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
}

export function lastOutput(text: string) {
  return plain(text.slice(-65536))
    .split('\n')
    .filter((line) => line.trim())
    .slice(-20)
    .join('\n')
    .slice(-8192)
}

/** True when the terminal host exits non zero within two seconds with nothing on screen. */
export function earlyExit(buffer: string, code: number | null, hostOnly: boolean, ms: number) {
  return hostOnly && !!code && !buffer.trim() && ms < 2000
}

/** The host refused: the same chat is open in another program. */
export const ALREADY_OPEN = 'This chat is already open'

/** What both programs say when the chat to go on with is gone. */
const NO_CHAT = /No conversation found with session ID|No saved session found with ID/

/** What Claude Code writes before it ends when it starts without internet; it may come without spaces. */
const NO_INTERNET = /Unabletoconnectto(Anthropic|OpenAI)services?Failedtoconnect/

export const LIMIT_REACHED = 'The limit of the plan is reached'
const TROUBLES: [RegExp, string][] = [
  [/rate|limit|overload/, LIMIT_REACHED],
  [/auth|oauth|login/, 'It is signed out'],
  [/billing|credit/, 'The plan needs attention (billing)']
]
/** Why the program could not go on with a turn, in plain words. */
export const turnTrouble = (error = '') =>
  TROUBLES.find(([re]) => re.test(error))?.[1] ?? 'The program could not go on'

export function terminalReport(node: Chat, folder: string, token: string, session: string) {
  node.terminalIssue = undefined
  const strays: string[] = []
  const check = nativeCheck && !folder.startsWith('/')
  const data: Chat['nativeCheck'] = check
    ? {
        program: targetFor(node.agent)?.program ?? '',
        version: nativeInfo(node.agent)?.version ?? 'unavailable',
        bytes: 0
      }
    : undefined
  node.nativeCheck = data
  const redact = (s: string) =>
    s
      .replaceAll(token, '[redacted]')
      .replaceAll(session, '[redacted]')
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{12,}/gi, '[redacted]')
      .replace(
        /((?:api[_-]?key|token|password|authorization)\s*[:=]\s*|Bearer )[^\r\n]+/gi,
        '$1[redacted]'
      )
  let first = Buffer.alloc(0)
  let exitCode: number | undefined
  let helperFailed = false
  let signal = ''
  return {
    feed(chunk: Buffer) {
      if (!data) {
        return
      }
      data.bytes += chunk.length
      if (first.length < 2000) {
        first = Buffer.concat([first, chunk.subarray(0, 2000 - first.length)])
        const safe = redact(first.toString('latin1'))
        data.firstHex = Buffer.from(safe, 'latin1').toString('hex')
        data.firstText = plain(Buffer.from(safe, 'latin1').toString())
      }
    },
    command(line: string) {
      if (data && line.startsWith('command: ')) {
        data.command = redact(line.slice(9))
        return true
      }
      return false
    },
    /** The host's own words: which program it started, and how that one ended. */
    fate(line: string) {
      if (!/^\{"(?:program|ended)":/.test(line)) {
        return false
      }
      try {
        signal = JSON.parse(line).ended?.signal ?? signal
      } catch {
        // Half a line: the exit code still tells.
      }
      return true
    },
    diagnostic(line: string) {
      const code = /^helper: program exit \((\d+)\)$/.exec(line)
      if (code) {
        exitCode = Number(code[1])
      } else {
        helperFailed = true
      }
    },
    timeout(buffer: string) {
      node.terminalIssue = {
        reason: 'Still waiting for the program to draw its terminal.',
        output: lastOutput(redact(buffer))
      }
    },
    /** A line the host wrote that is none of its reports: kept for the signals log. */
    stray(line: string) {
      if (line.trim() && !line.startsWith('{')) {
        strays.push(redact(line).slice(0, 200))
        strays.splice(0, strays.length - 5)
      }
    },
    noChat: (buffer: string) => NO_CHAT.test(plain(buffer.slice(-65536))),
    strays: () => strays.join(' | '),
    /** The host itself died at once, before anything was shown: worth one more start. */
    flaked: (buffer: string, helperCode: number | null, started: number) =>
      earlyExit(buffer, helperCode, exitCode == null && !helperFailed, Date.now() - started),
    /** It did not end by itself: its host went without a word, or something killed it. */
    gone() {
      if (helperFailed || strays.some((line) => line.startsWith(ALREADY_OPEN))) {
        return
      }
      const killed = !!signal || [129, 137, 143].includes(exitCode ?? 0)
      return killed ? 'killed' : exitCode == null ? 'silent' : undefined
    },
    ended(buffer: string, helperCode: number | null) {
      const open = strays.find((line) => line.startsWith(ALREADY_OPEN))
      if (exitCode && NO_INTERNET.test(plain(buffer.slice(-8192)).replace(/\s/g, ''))) {
        // Plain words over the old text say it; the program's own page would only be in the way.
        node.terminalIssue = undefined
        return `${node.agent === 'claude' ? 'Claude' : 'Codex'} could not reach the internet.`
      }
      const unsupportedReview =
        node.agent === 'codex' && /unexpected argument ['"]--approve-for-me/.test(buffer)
      const reason = unsupportedReview
        ? 'Update Codex to use automatic review, or turn it off in Settings.'
        : open
          ? open
          : signal
            ? `The program was ended from outside (${signal}).`
            : exitCode != null
              ? `The program exited with code ${exitCode}.`
              : helperFailed
                ? 'Director’s helper could not start the program.'
                : helperCode != null
                  ? `The terminal host exited with code ${helperCode}. The program’s exit code is unavailable.`
                  : 'The terminal closed without an exit code.'
      node.terminalIssue = { reason, output: lastOutput(redact(buffer)), exitCode }
      return reason
    }
  }
}

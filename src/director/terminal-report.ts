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

export function terminalReport(node: Chat, folder: string, token: string, session: string) {
  node.terminalIssue = undefined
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
        reason: buffer
          ? 'The program is running, but the terminal is still blank after 10 seconds.'
          : 'No output arrived in 10 seconds. The program is still running.',
        output: lastOutput(redact(buffer))
      }
    },
    ended(buffer: string, helperCode: number | null) {
      const reason =
        exitCode != null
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

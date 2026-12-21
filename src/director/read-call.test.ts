import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { callArgs, reply, roleFile } from './read-call'

describe('the small call', () => {
  it('has no tools, saves no chat and takes nothing of the person’s own settings', () => {
    expect(callArgs('claude', 'haiku', '/r')).toEqual(
      expect.arrayContaining(['--tools=', '--setting-sources=', '--no-session-persistence'])
    )
    const codex = callArgs('codex', '', '/r')
    expect(codex).toEqual(
      expect.arrayContaining(['--ephemeral', '--ignore-user-config', 'read-only', 'shell_tool'])
    )
    expect(codex).not.toContain('-m')
  })
  it('never leaves its text half written while another call reads it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'reader-'))
    const file = join(dir, 'reader.txt')
    writeFileSync(file, '')
    await roleFile(file)
    const first = statSync(file)
    expect(readFileSync(file, 'utf8')).toContain('JSON only')
    await roleFile(file)
    expect([statSync(file).ino, statSync(file).mtimeMs]).toEqual([first.ino, first.mtimeMs])
    expect(readdirSync(dir)).toEqual(['reader.txt'])
    rmSync(dir, { recursive: true })
  })
  it('takes the answer and its tokens from the lines of both programs', () => {
    const claude = `${JSON.stringify({ type: 'result', result: '{}', usage: { input_tokens: 3, cache_read_input_tokens: 4, output_tokens: 5 } })}\nend`
    expect(reply('claude', claude)).toEqual({ text: '{}', spent: { in: 7, out: 5 } })
    const codex = [
      { type: 'item.completed', item: { type: 'agent_message', text: '{"items":[]}' } },
      { type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 1 } }
    ]
    expect(reply('codex', codex.map((x) => JSON.stringify(x)).join('\n'))).toEqual({
      text: '{"items":[]}',
      spent: { in: 9, out: 1 }
    })
    expect(reply('claude', JSON.stringify({ type: 'result', is_error: true }))).toBeUndefined()
  })
})

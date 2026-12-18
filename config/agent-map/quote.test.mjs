import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { quotePath } from '../../src/director/quote.ts'

const paths = ['$(x)', '`x`', '"; x', "a'b", 'a!b', 'a b', '-flag']
for (const shell of ['posix', 'powershell', 'cmd']) {
  for (const bad of ['first\nsecond', 'escape\x1b[201~', 'a\rb', '\x9b201~']) {
    assert.throws(() => quotePath(bad, shell))
  }
}
for (const path of paths) {
  if (process.platform !== 'win32') {
    const result = execFileSync(
      '/bin/sh',
      ['-c', `x(){ printf INJECTED; }; printf %s ${quotePath(path, 'posix')}`],
      { encoding: 'utf8' }
    )
    assert.equal(result, path === '-flag' ? './-flag' : path)
  }
  if (process.env.TEST_PWSH || process.platform === 'win32') {
    const result = execFileSync(
      process.env.TEST_PWSH || 'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `function x {'INJECTED'}; [Console]::Write(${quotePath(path, 'powershell')})`
      ],
      { encoding: 'utf8', windowsHide: true }
    )
    assert.equal(result, path === '-flag' ? '.\\-flag' : path)
  }
}
assert.equal(quotePath("a'b", 'powershell'), "'a''b' ")
for (const path of ['$(x)', '"; x', 'a&x', 'a|b', 'a^b', 'a<b', 'a>b', '%PATH%', '!x!']) {
  assert.throws(() => quotePath(path, 'cmd'))
}
assert.equal(quotePath('two words', 'cmd'), '"two words" ')
console.log('Literal paths and rejected control characters verified.')

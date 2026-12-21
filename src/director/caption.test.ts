import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'caption.css'), 'utf8')
const BARS = [
  '.chat > header',
  '.am-team > .am-toolbar',
  '.am-list .am-title',
  '.settings-page header'
]

describe('the bar controls keep their edge pixels out of the window drag area', () => {
  const halo = css.match(/::after \{[^}]*\}/g)?.find((r) => r.includes('app-region: no-drag')) ?? ''
  it('has a transparent no-drag halo past every control of every bar and of the window buttons', () => {
    // The halo selector must name the same bars as the drag rule, or a bar's controls lose their edge pixels again.
    const rule = css.slice(0, css.indexOf('::after {'))
    const selector = rule.slice(rule.lastIndexOf(':where(.chat'))
    for (const bar of [...BARS, '.caption']) expect(selector).toContain(bar)
    expect(halo).toContain("content: ''")
    expect(halo).toContain('pointer-events: none')
  })
  it('reaches at least 2 px past the padding box, so also 1 px past a 1 px border, at any scaling', () => {
    expect(Number(halo.match(/inset: -(\d+)px/)?.[1])).toBeGreaterThanOrEqual(2)
  })
  it('makes the control the halo hangs on its positioning parent', () => {
    expect(css).toMatch(/\{\s*position: relative;\s*\}/)
  })
})

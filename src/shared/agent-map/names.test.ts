import { describe, expect, it } from 'vitest'
import { areaName, called, calledBy, taskWord } from './names'

describe('one quiet word for a command that runs on', () => {
  it.each([
    ['Wait for the build to finish', 'npm run build', 'Waiting'],
    ['Run the page tests in the background', undefined, 'Testing'],
    ['Build the shop again and check it', undefined, 'Building'],
    ['Watch the log until the shop is open', undefined, 'Watching'],
    ['Download the price list', 'curl example.com', 'Running'],
    // Not a sentence: what counts is the command.
    ['cd /home/sam/shop && npx vitest run', 'cd /home/sam/shop && npx vitest run', 'Testing'],
    ['Background task', 'until test -f done; do sleep 5; done', 'Waiting'],
    ['Background task', 'tail -n 20 -F shop.log', 'Watching'],
    ['Background task', 'npm run build', 'Building'],
    ['Background task', undefined, 'Running'],
    // To check something is no test: what counts is the command.
    ['Check the disk every ten minutes', 'while :; do df /; sleep 600; done', 'Waiting'],
    ['Check the news', 'pgrep -af poll.sh; tail -n 5 poll.log', 'Running'],
    ['Check the shop', 'npx vitest run', 'Testing'],
    // A word inside another one, or in a path, says nothing.
    ['Latest attest of the shop', undefined, 'Running'],
    ['Read ~/tests/notes.txt; cat it', 'cat ~/tests/notes.txt', 'Running']
  ])('%s', (name, command, word) => {
    expect(taskWord({ name, command })).toBe(word)
  })
})

describe('what the person calls an agent', () => {
  const manager = { id: 'm', name: 'Web site', label: 'Shop' }
  it('stands in the place of its name, and only there', () => {
    expect(called(manager)).toBe('Shop')
    expect(called({ ...manager, label: undefined })).toBe('Web site')
  })
  it('is also over its lines in any chat, where only its name is known', () => {
    const prices = { id: 'p', name: 'Prices' }
    const by = calledBy([manager, prices], prices)
    expect([by('Web site'), by('Prices'), by('You')]).toEqual(['Shop', undefined, undefined])
  })
  it('never stands over the lines of a namesake', () => {
    const one = { id: '1', name: 'Reader', label: 'Photos' }
    const two = { id: '2', name: 'Reader' }
    expect(calledBy([manager, one, two], manager)('Reader')).toBeUndefined()
    expect(calledBy([manager, one, two], two)('Reader')).toBeUndefined()
    expect(calledBy([manager, one, two], one)('Reader')).toBe('Photos')
  })
  it('looks through all agents once for a whole chat, not once for each line', () => {
    let looked = 0
    const many = Array.from({ length: 1000 }, (_, i) => ({
      id: `${i}`,
      label: `Called ${i}`,
      get name() {
        looked++
        return `Agent ${i}`
      }
    }))
    const by = calledBy(many, manager)
    for (let line = 0; line < 1000; line++) {
      expect(by(`Agent ${line}`)).toBe(`Called ${line}`)
    }
    expect(looked).toBe(1000)
  })
  it("is also the head of the manager's own section, never of another subject", () => {
    expect(areaName({ name: 'web site', manager: 'm' }, [manager])).toBe('Shop')
    expect(areaName({ name: 'Prices', manager: 'm' }, [manager])).toBe('Prices')
    expect(areaName({ name: 'Web site', manager: 'gone' }, [manager])).toBe('Web site')
  })
})

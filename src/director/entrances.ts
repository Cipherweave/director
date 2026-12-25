import { useLayoutEffect } from 'react'

export function useEntrances() {
  useLayoutEffect(() => {
    const selector = '.messages article > :not(.part), .messages .part > *, .am-area, .am-task'
    const seen = new WeakSet<Element>()
    const root = document.querySelector('main')!
    const observer = new MutationObserver((records) => {
      const groups = new Map<Element, number>()
      const reduced = document.documentElement.dataset.reduced === 'true'
      for (const change of records) {
        for (const added of Array.from(change.addedNodes)) {
          if (!(added instanceof HTMLElement) || !added.isConnected) {
            continue
          }
          const rows = added.matches(selector)
            ? [added]
            : Array.from(added.querySelectorAll(selector))
          for (const row of rows) {
            const pane = row.closest('.messages,.am-list,.am-team')
            // An old part drawn later was there all along (Messages.tsx).
            const old = row.matches('.thinking, .part[data-late] > *')
            if (records.length > 20 || !pane || seen.has(row) || old) {
              continue
            }
            seen.add(row)
            const index = groups.get(pane) ?? 0
            groups.set(pane, index + 1)
            const rise = reduced ? {} : { translate: ['0 6px', '0 0'] }
            row.animate(
              { opacity: [0, 1], ...rise },
              {
                duration: 180,
                delay: Math.min(index, 10) * 40,
                easing: 'ease-out',
                fill: 'backwards',
                id: 'director-row'
              }
            )
          }
        }
      }
    })
    observer.observe(root, { subtree: true, childList: true })
    return () => observer.disconnect()
  }, [])
}

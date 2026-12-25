import { useLayoutEffect } from 'react'

/**
 * Tells the whole page what it shows, as `data-…` on <html>. Not with `:has()` on html or body: then
 * every message that comes in makes the browser look at the style of everything else again.
 */
export function useShown(name: 'welcome' | 'settings', how?: string) {
  useLayoutEffect(() => {
    if (how === undefined) {
      return
    }
    const { dataset } = document.documentElement
    dataset[name] = how
    return () => void delete dataset[name]
  }, [name, how])
}

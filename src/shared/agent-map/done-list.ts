/** The Done list: one closed row per subject, newest first, items under small day lines. */
export const SHOWN = 8

export type DoneItem = { id: string; at: number }
export type DoneArea<T extends DoneItem> = { id: string; name: string; checks: T[] }
export type DoneDay<T extends DoneItem> = { key: string; label: string; items: T[] }
export type DoneGroup<T extends DoneItem> = {
  id: string
  name: string
  count: number
  newest: number
  items: T[]
}

const dayStart = (at: number) => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
const upper = (s: string) => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s)

/** Today, Yesterday, then the date; a year only when it is not this one. No time of day known: Earlier. */
export function dayLabel(at: number, now: number): string {
  if (!at || at <= 0) {
    return 'Earlier'
  }
  const days = Math.round((dayStart(now) - dayStart(at)) / 86400000)
  if (days <= 0) {
    return upper(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(0, 'day'))
  }
  if (days === 1) {
    return upper(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-1, 'day'))
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(at)
}
export const timeWords = (at: number) =>
  at > 0 ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
/** The newest time of a subject: the clock today, the day otherwise. */
export const newestWords = (at: number, now: number) =>
  dayStart(at) === dayStart(now) && at > 0 ? timeWords(at) : dayLabel(at, now)

/** Subjects with at least one filed item, the one that finished last on top; items newest first. */
export function doneGroups<T extends DoneItem>(areas: DoneArea<T>[]): DoneGroup<T>[] {
  return areas
    .map((a) => {
      const items = a.checks.toSorted((x, y) => y.at - x.at)
      return { id: a.id, name: a.name, count: items.length, newest: items[0]?.at ?? 0, items }
    })
    .filter((g) => g.count > 0)
    .toSorted((x, y) => y.newest - x.newest)
}
/** What one open subject shows: the newest eight (all when asked), cut into days. */
export function doneView<T extends DoneItem>(
  g: DoneGroup<T>,
  all: boolean,
  now: number
): { days: DoneDay<T>[]; hidden: number } {
  const shown = all ? g.items : g.items.slice(0, SHOWN)
  const days: DoneDay<T>[] = []
  for (const item of shown) {
    const label = dayLabel(item.at, now)
    const last = days.at(-1)
    if (last?.label === label) {
      last.items.push(item)
    } else {
      days.push({ key: `${g.id}:${label}`, label, items: [item] })
    }
  }
  return { days, hidden: g.count - shown.length }
}

/** What stays open after a restart. Anything that is not a plain record of ids is dropped. */
export type DoneOpen = { done: boolean; subjects: Record<string, true>; all: Record<string, true> }
export function parseOpen(text: string | null): DoneOpen {
  const out: DoneOpen = { done: false, subjects: {}, all: {} }
  try {
    const raw = JSON.parse(text || '{}')
    out.done = raw?.done === true
    for (const k of ['subjects', 'all'] as const) {
      for (const [id, v] of Object.entries(raw?.[k] ?? {})) {
        if (v === true && typeof id === 'string') {
          out[k][id] = true
        }
      }
    }
  } catch {
    // A damaged value is the same as none.
  }
  return out
}

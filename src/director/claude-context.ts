import type { Frame } from './frame'

type Data = Record<string, unknown>
const object = (v: unknown): Data => (v && typeof v === 'object' ? (v as Data) : {})

/** How full the context is, from the usage numbers Claude sends with each reply. */
export function claudeContext() {
  let tokens: number | undefined
  let model = ''
  return (f: Frame) => {
    if (f.type === 'assistant' && f.message?.usage) {
      const u = object(f.message.usage)
      model = f.message.model ?? ''
      tokens =
        Number(u.input_tokens) +
        Number(u.cache_creation_input_tokens ?? 0) +
        Number(u.cache_read_input_tokens ?? 0) +
        Number(u.output_tokens ?? 0)
    }
    const usage = object(object(f).modelUsage)
    const max = Number(
      object(
        usage[model] ?? (Object.keys(usage).length === 1 ? Object.values(usage)[0] : undefined)
      ).contextWindow
    )
    if (max > 0 && tokens != null && Number.isFinite(tokens) && tokens >= 0) {
      return Math.min(100, Math.round((tokens * 100) / max))
    }
    return undefined
  }
}

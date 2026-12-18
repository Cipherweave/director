export function programNotice(text: string) {
  if (/^\s*(?:Stop |SubagentStop )?hook feedback:\s/i.test(text)) {
    return 'Hook feedback'
  }
  const tag = /^\s*<(task-notification|system-reminder|hook[-_][\w-]+)(?=[\s>])/i.exec(text)?.[1]
  if (!tag) {
    return
  }
  if (tag.toLowerCase() === 'system-reminder') {
    return 'System reminder'
  }
  if (tag.toLowerCase() !== 'task-notification') {
    return 'Hook feedback'
  }
  const header = text.split('<summary>', 1)[0]
  const status = /<status>\s*([\w-]+)/i.exec(header)?.[1]?.toLowerCase()
  const label =
    status === 'failed'
      ? 'failed'
      : status === 'running'
        ? 'started'
        : status === 'stopped'
          ? 'stopped'
          : 'finished'
  const raw =
    /<command-name>([^<]+)<\/command-name>/i.exec(header)?.[1] ??
    /<summary>\s*Background (?:command|task) ["“]([^"”<>]+)["”]/i.exec(text)?.[1] ??
    /<command>([^<]+)<\/command>/i.exec(header)?.[1]
  const name = raw?.replace(/\s+/g, ' ').trim().slice(0, 80)
  return `Background task ${label}${name ? ` · ${name}` : ''}`
}

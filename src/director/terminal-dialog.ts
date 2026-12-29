const dialogs: [string, RegExp][] = [
  ['workspace trust (safety check)', /quick safety check:/i],
  ['workspace trust (repository)', /yes, i trust this repository/i],
  ['workspace trust (accept option)', /yes, i trust this folder/i],
  [
    'workspace trust (question)',
    /do you (?:want to )?trust (?:the |this |these )?(?:folder|files|directory|project|repository)/i
  ],
  ['workspace trust (access banner)', /^accessing workspace:/im],
  [
    'codex folder trust',
    /^[ \t]*trust this folder\? codex\b[\s\S]{0,600}^[ \t]*[❯›]?[ \t]*1\. trust and continue\b/im
  ],
  ['cloud memory', /(?:use|enable|allow|turn on) cloud memory|cloud memory\?/i],
  [
    'sign in',
    /select (?:a )?login method|^(?:please )?(?:sign in|log in|authentication required)\b|paste (?:the )?(?:code|token) here/im
  ],
  // Codex asks these before its first prompt. Its notice "Update available!" in a box is no question.
  [
    'hooks to trust',
    /^[ \t]*hooks need review[ \t]*\r?\n(?:[^\n]*\n){0,8}[ \t]*[❯›]?[ \t]*1\. review hooks[ \t]*\r?\n[ \t]*[❯›]?[ \t]*2\. trust all and continue\b(?:[^\n]*\n){1,5}[ \t]*enter confirm\s*·\s*esc skip[ \t\r\n]*$/im
  ],
  ['update', /update available[\s\S]*^\s*[❯›]?\s*1\. update now\b/im],
  ['setup', /choose the text style|choose (?:a |your )?theme/i],
  [
    'update',
    /^(?:install (?:the )?(?:new version|update)|update (?:available|now)|upgrade now|new version available)\b/im
  ],
  [
    'permission',
    /do you want to (?:allow|proceed|run|make|apply)|permission required|approve (?:this |these )?(?:command|hook)|allow .+\?$/im
  ],
  ['old chat', /^\s*[❯›]?\s*1\. resume from summary\b/im],
  [
    'choice',
    /enter to (?:confirm|continue|select|accept)|esc to cancel|^\s*[❯›]\s*(?:\d+\.\s*)?(?:yes|no|cancel|allow|deny|sign in)\b|\[y\/n\]|\(y\/n\)/im
  ]
]
/** `claude`: only Claude asks about an old chat; in Codex such words are part of an answer. */
export function terminalDialog(screen: string, claude = true) {
  const text = screen.replaceAll('\u00a0', ' ')
  for (const [reason, re] of dialogs) {
    if ((claude || reason !== 'old chat') && re.test(text)) {
      return reason
    }
  }
  return ''
}

/**
 * Claude asks how to go on with an old, long chat ("This session is 9h 5m old and 300.5k tokens"),
 * and has no start option that answers it. The person does. The number of the choice its mark stands on, only when the
 * whole question is the last thing on the screen: a reply may quote it.
 */
export function oldChatChoice(screen: string) {
  const text = screen.replace(/\s+/g, ' ').trimEnd()
  const found =
    /This session is [^❯]{1,60} tokens\. [^❯]{0,200}?(❯ )?1\. Resume from summary\b[^❯]{0,60}?(❯ )?2\. Resume full session\b[^❯]{0,40}?(❯ )?3\. Don['’]t ask again enter to confirm · esc to cancel$/.exec(
      text
    )
  const marks = found?.slice(1).flatMap((mark, i) => (mark ? [i + 1] : []))
  return marks?.length === 1 ? marks[0] : undefined
}

/** The questions Codex asks before its first prompt, said for someone who never saw one. */
export function startQuestion(reason: string) {
  if (reason === 'hooks to trust') {
    return 'Codex asks you to check commands it would run by itself. Director adds some, to follow its work; others may be there too. Press 1 to read them before you decide.'
  }
  if (reason === 'codex folder trust') {
    return 'Codex asks whether it may work in this folder. Open Terminal and press Enter on “Trust and continue”, or choose the other answer to turn it down.'
  }
  // Director signs Claude in with `claude auth login`, which skips Claude's own first-run screens:
  // a new person's first session opens on them.
  // Claude's own trust question for the folder the person chose. Its first answer, already
  // selected, is "No, exit": Enter alone closes Claude.
  if (reason === 'workspace trust (repository)') {
    return 'Claude asks whether it may work in this repository. Move to “Yes, I trust this repository” with the arrow keys, then press Enter. A “No” choice turns it down.'
  }
  if (reason.startsWith('workspace trust')) {
    return 'Claude asks whether it may work in this folder. Choose “Yes, I trust this folder” with the down arrow, then press Enter. “No, exit” closes Claude.'
  }
  if (reason === 'setup') {
    return 'Claude asks how its text should look, only the first time. Press Enter to keep the usual look; Claude may ask one or two more first-time questions the same way.'
  }
  if (reason === 'old chat') {
    return 'Claude asks how to go on with this long chat: from a summary, or in full. Answer it in Terminal. “Don’t ask again” is Claude’s own way to end this question.'
  }
  return reason === 'update'
    ? 'Codex asks about an update. Press 1 to update or 2 to skip.'
    : undefined
}

// xterm sends device, focus, colour and mouse reports through the same channel as typing.
export function terminalReply(text: string) {
  const esc = String.fromCharCode(27)
  if (!text.startsWith(esc)) {
    return false
  }
  // The mouse over a program that follows it (Claude's full screen view): not typing either.
  if (
    text
      .split(esc)
      .slice(1)
      .every((part) => /^\[<\d+;\d+;\d+[Mm]$/.test(part))
  ) {
    return true
  }
  const body = text.slice(1)
  if (
    /^\[(?:[IO]|[?>]?[\d;]+c|\??\d+;\d+R|0n|\?997;[12]n|\?\d+u|[468];\d+;\d+t|\?[\d;]+\$y)$/.test(
      body
    )
  ) {
    return true
  }
  const end = text.endsWith(`${esc}\\`) ? 2 : text.endsWith(String.fromCharCode(7)) ? 1 : 0
  if (
    end === 2 &&
    /^P(?:>\|xterm\.js\([\w.-]+\)|[01]\$r[\d;:]*[\w \"]{0,3})$/.test(body.slice(0, -end))
  ) {
    return true
  }
  return (
    !!end &&
    /^\](?:1[012]|4;\d+);rgb:[a-f\d]{1,4}\/[a-f\d]{1,4}\/[a-f\d]{1,4}$/i.test(body.slice(0, -end))
  )
}

/**
 * The line both programs draw beside the prompt while a turn runs ("… esc to interrupt").
 * Only the rows around the prompt count: the same words inside a reply are not a signal.
 */
export function busyLine(screen: string) {
  const rows = screen.replaceAll('\u00a0', ' ').split('\n')
  const prompt = rows.findLastIndex((row) => /^\s*(?:[│┃]\s*)?[❯›]/.test(row))
  const near =
    prompt === -1
      ? rows.slice(-6)
      : [...rows.slice(Math.max(0, prompt - 5), prompt), ...rows.slice(prompt + 1)]
  return near.some((row) => /[(·•]\s*[^()]{0,80}\besc to interrupt\b/i.test(row))
}

/**
 * Follows the busy line of one session. It must have been gone once since the last idle signal
 * before it counts, so a reply that only quotes those words can never hold a session "working".
 */
export function busyWatch(text: () => string) {
  let calm = false
  return {
    idle() {
      calm = false
    },
    shown: () => busyLine(text()),
    /** True when a turn nobody announced has begun. */
    began(working: boolean) {
      if (!busyLine(text())) {
        calm = true
        return false
      }
      return !working && calm
    }
  }
}

/** As it may stand in a terminal: a tab as spaces, and no other sign that is a key there. */
export const typable = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    // eslint-disable-next-line no-control-regex -- Why: exactly these are taken out.
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')

/** A message as it is typed into a terminal: one text, no control characters. */
export function typedLine(text: string, images: boolean) {
  const line = typable(text)
  if (!line.trim() && !images) {
    throw new Error('Open Terminal to enter this message.')
  }
  return line
}

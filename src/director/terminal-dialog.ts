const dialogs: [string, RegExp][] = [
  ['workspace trust (safety check)', /quick safety check:/i],
  ['workspace trust (accept option)', /yes, i trust this folder/i],
  [
    'workspace trust (question)',
    /do you (?:want to )?trust (?:the |this |these )?(?:folder|files|directory|project)/i
  ],
  ['workspace trust (access banner)', /^accessing workspace:/im],
  ['cloud memory', /(?:use|enable|allow|turn on) cloud memory|cloud memory\?/i],
  [
    'sign in',
    /select (?:a )?login method|^(?:please )?(?:sign in|log in|authentication required)\b|paste (?:the )?(?:code|token) here/im
  ],
  ['setup', /choose the text style|choose (?:a |your )?theme/i],
  [
    'update',
    /^(?:install (?:the )?(?:new version|update)|update (?:available|now)|upgrade now|new version available)\b/im
  ],
  [
    'permission',
    /do you want to (?:allow|proceed|run|make|apply)|permission required|approve (?:this |these )?(?:command|hook)|allow .+\?$/im
  ],
  [
    'choice',
    /enter to (?:confirm|continue|select|accept)|esc to cancel|^\s*[❯›]\s*(?:\d+\.\s*)?(?:yes|no|cancel|allow|deny|sign in)\b|\[y\/n\]|\(y\/n\)/im
  ]
]
export function terminalDialog(screen: string) {
  const text = screen.replaceAll('\u00a0', ' ')
  for (const [reason, re] of dialogs) {
    if (re.test(text)) {
      return reason
    }
  }
  return ''
}

// xterm sends device, focus and colour reports through the same channel as typing.
export function terminalReply(text: string) {
  const esc = String.fromCharCode(27)
  if (!text.startsWith(esc)) {
    return false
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
  if (end === 2 && /^P>\|xterm\.js\([\w.-]+\)$/.test(body.slice(0, -end))) {
    return true
  }
  return (
    !!end &&
    /^\](?:1[012]|4;\d+);rgb:[a-f\d]{1,4}\/[a-f\d]{1,4}\/[a-f\d]{1,4}$/i.test(body.slice(0, -end))
  )
}

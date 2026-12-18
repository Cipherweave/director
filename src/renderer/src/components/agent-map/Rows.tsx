import { Tooltip, TooltipTrigger, TooltipContent } from '../ui/tooltip'
import { useEffect, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Minus, Bot, Activity } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import gemini from '../../../../shared/agent-icons/gemini.png'
import type { AgentNode } from '../../../../shared/agent-map/types'

export function Clipped({ children, extra }: { children: ReactNode; extra?: string }) {
  const [tip, setTip] = useState('')
  function measure(element: HTMLElement) {
    const cut = Array.from(
      element.querySelectorAll<HTMLElement>('strong,.am-model,.am-text')
    ).filter(
      (el) =>
        el.scrollWidth > el.clientWidth || (el.classList.contains('am-model') && !el.clientWidth)
    )
    setTip([...cut.map((el) => el.innerText), extra].filter(Boolean).join(' · '))
  }
  return (
    <Tooltip>
      <TooltipTrigger
        asChild
        onPointerEnter={(e) => measure(e.currentTarget)}
        onFocus={(e) => measure(e.currentTarget)}
      >
        {children}
      </TooltipTrigger>
      {tip && (
        <TooltipContent className="max-w-xs break-words" sideOffset={6}>
          {tip}
        </TooltipContent>
      )}
    </Tooltip>
  )
}
export function Work({ text, active }: { text: string; active: boolean }) {
  return (
    <span className="am-text">
      {text}
      {active && <span aria-hidden className="am-sweep" data-copy={text} />}
    </span>
  )
}
function Rolling({ node }: { node: AgentNode }) {
  const [slot, set] = useState(() => ({ text: node.line, previous: '', at: Date.now() }))
  useEffect(() => {
    if (slot.text === node.line) {
      return
    }
    const timer = setTimeout(
      () => set({ previous: slot.text, text: node.line, at: Date.now() }),
      Math.max(0, 600 - Date.now() + slot.at)
    )
    return () => clearTimeout(timer)
  }, [node.line, slot])
  return (
    <span className="am-roll">
      {slot.previous && (
        <span key={`out${slot.at}`} aria-hidden className="am-out">
          {slot.previous}
        </span>
      )}
      <span key={slot.at} className={slot.previous ? 'am-in' : ''}>
        <Work text={slot.text} active={node.state === 'Working'} />
      </span>
    </span>
  )
}
export function Building() {
  return (
    <svg className="am-build" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={1 + (i % 2) * 8}
          y={9 - Math.floor(i / 2) * 8}
          width="6"
          height="6"
          rx="1"
          fill="currentColor"
          style={{ animationDelay: `${i * 0.26}s` }}
        />
      ))}
    </svg>
  )
}
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="am-fold" data-open={open} inert={!open}>
      <div>{children}</div>
    </div>
  )
}
function Logo({ agent }: { agent: string }) {
  if (agent === 'claude') {
    return <ClaudeIcon size={16} />
  }
  if (agent === 'codex' || agent === 'openai') {
    return <OpenAIIcon size={16} />
  }
  if (agent === 'gemini') {
    return <img width={16} height={16} alt="Google" src={gemini} />
  }
  return <Bot size={16} />
}
export function Row({
  node,
  compact,
  chosen,
  select,
  now,
  animate,
  remove,
  branch
}: {
  remove?: (id: string) => void
  branch?: { open: boolean; toggle: () => void }
  node: AgentNode
  compact: boolean
  chosen: boolean
  select: (node: AgentNode) => void
  now: number
  animate: boolean
}) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [ask, confirm] = useState(false)
  const bg = node.background ?? 0
  const history = node.steps ?? []
  const live = node.state === 'Working'
  const done = node.state === 'Done'
  const secs = Math.max(0, Math.floor(((node.end ?? now) - node.start) / 1000))
  const time = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`
  const [initial] = useState(node.state)
  return (
    <div
      className={compact ? 'am-content am-compact' : 'am-content'}
      data-kept={node.kept}
      data-state={node.state}
      data-new={animate}
    >
      <div className="am-head">
        <Clipped extra={compact ? node.line : undefined}>
          <Button
            className="am-node"
            variant="ghost-inset"
            data-agent={node.id}
            aria-pressed={chosen}
            data-current={chosen}
            onClick={() => select(node)}
          >
            <span className="am-top">
              <span className="am-mark">
                {live ? (
                  <i className="am-dot" />
                ) : done ? (
                  <Check
                    className={initial !== 'Done' || animate ? 'am-pop' : ''}
                    strokeWidth={1.5}
                  />
                ) : ['Failed', 'Stopped', 'Connection lost'].includes(node.state) ? (
                  <Minus />
                ) : (
                  <i className="am-ring" />
                )}
              </span>
              <Logo agent={node.agent} />
              <strong>{/^Speed [a-f0-9-]{36}$/i.test(node.name) ? 'Speed' : node.name}</strong>
              {node.helper && <small>View only</small>}
              {!compact && <small className="am-model">{node.model || node.agent}</small>}
              {node.kept && <small className="am-kept">Always on</small>}
              <span className="am-state">{node.state}</span>
              {!compact && node.start > 0 && <small className="am-clock">{time}</small>}
            </span>
            {!compact &&
              (node.parent ? (
                <Rolling node={node} />
              ) : (
                <span className="am-roll">
                  <span key={node.line} className="am-in">
                    <Work text={node.line} active={node.state === 'Working'} />
                  </span>
                </span>
              ))}
          </Button>
        </Clipped>
        {node.kept && remove && !node.closing && (
          <Button
            variant="ghost-inset"
            size="sm"
            className="am-remove"
            aria-expanded={ask}
            onClick={() => confirm(!ask)}
          >
            Remove
          </Button>
        )}
        {branch && (
          <Button
            variant="ghost-inset"
            size="icon-sm"
            className="am-collapse"
            aria-label={`Helpers for ${node.name}`}
            aria-expanded={branch.open}
            onClick={branch.toggle}
          >
            <ChevronRight />
          </Button>
        )}
        {history.length > 0 && (
          <Button
            variant="ghost-inset"
            size="icon-sm"
            className="am-history"
            aria-label={`Steps for ${node.name}`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <ChevronRight />
          </Button>
        )}
      </div>
      {node.kept && remove && (
        <Fold open={ask && !node.closing}>
          <div className="am-ask">
            <span>
              {bg
                ? `This stops its ${bg} background task${bg === 1 ? '' : 's'} and closes ${node.name}.`
                : `This closes ${node.name}.`}
            </span>
            <Button variant="ghost-inset" size="sm" onClick={() => confirm(false)}>
              Keep
            </Button>
            <Button
              variant="ghost-inset"
              size="sm"
              className="am-go"
              onClick={() => {
                confirm(false)
                remove(node.id)
              }}
            >
              Remove
            </Button>
          </div>
        </Fold>
      )}
      {history.length > 0 && (
        <Fold open={open}>
          {history.length > 5 && (
            <Button variant="ghost-inset" size="sm" onClick={() => setAll(!all)}>
              {all ? 'Show latest' : `+${history.length - 5} earlier steps`}
            </Button>
          )}
          {history.slice(all ? 0 : -5).map((step, i) => (
            <div
              className="am-step"
              key={history.length - Math.min(history.length, all ? history.length : 5) + i}
            >
              <Activity size={16} />
              <Work text={step} active={false} />
            </div>
          ))}
        </Fold>
      )}
    </div>
  )
}
export function Branch({
  children,
  animate,
  leaving = false,
  directHelper = false
}: {
  children: ReactNode
  animate: boolean
  leaving?: boolean
  directHelper?: boolean
}) {
  return (
    <div
      className="am-branch"
      data-leaving={leaving}
      data-new={animate && !leaving}
      data-direct-helper={directHelper}
    >
      <svg className="am-arc" width="26" height="20" viewBox="0 0 26 20" aria-hidden="true">
        <path
          d={
            directHelper
              ? 'M0.5 0A10 10 0 0 0 10.5 10H38.5A10 10 0 0 1 48.5 20'
              : 'M0.5 0A10 10 0 0 0 10.5 10H14.5A10 10 0 0 1 24.5 20'
          }
          pathLength={1}
          fill="none"
          stroke="currentColor"
        />
      </svg>
      {children}
    </div>
  )
}

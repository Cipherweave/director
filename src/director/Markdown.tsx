import { memo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remend from 'remend'
import { Button } from '@/components/ui/button'
import { send, report } from './client'

function Snippet({ children }: { children?: React.ReactNode }) {
  const code = useRef<HTMLPreElement>(null)
  const [copied, set] = useState(false)
  return (
    <div className="snippet">
      <Button
        size="sm"
        variant="ghost"
        onClick={() =>
          void navigator.clipboard
            .writeText(code.current?.textContent ?? '')
            .then(() => {
              set(true)
              setTimeout(() => set(false), 1800)
            })
            .catch(report)
        }
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <pre ref={code}>{children}</pre>
    </div>
  )
}
const plugins = [remarkGfm]
export const Answer = memo(function Answer({ text, partial }: { text: string; partial?: boolean }) {
  return (
    <div className="answer">
      <Markdown
        remarkPlugins={plugins}
        skipHtml
        components={{
          pre: Snippet,
          table: ({ children }) => (
            <div className="table-scroll">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault()
                  send('web', undefined, href)
                }}
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            )
        }}
      >
        {partial ? remend(text) : text}
      </Markdown>
    </div>
  )
})

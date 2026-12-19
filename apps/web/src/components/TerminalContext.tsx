import { useLayoutEffect, type RefObject } from 'react'
import { create } from 'zustand'
import { terminalLimit, type useTaskComposerDraft } from '../state/task-composer-drafts'

interface Receiver {
  remaining: number
  attach(text: string): void
}

export const useTerminalReceiver = create<{ receiver: Receiver | null }>(() => ({ receiver: null }))

export function TerminalContext({ draft, input, disabled }: {
  draft: ReturnType<typeof useTaskComposerDraft>
  input: RefObject<HTMLTextAreaElement | null>
  disabled: boolean
}) {
  const { terminal: selections, setTerminal } = draft
  useLayoutEffect(() => {
    if (disabled) return
    const receiver = {
      remaining: terminalLimit - selections.reduce((total, text) => total + text.length, 0),
      attach(text: string) {
        setTerminal([...selections, text])
        input.current?.focus()
      }
    }
    useTerminalReceiver.setState({ receiver })
    return () => { useTerminalReceiver.setState({ receiver: null }) }
  }, [disabled, input, selections, setTerminal])
  if (!selections.length) return null
  return <ul aria-label="Terminal context" className="max-h-36 overflow-y-auto border-b border-dashed border-line px-3 py-2">
    {selections.map((text, index) => <li key={index} className="flex items-start gap-2 text-xs text-dim">
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer truncate hover:text-fg">Terminal · {text.includes('\n') ? `${text.split('\n').length} lines` : '1 line'} · {text}</summary>
        <pre className="whitespace-pre-wrap break-all py-1 text-soft">{text}</pre>
      </details>
      <button type="button" disabled={disabled} aria-label={`Remove terminal selection ${index + 1}`} className="px-1 hover:text-fg"
        onClick={() => setTerminal(selections.filter((_, i) => i !== index))}>×</button>
    </li>)}
  </ul>
}

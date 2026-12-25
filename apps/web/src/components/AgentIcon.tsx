import type { JSX } from 'react'
import { ProviderIcon } from './ProviderIcon'

/**
 * Logo marks live in /public so they can be reused anywhere in the app (and by
 * anything else that needs the raw file). Agents without a mark fall back to a
 * monogram, so a new agent never renders a broken image.
 */
const MARKS: Record<string, string> = {
}

export function AgentIcon({
  agentId,
  label,
  size = 20
}: {
  agentId: string
  label: string
  size?: number
}): JSX.Element {
  if (agentId === 'codex') return <ProviderIcon company="OpenAI" size={size} />
  if (agentId === 'openrouter') return <ProviderIcon company="OpenRouter" size={size} />
  if (agentId === 'claude') return <ProviderIcon company="Claude" size={size} />
  if (agentId === 'antigravity') return <ProviderIcon company="Antigravity" size={size} />
  const mark = MARKS[agentId]
  const style = { width: size, height: size }
  if (mark) return <img className="flex-none" src={mark} alt="" style={style} />
  return (
    <span
      className="flex-none grid place-items-center text-xs font-semibold text-dim bg-raised border border-line"
      style={style}
      aria-hidden
    >
      {label.charAt(0).toUpperCase()}
    </span>
  )
}

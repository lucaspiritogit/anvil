import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import fuzzysort from 'fuzzysort'
import type { AgentCommand, AgentCommandList } from '@anvil/protocol/agent-commands'

export const SLASH_COMMAND_LIMIT = 50

export interface SlashToken {
  start: number
  end: number
  query: string
}

export interface SlashSetting {
  id: string
  name: string
  description?: string
  keywords?: string
  opensDialog?: boolean
  apply(): void
}

export type SlashEntry =
  | { kind: 'setting'; key: string; name: string; description?: string; badge: string; setting: SlashSetting }
  | { kind: 'command'; key: string; name: string; description?: string; badge: string; command: AgentCommand }

const tokens = /(^|\s)(\/[^\s]*)/g

export function activeSlashToken(text: string, caret: number, end = caret): SlashToken | null {
  if (caret !== end) return null
  for (const match of text.matchAll(tokens)) {
    const start = match.index + match[1].length
    const finish = start + match[2].length
    if (caret <= start || caret > finish) continue
    return { start, end: finish, query: text.slice(start + 1, caret) }
  }
  return null
}

export function removeSlashToken(text: string, token: SlashToken): { text: string; caret: number } {
  const before = text.slice(0, token.start)
  let after = text.slice(token.end)
  if ((before === '' || /\s$/.test(before)) && /^[ \t]/.test(after)) after = after.slice(1)
  return { text: before + after, caret: before.length }
}

function rank<T>(items: readonly T[], query: string, fields: (item: T) => { name: string; description: string }, limit?: number): T[] {
  const mapped = items.map((item) => ({ item, ...fields(item) }))
  if (!query) return mapped.slice(0, limit).map((entry) => entry.item)
  const named = fuzzysort.go(query, mapped, { key: 'name' }).map((result) => result.obj)
  const needle = query.toLowerCase()
  const described = mapped.filter((entry) => !named.includes(entry) && entry.description.toLowerCase().includes(needle))
  return [...named, ...described].slice(0, limit).map((entry) => entry.item)
}

const bare = (value: string): string => value.replace(/^[/$]/, '')

export function rankSlashEntries(settings: readonly SlashSetting[], commands: readonly AgentCommand[], query: string): SlashEntry[] {
  const matchedSettings = rank(settings, query, (setting) => ({ name: bare(setting.name), description: [setting.description, setting.keywords].filter(Boolean).join(' ') }))
  const matchedCommands = rank(commands, query, (command) => ({ name: command.name, description: command.description ?? '' }), SLASH_COMMAND_LIMIT)
  return [
    ...matchedSettings.map((setting): SlashEntry => ({ kind: 'setting', key: `setting:${setting.id}`, name: setting.name, description: setting.description, badge: 'setting', setting })),
    ...matchedCommands.map((command): SlashEntry => ({ kind: 'command', key: `command:${command.source}:${command.insertText}`, name: command.insertText, description: command.description, badge: command.source, command }))
  ]
}

export interface SlashCommandScope {
  agentId: string
  projectId?: string | null
  workspaceId?: string | null
  taskId?: string | null
}

export function useComposerSlashCommands(scope: SlashCommandScope, settings: readonly SlashSetting[], prompt: string, setPrompt: (text: string) => void, textarea: RefObject<HTMLTextAreaElement | null>) {
  const id = useId()
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (pendingCaret.current === null) return
    textarea.current?.focus()
    textarea.current?.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  }, [prompt, textarea])
  const [selection, setSelection] = useState([0, 0])
  const [dismissed, setDismissed] = useState('')
  const [composing, setComposing] = useState(false)
  const [result, setResult] = useState<{ key: string; list: AgentCommandList } | null>(null)
  const [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState(0)
  const token = activeSlashToken(prompt, selection[0], selection[1])
  const signature = JSON.stringify([prompt, ...selection])
  const open = Boolean(token && signature !== dismissed && !composing)
  const { agentId, projectId, workspaceId, taskId } = scope
  const scopeKey = JSON.stringify([agentId, projectId ?? null, workspaceId ?? null, taskId ?? null])
  const current = result?.key === scopeKey ? result.list : null
  const commands = useMemo(() => current?.commands ?? [], [current])
  const entries = useMemo(() => rankSlashEntries(settings, commands, token?.query ?? ''), [settings, commands, token?.query])
  const active = Math.min(selected, Math.max(entries.length - 1, 0))
  useEffect(() => { setSelected(0) }, [token?.query, current])
  useEffect(() => {
    if (!open) return
    if (!agentId) {
      setResult({ key: scopeKey, list: { agentId, commands: [] } })
      return
    }
    let cancelled = false
    setLoading(true)
    window.anvil.agents.commands({
      agentId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(taskId ? { taskId } : {})
    }).then((list) => {
      if (!cancelled) setResult({ key: scopeKey, list })
    }).catch((error: unknown) => {
      if (!cancelled) setResult({ key: scopeKey, list: { agentId, commands: [], error: error instanceof Error ? error.message : String(error) } })
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; setLoading(false) }
  }, [open, agentId, projectId, workspaceId, taskId, scopeKey, revision])

  const syncSelection = (): void => {
    const element = textarea.current
    if (element) setSelection([element.selectionStart, element.selectionEnd])
  }
  const choose = (entry: SlashEntry): void => {
    if (!token || !open) return
    if (entry.kind === 'command') {
      const insert = entry.command.insertText + ' '
      const after = prompt.slice(token.end).replace(/^[ \t]/, '')
      const caret = token.start + insert.length
      pendingCaret.current = caret
      setPrompt(prompt.slice(0, token.start) + insert + after)
      setSelection([caret, caret])
      return
    }
    const next = removeSlashToken(prompt, token)
    if (!entry.setting.opensDialog) pendingCaret.current = next.caret
    setPrompt(next.text)
    setSelection([next.caret, next.caret])
    setDismissed('')
    entry.setting.apply()
  }
  return {
    id, open, entries, query: token?.query ?? '', selected: active, loading: loading && !current, refreshing: loading, result: current, choose, syncSelection, setComposing,
    activeDescendant: open && entries[active] ? `${id}-${active}` : undefined,
    retry: () => { setRevision((value) => value + 1); textarea.current?.focus() },
    dismiss: () => setDismissed(signature),
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (event.nativeEvent.isComposing || composing || event.keyCode === 229) {
        event.stopPropagation()
        return true
      }
      if (!open) return false
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(signature)
        return true
      }
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.key) || !entries.length) return false
      if (event.key === 'Tab' && event.shiftKey) return false
      if (event.key === 'Enter' && (event.shiftKey || event.altKey)) return false
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Enter' || event.key === 'Tab') { if (!event.repeat && entries[active]) choose(entries[active]) }
      else setSelected((value) => (Math.min(value, entries.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length)
      return true
    }
  }
}

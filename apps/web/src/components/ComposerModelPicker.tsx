import type { JSX, RefObject } from 'react'
import { useMemo, useRef, useState } from 'react'
import { Icon } from '../icons'
import { useAgentModels } from '../state/agent-models'
import { cn, field } from '../ui'
import { PickerDialog } from './PickerDialog'
import { useStore } from '../state/store'
import { btn } from '../ui'
import type { AgentDefinition } from '@anvil/protocol/types'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'

import { catalogueModelOptions, describeModel, groupModelsBySubscription, modelMatchesQuery, type ModelOption } from '../model-options'

/** Thinking levels, offered on every model row so a model and its level are picked in one click. */
export interface ModelEffortChoice {
  /** The level in use for the selected model, with that model's levels, for the trigger's label. */
  value?: string
  options: { id: string; level: string }[]
  /** Called after the model is selected, when the user picked one of its levels. */
  onChange: (agentId: string, model: string, effort: string) => void
  /** Shown in place of a level while there is none to pick, such as while levels load. */
  note?: string
}

export function ComposerModelPicker({ agents, agentId, selectedModels, value, onChange, ghost, hint, effort, fallbackLabel }: {
  agents: AgentDefinition[]
  agentId: string
  selectedModels: Record<string, string>
  value: string
  onChange: (agentId: string, model: string) => void
  ghost?: boolean
  fallbackLabel?: string
  hint?: string
  effort?: ModelEffortChoice
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const catalogue = useAgentModels(agentId)
  const selected = describeModel(value.trim(), agentId, catalogue?.displayByModel?.[value.trim()])
  const agent = agents.find((candidate) => candidate.id === agentId)
  const fallback = fallbackLabel ? `${fallbackLabel} · Agent default` : 'Choose a model'
  const effortLabel = effort ? effort.options.find((option) => option.id === effort.value)?.level ?? effort.note : undefined

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={selected.name ? `Model: ${selected.name}` : fallback}
        aria-description={agent && (selected.name || fallbackLabel) ? agent.label : undefined}
        title={`${selected.name ? `${agent?.label} · ${selected.name} · ${selected.providerName} credentials` : 'Choose a model'}${effortLabel ? ` · thinking: ${effortLabel}` : ''}${hint ? ` · ${hint}` : ''}`}
        disabled={!agents.length}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={cn('flex h-[30px] min-w-0 max-w-full items-center gap-2 overflow-hidden border border-line-strong px-2 font-mono text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint', !ghost && 'bg-overlay')}
      >
        {agent && selected.name ? <AgentIcon agentId={agentId} label={agent.label} size={16} />
          : <Icon icon="brain-circuit" size={16} className="shrink-0 text-dim" aria-hidden="true" />}
        <span className="truncate">{selected.name || fallback}</span>
        {selected.name && effortLabel && <span data-effort className="shrink-0 text-dim">· {effortLabel}</span>}
        <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" aria-hidden="true" />
      </button>
      {open && (
        <ModelPickerDialog
          anchorRef={triggerRef}
          agentId={agentId}
          agents={agents}
          selectedModels={selectedModels}
          effort={effort}
          onClose={() => setOpen(false)}
          onSelect={(providerId, model) => {
            onChange(providerId, model)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

export interface ModelPickerDialogProps {
  anchorRef: RefObject<HTMLButtonElement | null>
  agentId: string
  agents: AgentDefinition[]
  selectedModels: Record<string, string>
  onClose: () => void
  onSelect: (agentId: string, model: string) => void
  effort?: ModelEffortChoice
}

export function ModelPickerDialog({ anchorRef, agentId, agents, selectedModels, onClose, onSelect, effort }: ModelPickerDialogProps): JSX.Element {
  const [providerId, setProviderId] = useState(agentId || agents.find((agent) => agent.id === 'codex')?.id || agents[0]?.id || '')
  const providerListRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const customModelRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [customModel, setCustomModel] = useState(selectedModels[providerId] ?? '')
  const catalogue = useAgentModels(providerId)
  const loading = Boolean(providerId) && !catalogue
  const error = catalogue?.error
  const value = selectedModels[providerId]?.trim() ?? ''
  const models = catalogue?.models
  const signInRequired = !loading && !models?.length && /not signed in/i.test(error ?? '')
  const providerLabel = agents.find((agent) => agent.id === providerId)?.label ?? 'this provider'
  const allowCustom = !models?.length && !loading && !signInRequired
  const options = useMemo(() => catalogueModelOptions(catalogue, providerId, value), [providerId, catalogue, value])
  const selectModel = (model: string): void => onSelect(providerId, model)
  const levelsOf = (model: string): { id: string; level: string }[] => effort && !catalogue?.error ? catalogue?.reasoningByModel?.[model]?.options ?? [] : []
  const selectLevel = (model: string, level: string): void => {
    onSelect(providerId, model)
    effort?.onChange(providerId, model, level)
  }
  const rowProps = (option: ModelOption) => ({
    option,
    selected: option.id === value,
    onSelect: selectModel,
    levels: levelsOf(option.id),
    level: providerId === agentId && option.id === value ? effort?.value : undefined,
    onLevel: selectLevel
  })

  const browseProvider = (id: string): void => {
    setProviderId(id)
    setQuery('')
    setCustomModel(selectedModels[id] ?? '')
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const search = query.trim()
  const filtered = options.filter((option) => modelMatchesQuery(option, search))
  const subscriptionGroups = groupModelsBySubscription(filtered)
  const focusProvider = (): void => {
    const providers = providerListRef.current
    const selectedProvider = providers?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const provider = selectedProvider ?? providers?.querySelector<HTMLButtonElement>('button')
    provider?.focus()
  }
  const focusFirstModel = (): void => {
    const firstModel = listRef.current?.querySelector<HTMLButtonElement>('button')
    const modelControl = firstModel ?? customModelRef.current
    modelControl?.focus()
  }

  return (
    <PickerDialog anchorRef={anchorRef} label="Choose model" onClose={onClose} wide>
      <div className="flex h-full">
        {agents.length > 1 && <nav ref={providerListRef} aria-label="Providers" className="w-36 shrink-0 overflow-y-auto border-r border-line bg-canvas p-2 max-[480px]:w-24"
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') { event.preventDefault(); searchRef.current?.focus(); return }
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
            const buttons = [...event.currentTarget.querySelectorAll('button')]
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (index < 0) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            buttons[next]?.focus()
          }}>
          <p className="px-2 pb-3 pt-2 text-[11px] font-medium text-dim">Providers</p>
          {agents.map((agent) => (
            <button key={agent.id} type="button" aria-pressed={providerId === agent.id}
              onClick={() => browseProvider(agent.id)}
              className={cn('mb-1 flex w-full items-center gap-2 px-2 py-3 text-left text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent', providerId === agent.id && 'bg-hover text-fg')}>
              <AgentIcon agentId={agent.id} label={agent.label} size={16} />
              <span className="truncate">{agent.label}</span>
            </button>
          ))}
        </nav>}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="mx-3 flex items-center gap-2 border-b border-line focus-within:border-accent">
            <Icon icon="search" size={16} className="shrink-0 text-dim" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              aria-label="Search models"
              placeholder="Search models…"
              className="min-w-0 flex-1 bg-transparent py-3.5 text-xs outline-none placeholder:text-dim"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  focusFirstModel()
                } else if (event.key === 'ArrowUp' || (event.key === 'ArrowLeft' && event.currentTarget.selectionStart === 0)) {
                  event.preventDefault()
                  focusProvider()
                }
              }}
            />
            <button type="button" aria-label="Close model picker" className="p-1 text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent" onClick={onClose}>
              <Icon icon="x" size={14} aria-hidden="true" />
            </button>
          </div>
          <div
            ref={listRef}
            role="group"
            aria-label="Models"
            aria-busy={loading}
            className="min-h-0 flex-1 overflow-y-auto p-2"
            onKeyDown={(event) => {
              const active = document.activeElement as HTMLElement | null
              const row = active?.closest('[data-model-row]')
              if (!row) return
              const inLevels = active?.getAttribute('role') === 'radio'
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                const stops = [...row.querySelectorAll<HTMLButtonElement>('button')]
                const next = stops[stops.indexOf(active as HTMLButtonElement) + (event.key === 'ArrowRight' ? 1 : -1)]
                if (!next && event.key === 'ArrowRight') return
                event.preventDefault()
                if (next) next.focus()
                else focusProvider()
                return
              }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
              const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-model]')]
              const index = buttons.indexOf(inLevels ? row.querySelector<HTMLButtonElement>('button[data-model]')! : active as HTMLButtonElement)
              if (index < 0) return
              event.preventDefault()
              if (event.key === 'ArrowUp' && index === 0) {
                searchRef.current?.focus()
                return
              }
              if (event.key === 'ArrowDown' && index === buttons.length - 1 && customModelRef.current) {
                customModelRef.current.focus()
                return
              }
              const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
              buttons[nextIndex]?.focus()
            }}
          >
            {providerId === 'opencode' ? subscriptionGroups.map((group) => (
              <div key={group.id} role="group" aria-label={group.id === 'other' ? group.title : `${group.title} models`} className="border-t border-line pb-2 first:border-t-0 last:pb-0">
                <h3 className="px-3 pb-2 pt-3 text-[11px] font-medium text-dim">{group.title}</h3>
                {group.models.map((option) => <ModelRow key={option.id} {...rowProps(option)} />)}
              </div>
            )) : filtered.map((option) => <ModelRow key={option.id} {...rowProps(option)} />)}
            {loading && <p role="status" className="px-3 py-4 text-xs text-dim">Loading models…</p>}
            {signInRequired && (
              <div role="status" className="flex flex-col items-center gap-3 px-3 py-6 text-center text-xs text-dim">
                <p>{providerLabel} is signed out in this workspace. Connect your account to list its models.</p>
                <button type="button" className={cn(btn.primary, 'h-8 text-xs')}
                  onClick={() => { onClose(); useStore.setState({ settingsOpen: true, settingsSection: 'providers' }) }}>Connect {providerLabel}</button>
              </div>
            )}
            {!loading && !filtered.length && !signInRequired && (
              <p role="status" className="px-3 py-6 text-center text-xs text-dim">{search ? 'No models match your search.' : 'No models listed by this agent.'}</p>
            )}
          </div>
          {allowCustom && (
            <div className="border-t border-line px-3 py-2">
              <label className="block text-[11px] text-dim">
                Custom model
                <input
                  ref={customModelRef}
                  className={cn(field.sized, 'mt-1 text-xs')}
                  placeholder="provider/model"
                  value={customModel}
                  onChange={(event) => setCustomModel(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && customModel.trim()) {
                      event.preventDefault()
                      selectModel(customModel.trim())
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-model]')
                      const lastModel = buttons?.item((buttons?.length ?? 0) - 1)
                      const previousControl = lastModel || searchRef.current
                      previousControl?.focus()
                    } else if (event.key === 'ArrowLeft' && event.currentTarget.selectionStart === 0) {
                      event.preventDefault()
                      focusProvider()
                    }
                  }}
                />
              </label>
              <button type="button" disabled={!customModel.trim()} className="mt-2 text-xs text-accent disabled:opacity-45" onClick={() => selectModel(customModel.trim())}>Use custom model</button>
            </div>
          )}
          <div className="border-t border-line px-4 py-2 text-[11px] text-dim">
            {signInRequired ? 'Sign-in required' : error ? <p role="status">Could not list models: {error}</p>
              : `${filtered.length} ${filtered.length === 1 ? 'model' : 'models'}${effort && filtered.some((option) => levelsOf(option.id).length) ? ' · pick a thinking level on a row to choose both at once' : ''}`}
          </div>
        </div>
      </div>
    </PickerDialog>
  )
}

function ModelRow({ option, selected, onSelect, levels, level, onLevel }: {
  option: ModelOption
  selected: boolean
  onSelect: (model: string) => void
  levels: { id: string; level: string }[]
  level?: string
  onLevel: (model: string, level: string) => void
}): JSX.Element {
  return (
    <div data-model-row className={cn('mb-1 flex items-center gap-2 pr-3 hover:bg-hover focus-within:bg-hover', selected && 'bg-hover')}>
      <button
        type="button"
        data-model
        aria-label={option.name}
        aria-description={`Uses ${option.providerName} credentials`}
        aria-pressed={selected}
        title={option.id}
        onClick={() => onSelect(option.id)}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-3 text-left focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ProviderIcon company={option.company} size={16} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{option.name}</span>
      </button>
      {levels.length > 0 && <div role="radiogroup" aria-label={`Thinking for ${option.name}`} className="flex shrink-0 gap-1">
        {levels.map((entry) => (
          <button key={entry.id} type="button" role="radio" aria-checked={entry.id === level} tabIndex={-1}
            title={`${option.name} · thinking: ${entry.level}`}
            onClick={() => onLevel(option.id, entry.id)}
            className={cn('border px-2 py-0.5 font-mono text-[11px] focus-visible:outline-2 focus-visible:outline-accent',
              entry.id === level ? 'border-accent bg-ember-950 text-ember-300' : 'border-line text-dim hover:border-line-strong hover:bg-overlay hover:text-fg')}>
            {entry.level}
          </button>
        ))}
      </div>}
      <Icon icon="check" size={16} className={cn('shrink-0 text-accent', !selected && 'invisible')} aria-hidden="true" />
    </div>
  )
}

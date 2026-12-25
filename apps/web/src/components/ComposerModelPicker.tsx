import type { JSX, RefObject } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { useAgentModels } from '../state/agent-models'
import { cn, field } from '../ui'
import { PickerDialog } from './PickerDialog'
import { useStore } from '../state/store'
import { btn } from '../ui'
import type { AgentDefinition, ModelReasoningCapabilities } from '@anvil/protocol/types'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'

import { catalogueModelOptions, describeModel, modelMatchesQuery, type ModelOption } from '../model-options'

/** Thinking levels, picked on the reasoning slider of the model in the details panel. */
export interface ModelEffortChoice {
  /** The level in use for the selected model, with that model's levels, for the trigger's label. */
  value?: string
  options: ModelReasoningCapabilities['options']
  /** Called after the model is selected, when the user picked one of its levels. */
  onChange: (agentId: string, model: string, effort: string) => void
  /** Shown in place of a level while there is none to pick, such as while levels load. */
  note?: string
}

export function ComposerModelPicker({ agents, agentId, selectedModels, value, onChange, ghost, hint, effort, fallbackLabel, openRequest }: {
  agents: AgentDefinition[]
  agentId: string
  selectedModels: Record<string, string>
  value: string
  onChange: (agentId: string, model: string) => void
  ghost?: boolean
  fallbackLabel?: string
  hint?: string
  effort?: ModelEffortChoice
  openRequest?: number
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const handledRequest = useRef(openRequest)
  useEffect(() => {
    if (openRequest === handledRequest.current) return
    handledRequest.current = openRequest
    if (agents.length) setOpen(true)
  }, [openRequest, agents.length])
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
        className={cn('flex h-[30px] min-w-0 max-w-full items-center gap-2 overflow-hidden rounded-ui-md px-2 focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint',
          ghost ? 'font-sans text-[13px] text-soft hover:bg-hover hover:text-fg' : 'border border-line-strong bg-overlay font-mono text-xs text-fg hover:bg-hover')}
      >
        {agent && selected.name ? <AgentIcon agentId={agentId} label={agent.label} size={16} />
          : <Icon icon={FEATURE_ICON.model} size={16} className="shrink-0 text-dim" aria-hidden="true" />}
        <span className="truncate">{selected.name || fallback}</span>
        {selected.name && effortLabel && <span data-effort className="shrink-0 text-dim">· {effortLabel}</span>}
        {!ghost && <Icon icon="chevron-down" size={12} className="shrink-0 text-dim" aria-hidden="true" />}
      </button>
      {open && (
        <ModelPickerDialog
          anchorRef={triggerRef}
          agentId={agentId}
          agents={agents}
          selectedModels={selectedModels}
          effort={effort}
          onClose={() => setOpen(false)}
          onSelect={onChange}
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
  const sliderRef = useRef<HTMLInputElement>(null)
  const customModelRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [previewId, setPreviewId] = useState<string | null>(null)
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
  const selectModel = (model: string): void => {
    setPreviewId(model)
    onSelect(providerId, model)
  }
  const selectLevel = (model: string, level: string): void => {
    selectModel(model)
    effort?.onChange(providerId, model, level)
  }

  const browseProvider = (id: string): void => {
    setProviderId(id)
    setQuery('')
    setPreviewId(null)
    setCustomModel(selectedModels[id] ?? '')
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const search = query.trim()
  const filtered = options.filter((option) => modelMatchesQuery(option, search))
  const preview = options.find((option) => option.id === previewId) ?? options.find((option) => option.id === value) ?? filtered[0]
  const reasoning = preview && effort && !catalogue?.error ? catalogue?.reasoningByModel?.[preview.id] : undefined
  const previewSelected = Boolean(preview) && providerId === agentId && preview?.id === value
  const previewLevel = previewSelected && effort?.value ? effort.value : reasoning?.default
  const tabStopId = filtered.some((option) => option.id === preview?.id) ? preview?.id : filtered[0]?.id
  useEffect(() => {
    listRef.current?.querySelector('button[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [providerId, loading])
  const focusCurrentModel = (): void => {
    listRef.current?.querySelector<HTMLButtonElement>('button[data-model][tabindex="0"]')?.focus()
  }
  const focusProvider = (): void => {
    const providers = providerListRef.current
    const selectedProvider = providers?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const provider = selectedProvider ?? providers?.querySelector<HTMLButtonElement>('button')
    provider?.focus()
  }
  const focusModelList = (): void => {
    const model = listRef.current?.querySelector<HTMLButtonElement>(search ? 'button' : 'button[data-model][tabindex="0"]')
      ?? listRef.current?.querySelector<HTMLButtonElement>('button')
    const modelControl = model ?? customModelRef.current
    modelControl?.focus()
  }
  return (
    <PickerDialog anchorRef={anchorRef} label="Choose model" onClose={onClose} wide>
      <div className="flex h-full max-[560px]:flex-col">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-line px-3 focus-within:border-accent">
            <Icon icon="search" size={14} className="shrink-0 text-faint" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              aria-label="Search models"
              placeholder="Search models"
              className="min-w-0 flex-1 bg-transparent py-3 text-xs outline-none placeholder:text-faint"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  focusModelList()
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  focusProvider()
                }
              }}
            />
            <button type="button" aria-label="Close model picker" className="p-1 text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent" onClick={onClose}>
              <Icon icon="x" size={14} aria-hidden="true" />
            </button>
          </div>
          {agents.length > 1 && <nav ref={providerListRef} aria-label="Providers" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-2 py-1.5"
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); searchRef.current?.focus(); return }
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              const buttons = [...event.currentTarget.querySelectorAll('button')]
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
              if (index < 0) return
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
              buttons[next]?.focus()
            }}>
            {agents.map((agent) => (
              <button key={agent.id} type="button" aria-pressed={providerId === agent.id} title={agent.label}
                onClick={() => browseProvider(agent.id)}
                className={cn('flex shrink-0 items-center gap-1.5 px-2 py-1 text-[11px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent', providerId === agent.id && 'bg-hover text-fg')}>
                <AgentIcon agentId={agent.id} label={agent.label} size={14} />
                <span className="truncate">{agent.label}</span>
              </button>
            ))}
          </nav>}
          <div
            ref={listRef}
            role="group"
            aria-label="Models"
            aria-busy={loading}
            className="min-h-0 flex-1 overflow-y-auto p-1.5"
            onKeyDown={(event) => {
              const active = document.activeElement as HTMLElement | null
              if (!active?.matches('button[data-model]')) return
              if (event.key === 'ArrowRight' && sliderRef.current) { event.preventDefault(); sliderRef.current.focus(); return }
              if (event.key === 'ArrowLeft' && agents.length > 1) { event.preventDefault(); focusProvider(); return }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
              const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-model]')]
              const index = buttons.indexOf(active as HTMLButtonElement)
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
            {filtered.map((option) => <ModelRow key={option.id} option={option} selected={option.id === value} previewed={option.id === preview?.id} tabStop={option.id === tabStopId} onSelect={selectModel} onPreview={setPreviewId} />)}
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
                    }
                  }}
                />
              </label>
              <button type="button" disabled={!customModel.trim()} className="mt-2 text-xs text-accent disabled:opacity-45" onClick={() => selectModel(customModel.trim())}>Use custom model</button>
            </div>
          )}
          <div className="border-t border-line px-3 py-2 text-[11px] text-faint">
            {signInRequired ? 'Sign-in required' : error ? <p role="status">Could not list models: {error}</p>
              : `${filtered.length} ${filtered.length === 1 ? 'model' : 'models'}`}
          </div>
        </div>
        <aside aria-label="Model details" className={cn('relative flex w-[296px] shrink-0 flex-col border-l border-line bg-raised',
          reasoning?.options.length ? 'max-[560px]:h-46 max-[560px]:w-full max-[560px]:border-t max-[560px]:border-l-0' : 'max-[560px]:hidden')}>
          {preview ? <>
            <div className="relative overflow-hidden border-b border-line px-3.5 py-3 max-[560px]:pr-24">
              <span aria-hidden="true" className="model-detail-dither pointer-events-none absolute inset-y-0 right-0 w-28 text-accent max-[560px]:hidden" />
              <p className="relative flex items-center gap-2 text-xs font-semibold text-fg">
                <ProviderIcon company={preview.company} size={14} />
                <span className="truncate" title={preview.id}>{preview.name}</span>
              </p>
              <dl className="relative mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11px] max-[560px]:hidden">
                <dt className="text-dim">Agent</dt>
                <dd className="truncate text-right text-fg">{providerLabel}</dd>
                <dt className="text-dim">Credentials</dt>
                <dd className="truncate text-right text-fg">{preview.providerName}</dd>
                <dt className="text-dim">Model</dt>
                <dd className="truncate text-right font-mono text-fg" title={preview.resolvedModel ?? preview.id}>{preview.resolvedModel ?? preview.id}</dd>
              </dl>
            </div>
            {effort && <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-3 max-[560px]:py-1.5">
              {reasoning?.options.length ? (
                <ReasoningSlider sliderRef={sliderRef} label={`Thinking for ${preview.name}`} levels={reasoning.options} value={previewLevel}
                  selected={previewSelected} onChange={(level) => selectLevel(preview.id, level)}
                  onExit={focusCurrentModel} />
              ) : (
                <p className="flex justify-between text-[11px] text-dim">
                  <span>Reasoning</span>
                  <span data-effort-label>{effort.note ?? 'Not available'}</span>
                </p>
              )}
            </div>}
            <div className="mt-auto border-t border-line p-1.5 max-[560px]:absolute max-[560px]:top-0 max-[560px]:right-0 max-[560px]:border-t-0 max-[560px]:p-1">
              <button type="button" className="flex w-full items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => previewSelected ? onClose() : selectModel(preview.id)}>
                {previewSelected ? <><Icon icon="check" size={13} className="text-accent" aria-hidden="true" />Done</> : <>Use<span className="max-[560px]:hidden">{preview.name}</span></>}
              </button>
            </div>
          </> : <p className="p-4 text-xs text-faint">{loading ? 'Loading…' : 'Pick a model to see its details.'}</p>}
        </aside>
      </div>
    </PickerDialog>
  )
}

function ModelRow({ option, selected, previewed, tabStop, onSelect, onPreview }: {
  option: ModelOption
  selected: boolean
  previewed: boolean
  tabStop: boolean
  onSelect: (model: string) => void
  onPreview: (model: string) => void
}): JSX.Element {
  return (
    <div data-model-row className={cn('flex items-center gap-2 pr-2.5 hover:bg-hover focus-within:bg-hover', previewed && 'bg-hover', selected && 'row-selected')}>
      <button
        type="button"
        data-model
        tabIndex={tabStop ? 0 : -1}
        aria-label={option.name}
        aria-description={`Uses ${option.providerName} credentials`}
        aria-pressed={selected}
        title={option.id}
        onFocus={() => onPreview(option.id)}
        onClick={() => onSelect(option.id)}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-2.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
      >
        <ProviderIcon company={option.company} size={14} />
        <span className={cn('min-w-0 flex-1 truncate text-xs', selected ? 'font-medium text-fg' : 'text-soft')}>{option.name}</span>
      </button>
      <Icon icon="check" size={14} className={cn('shrink-0 text-accent', !selected && 'invisible')} aria-hidden="true" />
    </div>
  )
}

function ReasoningSlider({ sliderRef, label, levels, value, selected, onChange, onExit }: {
  sliderRef: RefObject<HTMLInputElement | null>
  label: string
  levels: ModelReasoningCapabilities['options']
  value?: string
  selected: boolean
  onChange: (level: string) => void
  onExit: () => void
}): JSX.Element {
  const descriptionId = useId()
  const index = Math.max(0, levels.findIndex((entry) => entry.id === value))
  const active = levels[index]
  const last = levels.length - 1
  const position = (step: number): string => last ? `${step / last * 100}%` : '50%'
  return (
    <div className={cn('my-auto', active.id === 'persistent' && '[--color-accent:var(--color-violet)]')}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-fg">Reasoning</span>
        <span data-effort-label className="truncate font-mono font-medium text-accent">{active.level}</span>
      </div>
      <div className="relative mt-3 flex h-9 items-center">
        <input ref={sliderRef} type="range" min={0} max={last} step={1} value={index}
          aria-label={label} aria-valuetext={active.level} aria-describedby={active.description ? descriptionId : undefined}
          className="peer absolute inset-0 z-10 h-full w-full cursor-ew-resize opacity-0 [&::-webkit-slider-thumb]:w-4"
          onChange={(event) => onChange(levels[event.currentTarget.valueAsNumber].id)}
          onClick={() => { if (!selected) onChange(active.id) }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' && index === 0) { event.preventDefault(); onExit() }
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onChange(active.id) }
          }}
        />
        <div aria-hidden="true" className="relative h-2 w-full bg-line-strong peer-focus-visible:outline-2 peer-focus-visible:outline-offset-8 peer-focus-visible:outline-accent">
          <div className="absolute inset-x-2 inset-y-0">
            <div className="absolute inset-y-0 -left-2 bg-accent" style={{ width: `calc(${position(index)} + 8px)` }} />
            {levels.map((entry, i) => (
              <span key={entry.id} className={cn('absolute top-1/2 size-0.5 -translate-x-1/2 -translate-y-1/2', i < index ? 'bg-void/60' : 'bg-dim')}
                style={{ left: position(i) }} />
            ))}
            <span className="absolute top-1/2 flex h-6 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center border-2 border-raised bg-accent"
              style={{ left: position(index) }}>
              <span className="h-2.5 w-1 border-x border-void/60" />
            </span>
          </div>
        </div>
      </div>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap justify-between gap-x-1 font-mono text-[10px]">
        {levels.map((entry, i) => (
          <button key={entry.id} type="button" role="radio" aria-checked={i === index} tabIndex={-1}
            onClick={() => { onChange(entry.id); sliderRef.current?.focus() }}
            className={cn('min-h-6 break-all py-1 hover:text-fg', i === index ? 'text-accent' : 'text-dim')}>
            {entry.level}
          </button>
        ))}
      </div>
      {active.description && <p id={descriptionId} className="mt-3 min-h-9 text-xs leading-4.5 text-dim">{active.description}</p>}
    </div>
  )
}

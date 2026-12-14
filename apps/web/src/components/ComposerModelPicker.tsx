import type { JSX, RefObject } from 'react'
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../icons'
import { useAgentModels } from '../state/agent-models'
import { cn, field } from '../ui'
import { PickerDialog } from './PickerDialog'
import { useStore } from '../state/store'
import { btn } from '../ui'
import type { AgentDefinition } from '@anvil/protocol/types'
import { AgentIcon } from './AgentIcon'
import { ProviderIcon } from './ProviderIcon'
import { BAYER, CELL } from './dither-kit/dither-paint'

import { catalogueModelOptions, describeModel, groupModelsBySubscription, modelMatchesQuery, type ModelOption } from '../model-options'

/** Thinking levels, picked on the reasoning slider of the model in the details panel. */
export interface ModelEffortChoice {
  /** The level in use for the selected model, with that model's levels, for the trigger's label. */
  value?: string
  options: { id: string; level: string }[]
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
        className={cn('flex h-[30px] min-w-0 max-w-full items-center gap-2 overflow-hidden px-2 font-mono text-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint', ghost ? 'text-fg' : 'border border-line-strong bg-overlay')}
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
          onPick={onChange}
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
  onPick?: (agentId: string, model: string) => void
  effort?: ModelEffortChoice
}

export function ModelPickerDialog({ anchorRef, agentId, agents, selectedModels, onClose, onSelect, onPick, effort }: ModelPickerDialogProps): JSX.Element {
  const [providerId, setProviderId] = useState(agentId || agents.find((agent) => agent.id === 'codex')?.id || agents[0]?.id || '')
  const providerListRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const sliderRef = useRef<HTMLDivElement>(null)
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
  const selectModel = (model: string): void => onSelect(providerId, model)
  const levelsOf = (model: string): { id: string; level: string }[] => effort && !catalogue?.error ? catalogue?.reasoningByModel?.[model]?.options ?? [] : []
  const selectLevel = (model: string, level: string): void => {
    (onPick ?? onSelect)(providerId, model)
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
  const subscriptionGroups = groupModelsBySubscription(filtered)
  const preview = options.find((option) => option.id === previewId) ?? options.find((option) => option.id === value) ?? filtered[0]
  const previewLevels = preview ? levelsOf(preview.id) : []
  const previewSelected = Boolean(preview) && providerId === agentId && preview?.id === value
  const previewLevel = preview ? previewSelected && effort?.value ? effort.value : catalogue?.reasoningByModel?.[preview.id]?.default ?? undefined : undefined
  const previewLevelLabel = previewLevels.find((entry) => entry.id === previewLevel)?.level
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
  const focusSlider = (): boolean => {
    const slider = sliderRef.current
    const target = slider?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? slider?.querySelector<HTMLButtonElement>('button')
    target?.focus()
    return Boolean(target)
  }

  return (
    <PickerDialog anchorRef={anchorRef} label="Choose model" onClose={onClose} wide>
      <div className="flex h-full">
        <div className="flex min-w-0 flex-1 flex-col">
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
                  focusFirstModel()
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
              if (event.key === 'ArrowRight' && focusSlider()) { event.preventDefault(); return }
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
            {providerId === 'opencode' ? subscriptionGroups.map((group) => (
              <div key={group.id} role="group" aria-label={group.id === 'other' ? group.title : `${group.title} models`} className="border-t border-line pb-1 first:border-t-0 last:pb-0">
                <h3 className="px-2.5 pb-1 pt-2.5 text-[11px] font-medium text-faint">{group.title}</h3>
                {group.models.map((option) => <ModelRow key={option.id} option={option} selected={option.id === value} onSelect={selectModel} onPreview={setPreviewId} />)}
              </div>
            )) : filtered.map((option) => <ModelRow key={option.id} option={option} selected={option.id === value} onSelect={selectModel} onPreview={setPreviewId} />)}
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
        <aside aria-label="Model details" className="flex w-[232px] shrink-0 flex-col border-l border-line bg-raised max-[560px]:hidden">
          {preview ? <>
            <div className="relative overflow-hidden border-b border-line px-3.5 py-3">
              <span aria-hidden="true" className="model-detail-dither pointer-events-none absolute inset-y-0 right-0 w-28 text-accent" />
              <p className="relative flex items-center gap-2 text-xs font-semibold text-fg">
                <ProviderIcon company={preview.company} size={14} />
                <span className="truncate" title={preview.id}>{preview.name}</span>
              </p>
              <dl className="relative mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11px]">
                <dt className="text-dim">Agent</dt>
                <dd className="truncate text-right text-fg">{providerLabel}</dd>
                <dt className="text-dim">Credentials</dt>
                <dd className="truncate text-right text-fg">{preview.providerName}</dd>
                <dt className="text-dim">Model</dt>
                <dd className="truncate text-right font-mono text-fg" title={preview.resolvedModel ?? preview.id}>{preview.resolvedModel ?? preview.id}</dd>
              </dl>
            </div>
            {effort && <div className="px-3.5 py-3">
              <p className="mb-2 flex items-center justify-between text-[11px]">
                <span className="text-dim">Reasoning</span>
                <span data-effort-label className="font-medium text-fg">{previewLevels.length ? previewLevelLabel ?? '—' : effort.note ?? 'Not available'}</span>
              </p>
              {previewLevels.length > 0 && <ReasoningSlider ref={sliderRef} label={`Thinking for ${preview.name}`} levels={previewLevels} value={previewLevel}
                onChange={(level) => selectLevel(preview.id, level)} onExit={() => listRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()} />}
            </div>}
            <div className="mt-auto border-t border-line p-1.5">
              <button type="button" className="flex w-full items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent disabled:text-faint"
                disabled={previewSelected && !previewId} onClick={() => selectModel(preview.id)}>
                {previewSelected ? <><Icon icon="check" size={13} className="text-accent" aria-hidden="true" />Done</> : `Use ${preview.name}`}
              </button>
            </div>
          </> : <p className="p-4 text-xs text-faint">{loading ? 'Loading…' : 'Pick a model to see its details.'}</p>}
        </aside>
      </div>
    </PickerDialog>
  )
}

function ModelRow({ option, selected, onSelect, onPreview }: {
  option: ModelOption
  selected: boolean
  onSelect: (model: string) => void
  onPreview: (model: string) => void
}): JSX.Element {
  return (
    <div data-model-row className={cn('flex items-center gap-2 pr-2.5 hover:bg-hover focus-within:bg-hover', selected && 'row-selected')}
      onMouseEnter={() => onPreview(option.id)}>
      <button
        type="button"
        data-model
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

const ReasoningSlider = forwardRef<HTMLDivElement, {
  label: string
  levels: { id: string; level: string }[]
  value?: string
  onChange: (level: string) => void
  onExit: () => void
}>(function ReasoningSlider({ label, levels, value, onChange, onExit }, ref) {
  const index = levels.findIndex((entry) => entry.id === value)
  const dragging = useRef(false)
  const pick = (clientX: number, target: HTMLElement): void => {
    const bounds = target.getBoundingClientRect()
    const ratio = Math.min(0.999, Math.max(0, (clientX - bounds.left) / Math.max(1, bounds.width)))
    const next = levels[Math.floor(ratio * levels.length)]
    if (next && next.id !== value) onChange(next.id)
  }
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className="flex touch-none select-none gap-1"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        dragging.current = true
        pick(event.clientX, event.currentTarget)
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => { if (dragging.current) pick(event.clientX, event.currentTarget) }}
      onPointerUp={(event) => {
        dragging.current = false
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onKeyDown={(event) => {
        const current = Math.max(0, index)
        if (event.key === 'ArrowLeft' && current === 0) { event.preventDefault(); onExit(); return }
        const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? levels.length - 1 : step ? Math.min(levels.length - 1, Math.max(0, current + step)) : -1
        if (target < 0) return
        event.preventDefault()
        const next = levels[target]
        if (next.id !== value) onChange(next.id)
        event.currentTarget.querySelectorAll<HTMLButtonElement>('button')[target]?.focus()
      }}
    >
      {levels.map((entry, i) => {
        const heat = levels.length > 1 ? i / (levels.length - 1) : 1
        const lit = i <= index
        const checked = i === index
        return (
          <button key={entry.id} type="button" role="radio" aria-checked={checked} tabIndex={checked || (index < 0 && i === 0) ? 0 : -1}
            title={entry.level}
            onClick={(event) => { if (event.detail === 0 && !checked) onChange(entry.id) }}
            className="group flex min-w-0 flex-1 flex-col items-stretch gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <span className="flex h-9 items-end">
              <span className={cn('relative w-full border', lit ? 'border-accent/70' : 'border-line-strong group-hover:border-dim', checked && 'border-accent')}
                style={{ height: `${35 + heat * 65}%` }}>
                {lit && <DitherBlock density={0.3 + heat * 0.7} />}
                {checked && <span aria-hidden="true" className="absolute -top-[5px] left-1/2 size-[5px] -translate-x-1/2 bg-fg" />}
              </span>
            </span>
            <span className={cn('truncate text-center font-mono text-[10px] leading-none', checked ? 'text-fg' : 'text-faint group-hover:text-dim')}>{entry.level}</span>
          </button>
        )
      })}
    </div>
  )
})

function DitherBlock({ density }: { density: number }): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const paint = (): void => {
      const cols = Math.max(1, Math.floor(canvas.clientWidth / CELL))
      const rows = Math.max(1, Math.floor(canvas.clientHeight / CELL))
      canvas.width = cols
      canvas.height = rows
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, cols, rows)
      ctx.fillStyle = getComputedStyle(canvas).color
      for (let y = 0; y < rows; y++) {
        const rise = rows > 1 ? y / (rows - 1) : 1
        const local = Math.min(1, density * (0.55 + rise * 0.6))
        for (let x = 0; x < cols; x++) {
          if (local > BAYER[y % 4][x % 4]) ctx.fillRect(x, y, 1, 1)
        }
      }
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [density])
  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-px size-[calc(100%-2px)] text-accent [image-rendering:pixelated]" />
}

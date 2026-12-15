import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../icons'
import { hasTaskContent } from '@anvil/protocol/task-images'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { useAgentModels } from '../state/agent-models'
import { useComposerPreferences } from '../state/composer-preferences'
import { ComposerFilePicker } from './ComposerFilePicker'
import { ComposerSlashPicker } from './ComposerSlashPicker'
import { useComposerSlashCommands, type SlashSetting } from '../state/composer-slash-commands'
import { useComposerFileMentions } from '../state/composer-file-mentions'
import { useTaskComposerDraft } from '../state/task-composer-drafts'
import { useComposerAttachments } from '../state/composer-attachments'
import { cn } from '../ui'
import { ComposerModelPicker } from './ComposerModelPicker'
import { ProjectBranchSelector } from './ProjectBranchSelector'
import { ComposerMachinePicker, useComposerMachine } from './ComposerMachinePicker'
import type { TaskCheckoutMode } from '@anvil/protocol/types'
import { CREW_PATTERN_LABEL, CREW_PROMPT_PREFIXES, DEFAULT_CREW_DEFAULTS, crewPresetKey, crewWorkflowFor, isCrewPatternChoice, normalizeCrewWorkflow, parseCrewPrefix, type CrewSeat, type CrewWorkflow } from '@anvil/protocol/crews'
import { ComposerCrewPicker } from './ComposerCrewPicker'

const successDuration = 1800
const stampDuration = 6000
const maxStamps = 2

interface CreatedStamp { id: string; title: string; project: string }
const CHECKOUT_MODE_KEY = 'anvil.composerCheckoutMode'

export function readCheckoutMode(): TaskCheckoutMode {
  try { return window.localStorage.getItem(CHECKOUT_MODE_KEY) === 'local' ? 'local' : 'worktree' } catch { return 'worktree' }
}

const CREW_CHOICE_KEY = 'anvil.composerCrewChoice'

interface CrewChoice { key: string; workflow?: CrewWorkflow }

function readCrewChoice(): CrewChoice | null {
  try {
    const raw = window.localStorage.getItem(CREW_CHOICE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as { key?: unknown; workflow?: unknown }
    if (typeof value.key !== 'string') return null
    return { key: value.key, ...(value.workflow ? { workflow: normalizeCrewWorkflow(value.workflow) } : {}) }
  } catch { return null }
}

function writeCrewChoice(choice: CrewChoice): void {
  try { window.localStorage.setItem(CREW_CHOICE_KEY, JSON.stringify(choice)) } catch {}
}

const CODE_FILE_EXTENSION = /\.(ts|tsx|js|jsx|mjs|cjs|json|html|css|scss|xml|yml|yaml|toml|sh|py|rs|go|sql|rb|java|c|cpp|h|hpp)$/i
const TEXT_FILE_EXTENSION = /\.(txt|md|markdown|csv|log|pdf|rtf)$/i

function attachmentIcon(filename: string): 'file-code' | 'file-text' | 'file' {
  if (CODE_FILE_EXTENSION.test(filename)) return 'file-code'
  if (TEXT_FILE_EXTENSION.test(filename)) return 'file-text'
  return 'file'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function TaskComposer(): JSX.Element {
  const projectId = useStore((state) => state.activeProjectId)
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const draftKey = JSON.stringify([workspaceId, projectId])
  return <TaskComposerDraft key={draftKey} projectId={projectId} workspaceId={workspaceId} draftKey={draftKey} />
}

function TaskComposerDraft({ projectId, workspaceId, draftKey }: { projectId: string | null; workspaceId: string | null; draftKey: string }): JSX.Element {
  const agents = useStore((state) => state.agents)
  const startTask = useStore((state) => state.startTask)
  const openTask = useStore((state) => state.openTask)
  const session = useStore((state) => state.taskComposerKind === 'session')
  const setTaskComposerKind = useStore((state) => state.setTaskComposerKind)
  const [machineId, setMachineId] = useComposerMachine()
  const taskComposerFocusRequest = useStore((state) => state.taskComposerFocusRequest)
  const isRepository = useStore((state) => projectId ? state.gitStatusByProject[projectId]?.isRepository : false)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLFormElement>(null)
  const dragDepth = useRef(0)
  const preferences = useComposerPreferences()
  const agent = agents.find((candidate) => candidate.id === preferences.agentId)
  const agentId = agent?.id ?? ''
  const model = preferences.modelsByAgent[agentId] ?? ''
  const draft = useTaskComposerDraft(draftKey)
  const { prompt, setPrompt } = draft
  const attachments = useComposerAttachments()
  const mentions = useComposerFileMentions(projectId, prompt, setPrompt, promptRef, draft)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [switchingBranch, setSwitchingBranch] = useState(false)
  const [checkoutMode, setCheckoutModeState] = useState<TaskCheckoutMode>(readCheckoutMode)
  const crewDefaults = useStore((state) => state.settings?.crewDefaults ?? DEFAULT_CREW_DEFAULTS)
  const [savedChoice, setSavedChoice] = useState<CrewChoice | null>(readCrewChoice)
  const choice = savedChoice && (isCrewPatternChoice(savedChoice.key) || crewDefaults.presets.some((entry) => crewPresetKey(entry) === savedChoice.key)) ? savedChoice : null
  const crewOverride = choice?.workflow ?? null
  const selection = choice?.key ?? crewDefaults.defaultWorkflow ?? 'single'
  const preset = crewDefaults.presets.find((entry) => crewPresetKey(entry) === selection)
  const crewPattern = preset?.pattern ?? (isCrewPatternChoice(selection) ? selection : 'single')
  const crewWorkflow = crewOverride ?? preset?.workflow ?? crewDefaults.workflow
  const updateChoice = (next: CrewChoice): void => {
    setSavedChoice(next)
    writeCrewChoice(next)
  }
  const selectWorkflow = (key: string): void => updateChoice({ key })
  const setCrewOverride = (workflow: CrewWorkflow | null): void => updateChoice(workflow ? { key: selection, workflow } : { key: selection })
  const setCheckoutMode = (mode: TaskCheckoutMode): void => {
    setCheckoutModeState(mode)
    try { window.localStorage.setItem(CHECKOUT_MODE_KEY, mode) } catch {}
  }
  const [startBase, setStartBase] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [showSuccess, setShowSuccess] = useState(false)
  const [created, setCreated] = useState<CreatedStamp | null>(null)
  const [stamps, setStamps] = useState<CreatedStamp[]>([])
  const successTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stampTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const restorePromptFocus = useRef(false)
  const submitting = useRef(false)
  useEffect(() => {
    const timers = stampTimers.current
    return () => {
      if (successTimer.current) clearTimeout(successTimer.current)
      timers.forEach(clearTimeout)
      timers.clear()
    }
  }, [])
  useEffect(() => {
    if (busy || (!showSuccess && !error) || !restorePromptFocus.current) return
    restorePromptFocus.current = false
    if (document.activeElement === document.body) promptRef.current?.focus()
  }, [busy, showSuccess, error])
  const catalogue = useAgentModels(agentId)
  const capabilities = catalogue?.reasoningByModel?.[model]
  const loadingEfforts = Boolean(agentId) && !catalogue
  const reasoningOptions = loadingEfforts || catalogue?.error ? [] : capabilities?.options ?? []
  const savedEffort = preferences.reasoningByAgentModel[JSON.stringify([agentId, model])]
  const reasoningEffort = reasoningOptions.find((option) => option.id === savedEffort)?.id
    ?? reasoningOptions.find((option) => option.id === capabilities?.default)?.id
    ?? reasoningOptions[0]?.id
  const setReasoningEffort = preferences.setReasoningEffort

  useEffect(() => {
    if (reasoningEffort && savedEffort !== reasoningEffort) setReasoningEffort(agentId, model, reasoningEffort)
  }, [agentId, model, reasoningEffort, savedEffort, setReasoningEffort])

  useEffect(() => { setSwitchingBranch(false) }, [projectId])

  useLayoutEffect(() => {
    const prompt = promptRef.current
    if (!prompt) return
    prompt.focus()
    prompt.setSelectionRange(prompt.value.length, prompt.value.length)
  }, [taskComposerFocusRequest])

  const isolated = Boolean(projectId) && checkoutMode === 'worktree' && !session
  const crewUnavailable = session ? 'Sessions run a single agent' : !projectId ? 'Crews need a project' : isRepository === false ? 'Crews need a Git repository' : agent && !agent.executionProtocol ? `${agent.label} cannot run in a crew` : undefined
  const builderSeat: CrewSeat = { agentId, ...(model.trim() ? { model: model.trim() } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }
  const prefixed = crewUnavailable ? null : parseCrewPrefix(prompt)
  const pattern = crewUnavailable ? 'single' : prefixed?.pattern ?? crewPattern
  const configured = crewUnavailable ? undefined : crewWorkflow.roles.builder?.[0]
  const builder = configured ?? builderSeat
  const workflow = crewWorkflowFor(pattern, { ...crewWorkflow, roles: { ...crewWorkflow.roles, builder: [builder] } }, builderSeat)
  const primary = workflow.roles.builder?.[0] ?? workflow.roles.orchestrator?.[0] ?? workflow.roles.candidate?.[0] ?? builder
  const crew = crewUnavailable || (pattern === 'single' && !workflow.roles.reviewer?.length) ? undefined : { pattern, workflow }
  const modelPickerShown = Boolean(crewUnavailable) || (crewPattern === 'single' && !preset && !crewWorkflow.roles.builder?.length)
  const [modelOpenRequest, setModelOpenRequest] = useState(0)
  const slashSettings: SlashSetting[] = [
    ...(crewUnavailable ? [] : Object.entries(CREW_PROMPT_PREFIXES).map(([name, crewChoice]): SlashSetting => ({
      id: `crew:${crewChoice}`, name, keywords: 'workflow crew',
      description: `Workflow: ${CREW_PATTERN_LABEL[crewChoice]}${selection === crewChoice ? ' · current' : ''}`,
      apply: () => selectWorkflow(crewChoice)
    }))),
    ...(projectId && !session ? [
      { id: 'checkout:worktree', name: '/worktree', keywords: 'isolated branch checkout', description: `Run in an isolated worktree${checkoutMode === 'worktree' ? ' · current' : ''}`, apply: () => setCheckoutMode('worktree') },
      { id: 'checkout:local', name: '/local', keywords: 'current checkout', description: `Run in the current checkout${checkoutMode === 'local' ? ' · current' : ''}`, apply: () => setCheckoutMode('local') }
    ] : []),
    ...(modelPickerShown && agents.length ? [{ id: 'model', name: '/model', keywords: 'provider agent', description: 'Choose the model', opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    ...(modelPickerShown && reasoningOptions.length ? [{ id: 'effort', name: '/effort', keywords: 'reasoning thinking', description: 'Choose the reasoning effort', opensDialog: true, apply: () => setModelOpenRequest((value) => value + 1) }] : []),
    { id: 'attach', name: '/attach', keywords: 'file upload image', description: 'Attach a file', apply: () => fileInputRef.current?.click() }
  ]
  const slash = useComposerSlashCommands({ agentId, projectId, workspaceId }, slashSettings, prompt, setPrompt, promptRef)
  const picker = slash.open ? slash : mentions.open ? mentions : null
  const requiresModel = !agent || (!primary.model?.trim() && !configured && primary.agentId === agentId) || (primary.agentId === agentId && loadingEfforts)
  const modelPicker = (
    <ComposerModelPicker
      agentId={agentId}
      agents={agents}
      selectedModels={preferences.modelsByAgent}
      value={model}
      onChange={preferences.setSelection}
      ghost
      openRequest={modelOpenRequest}
      effort={{
        value: reasoningEffort,
        options: reasoningOptions,
        onChange: setReasoningEffort,
        note: loadingEfforts ? 'Loading efforts…' : catalogue?.error || (model && !capabilities) ? 'Reasoning unavailable' : undefined
      }}
    />
  )
  const submit = async (): Promise<void> => {
    if (useStore.getState().activeProjectId !== projectId || !hasTaskContent(prompt, [], attachments.ready) || attachments.pending || requiresModel || switchingBranch || (isolated && isRepository === false) || submitting.current) return
    submitting.current = true
    restorePromptFocus.current = document.activeElement === promptRef.current
    if (successTimer.current) clearTimeout(successTimer.current)
    successTimer.current = null
    setShowSuccess(false)
    setBusy(true)
    setError(null)
    const requestPrompt = (prefixed?.prompt ?? prompt).trim()
    try {
      const task = await startTask({
        projectId,
        ...(machineId ? { machineId } : {}),
        agentId: primary.agentId,
        ...(session ? { kind: 'session' as const } : {}),
        checkoutMode: projectId && !session ? checkoutMode : 'local',
        ...(isolated && startBase ? { startBase } : {}),
        prompt: requestPrompt,
        ...(mentions.references.length ? { fileReferences: mentions.references } : {}),
        model: primary.model,
        ...(attachments.ready.length ? { attachments: attachments.ready } : {}),
        ...(primary.reasoningEffort !== undefined ? { reasoningEffort: primary.reasoningEffort } : {}),
        ...(crew ? { crew } : {})
      })
      draft.clearSubmitted()
      if (session && task) {
        setTaskComposerKind('task')
        void openTask(task.id)
      } else if (mounted.current) {
        attachments.reset()
        if (crewOverride) updateChoice({ key: selection })
        const project = useStore.getState().projects.find((entry) => entry.id === task?.projectId)?.name ?? 'no project'
        const stamp = task ? { id: task.id, title: taskName(task), project } : null
        setCreated(stamp)
        setShowSuccess(true)
        if (stamp) {
          setStamps((current) => [stamp, ...current.filter((entry) => entry.id !== stamp.id)].slice(0, maxStamps))
          const timers = stampTimers.current
          const previous = timers.get(stamp.id)
          if (previous) clearTimeout(previous)
          timers.set(stamp.id, setTimeout(() => {
            timers.delete(stamp.id)
            setStamps((current) => current.filter((entry) => entry.id !== stamp.id))
          }, stampDuration))
        }
        successTimer.current = setTimeout(() => {
          successTimer.current = null
          setShowSuccess(false)
        }, successDuration)
      }
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <div>
      <h1 className="mb-8 text-center text-3xl font-semibold tracking-tight text-fg max-[700px]:mb-5 max-[700px]:text-2xl">{session ? 'Start a session' : 'Let’s start building'}</h1>
      {preferences.saveError && <p role="alert" className="text-danger">{preferences.saveError}. Change a task option to retry saving.</p>}
      {isolated && isRepository === false && <p role="alert" className="-mt-2 mb-3 text-xs text-danger">An isolated worktree requires a Git repository. Use the current checkout instead.</p>}
      <ProjectBranchSelector
        key={projectId ?? 'no-project'}
        projectId={projectId}
        checkoutMode={projectId && !session ? checkoutMode : 'local'}
        session={session}
        onCheckoutModeChange={setCheckoutMode}
        startBase={startBase}
        disabled={busy}
        onStartBaseChange={setStartBase}
        onTransitioning={setSwitchingBranch}
        leading={<ComposerMachinePicker value={machineId} onChange={setMachineId} disabled={busy} />}
      />
      <div className="corner-marks p-1.5">
      <form
        ref={composerRef}
        aria-label={session ? 'Start a session' : 'Start a task'}
        className={cn(
          '@container/composer relative overflow-hidden border border-line-strong bg-raised focus-within:border-accent/60 transition-colors',
          dragging && 'border-accent bg-accent/5',
          showSuccess && 'task-composer-success'
        )}
        onDragEnter={(event) => {
          if (busy || !Array.from(event.dataTransfer.types).includes('Files')) return
          dragDepth.current += 1
          setDragging(true)
        }}
        onDragOver={(event) => {
          if (busy || !Array.from(event.dataTransfer.types).includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={() => {
          if (dragDepth.current <= 0) return
          dragDepth.current -= 1
          if (dragDepth.current === 0) setDragging(false)
        }}
        onDrop={(event) => {
          dragDepth.current = 0
          setDragging(false)
          if (busy || !event.dataTransfer.files.length) return
          event.preventDefault()
          attachments.attach(Array.from(event.dataTransfer.files))
        }}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={busy} className="min-w-0">
          {session && (
            <p className="flex items-center gap-2 px-5 pt-3 font-mono text-[11px] text-dim max-[700px]:px-4">
              <Icon icon="waypoints" size={13} className="shrink-0 text-ember-400" aria-hidden="true" />
              <span className="min-w-0 truncate"><span className="text-ember-400">Session</span> · stays open, never archives on its own, starts tasks for you</span>
              <button
                type="button"
                className="ml-auto shrink-0 text-dim hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => { setTaskComposerKind('task'); promptRef.current?.focus() }}
              >
                Start a task instead
              </button>
            </p>
          )}
          <textarea
            aria-label="Task prompt"
            ref={promptRef}
            rows={4}
            className="block w-full resize-none bg-transparent px-5 pb-2 pt-4 text-[15px] leading-relaxed outline-none placeholder:text-faint max-[700px]:min-h-[clamp(10rem,28dvh,12rem)] max-[700px]:px-4"
            placeholder={session ? 'What should this session plan or look after?' : 'Describe what you want done, or ask a question'}
            value={prompt}
            onChange={(event) => { setPrompt(event.target.value); mentions.syncSelection(); slash.syncSelection() }}
            onSelect={() => { mentions.syncSelection(); slash.syncSelection() }}
            onBlur={() => { mentions.dismiss(); slash.dismiss() }}
            onCompositionStart={() => { mentions.setComposing(true); slash.setComposing(true) }}
            onCompositionEnd={() => { mentions.setComposing(false); slash.setComposing(false); mentions.syncSelection(); slash.syncSelection() }}
            aria-autocomplete="list"
            aria-controls={picker?.id}
            aria-expanded={Boolean(picker)}
            aria-activedescendant={slash.open ? slash.activeDescendant : mentions.open && !mentions.loading && mentions.paths[mentions.selected] ? `${mentions.id}-${mentions.selected}` : undefined}
            onPaste={(event) => {
              // Leave the default text insertion intact, including mixed text/image paste.
              attachments.paste(event.clipboardData.items)
            }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || mentions.onKeyDown(event) || slash.onKeyDown(event)) return
              if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (!event.repeat) void submit()
              }
            }}
          />
          {slash.open && <ComposerSlashPicker id={slash.id} entries={slash.entries} selected={slash.selected} loading={slash.loading} result={slash.result} query={Boolean(slash.query)} onChoose={slash.choose} onRetry={slash.retry} />}
          {mentions.open && <ComposerFilePicker id={mentions.id} paths={mentions.paths} selected={mentions.selected} loading={mentions.loading} result={mentions.result} onChoose={mentions.choose} onRetry={mentions.retry} />}
          {attachments.attachments.length > 0 && (
            <ul aria-label="File attachments" className="flex flex-wrap gap-3 px-5 pb-3 max-[700px]:px-4">
              {attachments.attachments.map((item) => (
                <li key={item.id} className="w-36 border border-line-strong bg-overlay p-2 text-xs">
                  {item.preview ? (
                    <img src={item.preview} alt={`Preview of ${item.filename}`} className="h-20 w-full object-contain" />
                  ) : item.status === 'ready' ? (
                    <div className="flex h-20 w-full flex-col items-center justify-center gap-1 bg-canvas/50 text-dim">
                      <Icon icon={attachmentIcon(item.filename)} size={20} aria-hidden="true" />
                      <span className="font-mono text-[10px] text-faint">{formatBytes(item.size)}</span>
                    </div>
                  ) : null}
                  <p className="mt-1 truncate" title={item.filename}>{item.filename}</p>
                  {item.status === 'reading' && <p role="status">Reading {item.filename}…</p>}
                  {item.error && <p role="alert" className="text-danger">{item.error}</p>}
                  <button type="button" aria-label={`Remove ${item.filename}`} className="mt-1 text-dim hover:text-fg focus-visible:outline-2 focus-visible:outline-accent" onClick={() => attachments.remove(item.id)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
          {attachments.attachmentError && <p role="alert" className="px-5 pb-3 text-xs text-danger max-[700px]:px-4">{attachments.attachmentError}</p>}
          <div className="flex min-w-0 items-center gap-1 px-2.5 pb-2.5 pt-1 max-[700px]:px-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                attachments.attach(Array.from(event.currentTarget.files ?? []))
                event.currentTarget.value = ''
              }}
            />
            <button
              type="button"
              aria-label="Attach file"
              title="Attach file"
              className="grid size-[30px] shrink-0 place-items-center text-dim transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:text-faint"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon icon="plus" size={17} aria-hidden="true" />
            </button>
            {crewUnavailable ? modelPicker : <ComposerCrewPicker pattern={crewPattern} selection={selection} defaults={crewDefaults}
              onSelect={selectWorkflow} workflow={crewWorkflow} onWorkflowChange={setCrewOverride}
              modified={!!crewOverride} agents={agents} builder={builderSeat}>
              {modelPicker}
            </ComposerCrewPicker>}
            <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">
              <button
                type="submit"
                aria-label={busy ? 'Starting…' : 'Send'}
                title={busy ? 'Starting…' : 'Send'}
                className="flex h-8 shrink-0 items-center gap-2 bg-accent px-2.5 text-[13px] font-semibold text-canvas transition-[filter,background-color] enabled:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-overlay disabled:text-faint @max-[420px]/composer:px-2"
                disabled={!hasTaskContent(prompt, [], attachments.ready) || attachments.pending || requiresModel || busy || switchingBranch || (isolated && isRepository === false)}
              >
                <span aria-hidden="true" className="@max-[420px]/composer:hidden">Start</span>
                <span aria-hidden="true" className="bg-canvas/20 px-1 font-mono text-[11px] font-medium">↵</span>
              </button>
            </div>
          </div>
        </fieldset>
        {error && <p role="alert" className="px-5 pb-4 text-xs text-danger max-[700px]:px-4">{error}</p>}
      </form>
      </div>
      {stamps.length > 0 && <ul aria-hidden="true" data-testid="task-created-stamps" className="mt-2 flex flex-col gap-1 px-1">
        {stamps.map((stamp) => (
          <li key={stamp.id} className="task-created-stamp truncate font-mono text-[11px] text-dim">
            <span className="text-ember-400">› </span>{stamp.title} <span className="text-ember-400">created</span> · queued in {stamp.project}
          </li>
        ))}
      </ul>}
      {showSuccess && <p role="status" aria-label="Task created" className="sr-only">{created ? `Task created: ${created.title}, queued in ${created.project}` : 'Task created'}</p>}
    </div>
  )
}

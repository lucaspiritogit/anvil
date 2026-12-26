import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FactoryChanged, FactoryDocument, FactoryEdit, FactoryFiles as Files, FactoryInspection, FactoryLibrary as Library, FactoryProposal } from '@anvil/protocol/factories'
import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { Icon, type IconName } from '../icons'
import { useAgentModels, useModelLabel } from '../state/agent-models'
import { useComposerPreferences } from '../state/composer-preferences'
import { btn, cn, field, modal } from '../ui'
import { useStore } from '../state/store'
import { ComposerModelPicker } from './ComposerModelPicker'
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog'
import { FactoryStrategy } from './FactoryStrategy'
import { FactoryWorkflow } from './FactoryWorkflow'
import { MenuSelect } from './MenuSelect'

const FactoryFiles = lazy(async () => ({ default: (await import('./FactoryFiles')).FactoryFiles }))
const action = 'inline-flex items-center justify-center gap-1.5 text-xs'
type Operation = 'New factory' | 'Duplicate factory' | 'Add file'

function NameDialog({ operation, initial, submit, close }: {
  operation: Operation
  initial: string
  submit: (name: string) => Promise<void>
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const file = operation === 'Add file'
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('input')?.select()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={operation} className={cn(modal.panel, modal.width.narrow, 'm-auto text-fg backdrop:bg-black/60')}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <form onSubmit={event => {
      event.preventDefault()
      const value = String(new FormData(event.currentTarget).get('name')).trim()
      if (!value) return
      setBusy(true)
      void submit(value).then(close).catch(cause => { setError(cause.message); setBusy(false) })
    }}>
      <h3 className={modal.title}>{operation}</h3>
      <label className={field.wrap}>
        <span className={field.label}>{file ? 'Relative path' : 'Factory name'}</span>
        <input name="name" required maxLength={file ? 1024 : 100} className={cn(field.sized, 'text-sm')} defaultValue={initial}
          placeholder={file ? 'workers/reviewer/worker.md' : 'Release review'} />
        <span className={field.hint}>{file ? 'Use a .yaml, .yml or .md file inside this factory.' :
          operation === 'New factory' ? 'Start with one worker and a single stage.' : 'Copy the saved YAML and Markdown into a new folder.'}</span>
      </label>
      {error && <p role="alert" className="text-xs text-danger-text">{error}</p>}
      <div className={cn(modal.actions, 'justify-end text-xs')}>
        <button type="button" disabled={busy} className={btn.ghost} onClick={close}>Cancel</button>
        <button disabled={busy} className={btn.primary}>{file ? 'Add file' : 'Create factory'}</button>
      </div>
    </form>
  </dialog>
}

function FactoryPrompt({ workspaceId, name, files, edited, disabled, onGenerated, onBusyChange }: {
  workspaceId: string
  name?: string
  files?: Files
  edited: boolean
  disabled: boolean
  onGenerated: (proposal: FactoryProposal, change: boolean) => void
  onBusyChange: (busy: boolean) => void
}) {
  const agents = useStore(s => s.agents).filter(candidate => !agentCapabilities(candidate).localTasksOnly)
  const { agentId: preferred, modelsByAgent, setSelection } = useComposerPreferences()
  const agent = agents.find(candidate => candidate.id === preferred) ?? agents[0]
  const agentId = agent?.id ?? ''
  const model = modelsByAgent[agentId]?.trim() || undefined
  const lowEffort = useAgentModels(agentId)?.reasoningByModel?.[model ?? '']?.options.some(option => option.id === 'low')
  const modelLabel = useModelLabel(agentId, model) || agent?.label
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<'change' | 'new'>('change')
  const change = target === 'change' && Boolean(files)
  const blocked = disabled || (!change && edited)
  const input = useRef<HTMLTextAreaElement>(null)
  const request = useRef(0)
  useEffect(() => {
    input.current?.focus()
    return () => { request.current += 1 }
  }, [])

  function finish() {
    request.current += 1
    setBusy(false)
    onBusyChange(false)
  }

  async function generate() {
    if (busy || blocked || !agentId || !prompt.trim()) return
    const current = ++request.current
    setError('')
    setBusy(true)
    onBusyChange(true)
    try {
      const proposal = await window.anvil.factories.generate({
        workspaceId, prompt: prompt.trim(), agentId, ...(model ? { model } : {}), ...(lowEffort ? { reasoningEffort: 'low' } : {}),
        ...(change ? { files } : {})
      })
      if (current !== request.current) return
      finish()
      setPrompt('')
      setTarget('change')
      onGenerated(proposal, change)
    } catch (cause) {
      if (current !== request.current) return
      finish()
      setError((cause as Error).message)
    }
  }

  return <form aria-label="Factory prompt" className="mb-5" onSubmit={event => { event.preventDefault(); void generate() }}>
    <div className="overflow-hidden rounded-[18px] border border-line-strong bg-raised transition-colors focus-within:border-accent/60">
      <textarea ref={input} aria-label={change ? 'Describe a change to this factory' : 'Describe a factory to generate'} rows={3} maxLength={4000} value={prompt} readOnly={busy}
        placeholder={change ? `What should change in ${name}? For example, “add a security review after the build”` : 'Describe how you want the work done. For example, “fix the bug, then review it twice”'}
        className="block max-h-60 min-h-24 w-full resize-none bg-transparent px-5 pb-2 pt-4 text-[15px] leading-relaxed text-fg outline-none field-sizing-content placeholder:text-faint max-[600px]:px-4"
        onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!event.repeat) void generate()
        }} />
      <div className="flex min-w-0 flex-wrap items-center gap-1 px-2.5 pb-2.5 pt-1">
        {busy ? <p role="status" className="px-2.5 text-[13px] text-dim"><span className="animate-pulse">{modelLabel} is {change ? 'changing' : 'designing'} the factory…</span></p> :
          <ComposerModelPicker agents={agents} agentId={agentId} selectedModels={modelsByAgent} value={model ?? ''} onChange={setSelection} ghost />}
        <div className="ml-auto flex items-center gap-1">
        {files && <div role="radiogroup" aria-label="Prompt for" className="flex shrink-0 rounded-ui-lg bg-canvas p-0.5">
          {(['change', 'new'] as const).map(option => <button key={option} type="button" role="radio" aria-checked={target === option} disabled={busy}
            onClick={() => { setTarget(option); input.current?.focus() }}
            className={cn('h-7 rounded-ui-md px-2.5 text-[12.5px] focus-visible:outline-2 focus-visible:outline-accent', target === option ? 'bg-hover font-medium text-fg' : 'text-dim hover:text-fg')}>
            {option === 'change' ? 'Change this' : 'Create new'}
          </button>)}
        </div>}
        {busy ? <button key="cancel" type="button" className={cn(btn.ghost, action, 'ml-1 h-8 rounded-ui-lg')} onClick={finish}>Cancel</button> :
          <button key="send" aria-label={change ? 'Change factory' : 'Generate factory'} disabled={blocked || !agentId || !prompt.trim()}
            className="ml-1 flex h-8 shrink-0 items-center gap-2 rounded-ui-lg bg-accent px-2.5 text-[13px] font-semibold text-canvas enabled:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-overlay disabled:text-faint">
            <span aria-hidden="true">Send</span>
            <span aria-hidden="true" className="rounded-ui-xs bg-canvas/20 px-1 font-mono text-[11px] font-medium">↵</span>
          </button>}
        </div>
      </div>
    </div>
    {!change && edited && prompt.trim() && <p className="mt-2 px-2 text-xs text-dim">Save or discard your changes before you create another factory.</p>}
    {error && <p role="alert" className="mt-2 whitespace-pre-wrap break-words rounded-ui-md bg-danger-tint p-3 text-danger-text">{error}</p>}
  </form>
}

type MenuEntry = { label: string; icon: IconName; disabled?: boolean; danger?: boolean; onSelect: () => void }

function FactoryMenu({ groups }: { groups: MenuEntry[][] }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const items = () => [...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]
  return <>
    <button ref={trigger} type="button" popoverTarget={id} aria-label="More factory actions" title="More actions" aria-haspopup="menu"
      className={cn(btn.icon, 'grid shrink-0 place-items-center')}><Icon icon="ellipsis" size={16} /></button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label="Factory actions"
      className="fixed inset-auto m-0 min-w-52 rounded-ui-lg border border-line-strong bg-overlay p-1 text-[13px] text-fg shadow-[0_8px_24px_var(--float-shadow)]"
      onBeforeToggle={event => {
        const bounds = trigger.current!.getBoundingClientRect()
        event.currentTarget.style.top = bounds.bottom + 4 + 'px'
        event.currentTarget.style.right = document.documentElement.clientWidth - bounds.right + 'px'
      }}
      onToggle={event => { if (event.newState === 'open') items()[0]?.focus() }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const all = items()
        const index = all.indexOf(document.activeElement as HTMLElement)
        all[(index + (event.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
      }}>
      {groups.map((group, index) => <div key={index} role="group" className={cn(index > 0 && 'mt-1 border-t border-line pt-1')}>
        {group.map(entry => <button key={entry.label} type="button" role="menuitem" disabled={entry.disabled}
          onClick={() => { menu.current?.hidePopover(); entry.onSelect() }}
          className={cn('flex min-h-7 w-full items-center gap-2 rounded-ui-sm px-2 py-1 text-left enabled:hover:bg-hover focus:bg-hover focus:outline-none disabled:opacity-45',
            entry.danger ? 'text-danger' : 'text-soft enabled:hover:text-fg focus:text-fg')}>
          <Icon icon={entry.icon} size={15} className="shrink-0" />{entry.label}
        </button>)}
      </div>)}
    </div>
  </>
}

export function FactoryLibrary({ workspaceId }: { workspaceId: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const setFactoriesOpen = useStore(s => s.setFactoriesOpen)
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const api = window.anvil.factories
  const [library, setLibrary] = useState<Library>()
  const [item, setItem] = useState<FactoryDocument>()
  const [edits, setEdits] = useState<Files>({})
  const [preview, setPreview] = useState<FactoryInspection>()
  const [lastPath, setLastPath] = useState('factory.yaml')
  const [source, setSource] = useState<{ path: string; stage?: string }>()
  const [settings, setSettings] = useState(false)
  const [summary, setSummary] = useState('')
  const [operation, setOperation] = useState<Operation>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [generation, setGeneration] = useState(0)
  const [generating, setGenerating] = useState(false)
  const [previousId, setPreviousId] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const [amending, setAmending] = useState(false)
  const amendments = useRef<FactoryEdit[]>([])
  const flushing = useRef(false)
  const draftId = useRef(0)
  const proposed = item?.id === ''
  const edited = Object.keys(edits).length > 0
  const dirty = proposed || edited || amending
  const version = item && !proposed ? { id: item.id, revision: item.revision } : undefined
  const files = { ...item?.files, ...edits }
  const latestDirty = useRef(dirty)
  latestDirty.current = dirty
  const latest = useRef(files)
  latest.current = files
  const result = edited ? preview : item
  const active = library?.items.find(i => i.id === library.active)
  function guard(action: () => void) {
    if (dirty) setDiscard(() => action)
    else action()
  }
  const close = () => guard(() => setFactoriesOpen(false))
  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const edit = (path: string, stage?: string) => {
    setLastPath(path)
    setSource({ path, stage })
  }

  useLayoutEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function reset(next?: FactoryDocument) {
    draftId.current++
    amendments.current = []
    setAmending(false)
    setItem(next)
    setEdits({})
    setPreview(undefined)
    setError('')
    setSummary('')
    setGeneration(n => n + 1)
  }

  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await fn() } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false) }
  }

  function load(id?: string) {
    void run(async () => {
      const list = await api.list(workspaceId)
      setLibrary(list)
      const target = list.items.find(i => i.id === (id ?? list.active)) ??
        [...list.items].sort((a, b) => b.stages - a.stages)[0]
      const next = target && await api.get(target.id)
      reset(next)
      setLastPath('factory.yaml')
      setSource(next && (next.errors.length || (source && id === item?.id)) ? {
        path: source && Object.hasOwn(next.files, source.path) ? source.path : 'factory.yaml'
      } : undefined)
    })
  }

  useEffect(() => { load() }, [workspaceId])
  useEffect(() => {
    if (!edited || !item) return
    let cancelled = false
    const timer = setTimeout(() => {
      const check = proposed ? api.inspect({ ...item.files, ...edits }) : api.preview({ id: item.id, revision: item.revision, edits })
      void check.then(next => {
        if (!cancelled) setPreview(next)
      }).catch(cause => {
        if (!cancelled) setPreview({ errors: [cause.message] })
      })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [item, edits, edited, proposed, api])

  function change(path: string, text: string) {
    const next = { ...edits, [path]: text }
    if (text === item?.files[path]) delete next[path]
    setError('')
    if (source) setPreview(undefined)
    else setPreview(result)
    setEdits(next)
  }

  async function flush() {
    if (flushing.current) return
    flushing.current = true
    const draft = draftId.current
    try {
      while (amendments.current.length && draft === draftId.current) {
        const sent = latest.current
        const next = await api.edit(sent, amendments.current.splice(0))
        if (draft !== draftId.current) break
        const changed = Object.entries(next.files).filter(([path, text]) => text !== sent[path])
        latest.current = { ...latest.current, ...Object.fromEntries(changed) }
        setEdits(Object.fromEntries(Object.entries(latest.current).filter(([path, text]) => text !== item?.files[path])))
        setPreview(next)
      }
    } catch (cause) {
      if (draft === draftId.current) setError((cause as Error).message)
    } finally {
      flushing.current = false
      if (amendments.current.length) void flush()
      else setAmending(false)
    }
  }

  function amend(change: FactoryEdit) {
    amendments.current.push(change)
    setError('')
    setAmending(true)
    void flush()
  }

  const onChanged = useRef<(change: FactoryChanged) => void>(() => {})
  onChanged.current = change => {
    void api.list(workspaceId).then(setLibrary, () => {})
    if (change.workspaceId || change.id !== item?.id || dirty || busy || generating) return
    void api.get(change.id).then(next => {
      if (next.revision !== item.revision && !latestDirty.current) reset(next)
    }, () => { if (!latestDirty.current) load() })
  }
  useEffect(() => api.onChanged(change => onChanged.current(change)), [api])

  function save() {
    if (!dirty || amending || !item || generating || !result || result.errors.length) return
    void run(async () => {
      reset(version ? await api.save({ ...version, edits }) : await api.install(files))
      setLibrary(await api.list(workspaceId))
    })
  }

  function propose(proposal: FactoryProposal, change: boolean) {
    if (change && version && item) {
      const next = Object.fromEntries(Object.entries(proposal.files).filter(([path, text]) => text !== item.files[path]))
      draftId.current++
      setError('')
      setEdits(next)
      setPreview(proposal)
      setGeneration(n => n + 1)
      setSummary(Object.keys(next).length ? proposal.summary ?? '' : 'Nothing needed to change.')
    } else {
      if (item?.id) setPreviousId(item.id)
      reset({ id: '', revision: '', ...proposal })
      setSummary(proposal.summary ?? '')
      setLastPath('factory.yaml')
    }
    setSource(undefined)
    setSettings(false)
  }

  function discardChanges() {
    if (proposed) {
      load(previousId)
      return
    }
    reset(item)
    if (item && source && !Object.hasOwn(item.files, source.path)) edit('factory.yaml')
  }

  async function create(name: string) {
    if (operation === 'Add file') {
      if (!/\.(ya?ml|md)$/i.test(name) || name.split('/').some(p => !p || p.startsWith('.') || /[\\:<>|?*"]/.test(p))) {
        throw Error('Enter a relative YAML or Markdown path.')
      }
      if (Object.hasOwn(files, name)) throw Error('File already exists')
      const next = { ...edits, [name]: name.endsWith('/worker.md') ? '---\nworkerRole: custom\n---\n' : '' }
      if (version) await api.preview({ ...version, edits: next })
      else await api.inspect({ ...item?.files, ...next })
      setEdits(next)
      setPreview(undefined)
      edit(name)
      return
    }
    const next = await api.create({ name, source: operation === 'Duplicate factory' ? version : undefined })
    reset(next)
    edit('factory.yaml')
    setLibrary(await api.list(workspaceId))
  }

  const reload = () => guard(() => load(proposed ? previousId : item?.id))
  return <dialog ref={dialogRef} aria-labelledby="factories-title"
    className="m-auto max-h-[calc(100dvh-48px)] w-[min(920px,calc(100vw-64px))] max-w-none overflow-hidden rounded-[20px] border border-line-strong bg-canvas p-0 text-fg shadow-2xl backdrop:bg-black/65 open:flex open:flex-col max-[760px]:max-h-[calc(100dvh-24px)] max-[760px]:w-[calc(100vw-24px)]"
    onCancel={event => {
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      close()
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close()
    }}>
    <header className="flex h-14 shrink-0 items-center gap-3 px-6 max-[600px]:px-4">
      <h1 id="factories-title" className="text-[17px] font-semibold tracking-[-0.01em]">Factories</h1>
      <button type="button" aria-label="Close factories" title="Close (Esc)" onClick={close}
        className="ml-auto grid size-7 shrink-0 place-items-center rounded-ui-sm text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent">
        <Icon icon="x" size={16} />
      </button>
    </header>
    <section aria-label="Factory library" className="min-h-0 overflow-y-auto overscroll-contain px-6 pb-6 text-xs max-[600px]:px-4" onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
      }
    }}>
      <FactoryPrompt key={workspaceId} workspaceId={workspaceId} name={result?.name ?? item?.name ?? 'this factory'} files={item && files} edited={edited} disabled={busy || amending} onGenerated={propose} onBusyChange={setGenerating} />
      <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1" inert={busy || generating}>
        <MenuSelect label="Factory" value={item?.id ?? ''} ghost placeholder={proposed ? result?.name ?? item.name ?? 'New factory' : 'Choose factory'} className="-ml-2 max-w-64 border-transparent font-sans! text-[15px]! font-semibold"
          options={library?.items.map(i => ({ value: i.id, label: i.name, ...(i.error ? { icon: 'triangle-alert' as const } : {}),
            description: (i.error ? 'Invalid' : i.stages === 1 ? '1 step' : i.stages + ' steps') + (i.id === library.active ? ' · Active' : '') })) ?? []}
          onChange={id => { if (id !== item?.id) guard(() => load(id)) }} />
        {item && item.id === library?.active ? <span className={cn(action, 'text-dim')}><span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />Active</span> :
          !dirty && item && <button title="Agents in this workspace fall back to the active factory." className={cn(btn.ghost, action)} disabled={!!item.errors.length} onClick={() => void run(async () => {
            if (version) await api.select(workspaceId, version)
            setLibrary(await api.list(workspaceId))
          })}>Set active</button>}
        <div className="ml-auto flex items-center gap-2">
          {dirty && <>
            <span role="status" className="text-dim">{!result || amending ? 'Checking…' : result.errors.length ? <span className="text-danger-text">Has errors</span> : proposed ? 'Not saved yet' : 'Unsaved'}</span>
            <button className={cn(btn.ghost, action)} onClick={() => {
              if (proposed && !edited) discardChanges()
              else guard(discardChanges)
            }}>Discard</button>
            <button className={cn(btn.primary, action)} disabled={amending || !result || !!result.errors.length} onClick={save}>{proposed ? 'Save factory' : 'Save changes'}</button>
          </>}
          <FactoryMenu groups={[
            [
              { label: 'Edit files', icon: 'file-code', disabled: !item, onSelect: () => { setSettings(false); edit(Object.hasOwn(files, lastPath) ? lastPath : 'factory.yaml') } },
              { label: 'Models and description', icon: 'sliders-horizontal', disabled: !result?.blueprint, onSelect: () => { setSource(undefined); setSettings(true) } }
            ],
            [
              { label: 'Duplicate', icon: 'copy', disabled: dirty || !item || !!item.errors.length, onSelect: () => setOperation('Duplicate factory') },
              { label: 'New blank factory', icon: 'plus', disabled: dirty, onSelect: () => setOperation('New factory') },
              { label: 'Reload from disk', icon: 'reload', onSelect: reload }
            ],
            [{ label: 'Delete', icon: 'trash', danger: true, disabled: dirty || !item, onSelect: () => setDeleting(true) }]
          ]} />
        </div>
      </div>
      {summary && <p role="status" className="mb-3 text-[13px] leading-relaxed text-soft">{summary}</p>}
      {library?.active && (!active || active.error) && <p className="mb-2 text-warn">Active factory {library.active} is {active ? 'invalid' : 'missing'}.</p>}
      {error && <p role="alert" className="mb-2 whitespace-pre-wrap break-words bg-danger-tint p-3 text-danger-text">{error}</p>}
      {!!result?.errors.length && <div role="alert" className="mb-3 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-ui-md bg-danger-tint px-3 py-2 leading-relaxed text-danger-text">
        {result.errors.map((message, index) => <p key={index}>{message}</p>)}
      </div>}
      {item ? <div inert={busy || generating}>
        {(source || settings) && <button type="button" className={cn(action, 'mb-4 mt-1 text-dim hover:text-fg focus-visible:outline-accent')} onClick={() => { setSource(undefined); setSettings(false) }}>
          <Icon icon="chevron-left" size={14} />Back to steps
        </button>}
        {source ? <div className="overflow-hidden rounded-ui-lg border border-line"><Suspense fallback={<p className="p-4">Loading editor…</p>}>
          <FactoryFiles key={generation} files={files} edits={edits} {...source} open={edit} change={text => change(source.path, text)} add={() => setOperation('Add file')} />
        </Suspense></div> : result?.blueprint && (settings ? <div className="space-y-6">
          <label className={field.wrap}>
            <span className={field.label}>When should Auto use this factory?</span>
            <textarea key={generation} rows={2} defaultValue={result.description} placeholder="Describe the work this factory handles best…"
              className={cn(field.sized, 'max-h-40 resize-none rounded-ui-md text-[13px] leading-relaxed field-sizing-content')}
              onChange={event => amend({ kind: 'description', description: event.currentTarget.value })} />
          </label>
          <FactoryStrategy key={'strategy-' + (item.id || generation)} value={result.blueprint['x-anvil-strategy']} library={library}
            onChange={strategy => {
              amend({ kind: 'strategy', strategy })
              if (result.blueprint) setPreview({ ...result, blueprint: { ...result.blueprint, 'x-anvil-strategy': strategy } })
            }} />
          {library && <div>
            <h3 className={field.label}>Library folder</h3>
            <p className="text-dim">To add an existing factory, copy its folder here and choose Reload from disk.</p>
            <code className="mt-1 block select-text break-all text-soft">{library.root}</code>
          </div>}
        </div> : <>
          {result.description && !summary && <p className="mb-3 max-w-[72ch] text-[13px] leading-relaxed text-dim">{result.description}</p>}
          <FactoryWorkflow key={item.id || generation} blueprint={result.blueprint} files={files} edit={edit} amend={amend} defaultModel={result.defaultModel} workerModels={result.workerModels} />
        </>)}
      </div> : <p className="text-[13px] text-dim">{busy || !library ? 'Loading factories…' : 'Describe your first factory above.'}</p>}
    </section>
    {operation && <NameDialog operation={operation} initial={operation === 'Duplicate factory' ? item?.name + ' copy' : ''}
      submit={create} close={() => setOperation(undefined)} />}
    {deleting && version && <DeleteConfirmationDialog title="Delete this factory?" name={item?.name ?? version.id} description="Every workspace loses this factory. Tasks that already use it keep their own copy."
      fileNotice="Its folder and all files in it will be deleted from disk." confirmLabel="Delete factory" onConfirm={async () => {
        await api.delete(version)
        setDeleting(false)
        load()
      }} onClose={() => setDeleting(false)} />}
    {discard && <DeleteConfirmationDialog title="Discard factory changes?" name="" description="Your unsaved edits and new files will be lost."
      fileNotice="Saved files will stay on disk." confirmLabel="Discard changes" onConfirm={async () => discard()} onClose={() => setDiscard(null)} />}
  </dialog>
}

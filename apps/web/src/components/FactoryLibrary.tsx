import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FactoryChanged, FactoryDocument, FactoryEdit, FactoryFiles as Files, FactoryInspection, FactoryLibrary as Library, FactoryProposal } from '@anvil/protocol/factories'
import { agentCapabilities } from '@anvil/protocol/agent-capabilities'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { useAgentModels, useModelLabel } from '../state/agent-models'
import { useComposerPreferences } from '../state/composer-preferences'
import { btn, cn, field, modal } from '../ui'
import { useStore } from '../state/store'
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

function FactoryPrompt({ workspaceId, disabled, onGenerated, onBusyChange }: {
  workspaceId: string
  disabled: boolean
  onGenerated: (proposal: FactoryProposal) => void
  onBusyChange: (busy: boolean) => void
}) {
  const agents = useStore(s => s.agents).filter(candidate => !agentCapabilities(candidate).localTasksOnly)
  const { agentId: preferred, modelsByAgent } = useComposerPreferences()
  const agent = agents.find(candidate => candidate.id === preferred) ?? agents[0]
  const agentId = agent?.id ?? ''
  const model = modelsByAgent[agentId]?.trim() || undefined
  const lowEffort = useAgentModels(agentId)?.reasoningByModel?.[model ?? '']?.options.some(option => option.id === 'low')
  const modelLabel = useModelLabel(agentId, model) || agent?.label
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  useEffect(() => () => { request.current += 1 }, [])

  function finish() {
    request.current += 1
    setBusy(false)
    onBusyChange(false)
  }

  async function generate() {
    if (busy || disabled || !agentId || !prompt.trim()) return
    const current = ++request.current
    setError('')
    setBusy(true)
    onBusyChange(true)
    try {
      const proposal = await window.anvil.factories.generate({
        workspaceId, prompt: prompt.trim(), agentId, ...(model ? { model } : {}), ...(lowEffort ? { reasoningEffort: 'low' } : {})
      })
      if (current !== request.current) return
      finish()
      setPrompt('')
      onGenerated(proposal)
    } catch (cause) {
      if (current !== request.current) return
      finish()
      setError((cause as Error).message)
    }
  }

  return <form className="mb-3" onSubmit={event => { event.preventDefault(); void generate() }}>
    <div className="flex items-center gap-2 rounded-ui-lg border border-line-strong bg-raised py-1 pl-3 pr-1 focus-within:border-accent">
      <Icon icon={FEATURE_ICON.generate} size={15} className={cn('shrink-0 text-accent', busy && 'animate-pulse')} />
      <input aria-label="Describe a factory to generate" maxLength={4000} value={prompt} readOnly={busy}
        placeholder="Describe a factory, such as “fix the bug, then review it twice”"
        className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-faint"
        onChange={event => setPrompt(event.target.value)} />
      {busy ? <button key="cancel" type="button" className={cn(btn.ghost, action, 'h-7 rounded-ui-md py-0')} onClick={finish}>Cancel</button> :
        <button key="generate" className={cn(btn.primary, action, 'h-7 rounded-ui-md py-0')} disabled={disabled || !agentId || !prompt.trim()}>Generate</button>}
    </div>
    {busy ? <p role="status" className="mt-1.5 pl-3 text-[11px] text-dim">{modelLabel} is designing the factory…</p> :
      disabled && prompt.trim() ? <p className="mt-1.5 pl-3 text-[11px] text-dim">Save or discard your changes to generate another factory.</p> :
        prompt.trim() && modelLabel && <p className="mt-1.5 pl-3 text-[11px] text-dim">Uses {modelLabel}. You can check the factory before saving it.</p>}
    {error && <p role="alert" className="mt-2 whitespace-pre-wrap break-words bg-danger-tint p-3 text-danger-text">{error}</p>}
  </form>
}

export function FactoryLibrary({ workspaceId }: { workspaceId: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const setFactoriesOpen = useStore(s => s.setFactoriesOpen)
  const workspaceName = useStore(s => s.workspaces.find(w => w.id === workspaceId)?.name)
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const api = window.anvil.factories
  const [library, setLibrary] = useState<Library>()
  const [item, setItem] = useState<FactoryDocument>()
  const [edits, setEdits] = useState<Files>({})
  const [preview, setPreview] = useState<FactoryInspection>()
  const [lastPath, setLastPath] = useState('factory.yaml')
  const [source, setSource] = useState<{ path: string; stage?: string }>()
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
    if (change.workspaceId || change.id !== item?.id || dirty || busy) return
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

  function propose(proposal: FactoryProposal) {
    if (item?.id) setPreviousId(item.id)
    reset({ id: '', revision: '', ...proposal })
    setLastPath('factory.yaml')
    setSource(undefined)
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
    className="m-auto max-h-[calc(100dvh-48px)] w-[min(1024px,calc(100vw-64px))] max-w-none overflow-hidden rounded-ui-xl border border-line-strong bg-canvas p-0 text-fg shadow-2xl backdrop:bg-black/65 open:flex open:flex-col max-[760px]:max-h-[calc(100dvh-24px)] max-[760px]:w-[calc(100vw-24px)]"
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
    <header className="flex h-14 shrink-0 items-center gap-3 px-5">
      <Icon icon={FEATURE_ICON.factories} size={18} className="shrink-0 text-accent" />
      <h1 id="factories-title" className="text-[17px] font-semibold tracking-[-0.01em]">Factories</h1>
      <span className="ml-auto truncate text-[12.5px] text-dim">{workspaceName} · {library?.active ? 'Active factory: ' + (active?.name ?? library.active) : 'No active factory'}</span>
      <kbd aria-hidden="true" className="rounded-ui-xs border border-line-strong px-1.5 font-mono text-[10px] text-dim max-[600px]:hidden">esc</kbd>
      <button type="button" aria-label="Close factories" onClick={close}
        className="grid size-7 shrink-0 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent">
        <Icon icon="x" size={16} />
      </button>
    </header>
    <section aria-label="Factory library" className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-5 text-xs max-[600px]:px-3" onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
      }
    }}>
      <FactoryPrompt key={workspaceId} workspaceId={workspaceId} disabled={busy || edited} onGenerated={propose} onBusyChange={setGenerating} />
      <div className="mb-3 flex flex-wrap items-center gap-2" inert={busy || generating}>
        <MenuSelect label="Factory" value={item?.id ?? ''} placeholder={proposed ? 'New · ' + (result?.name ?? item.name ?? 'Untitled') : 'Choose factory'} className="w-44 justify-between"
          options={library?.items.map(i => ({ value: i.id, label: i.name, icon: i.error ? 'triangle-alert' : FEATURE_ICON.blueprint,
            description: i.id + '/' + (i.id === library.active ? ' · Active' : '') + (i.error ? ' · Invalid' : '') })) ?? []}
          onChange={id => { if (id !== item?.id) guard(() => load(id)) }} />
        {item && item.id === library?.active ? <span className={cn(action, 'text-ok-text')}><Icon icon="check" size={14} />Active</span> :
          <button title="Save this choice for the workspace. Crew execution stays unchanged." className={cn(btn.primary, action)} disabled={dirty || !item || !!item.errors.length} onClick={() => void run(async () => {
            if (version) await api.select(workspaceId, version)
            setLibrary(await api.list(workspaceId))
          })}>Set active</button>}
        <button className={cn(btn.ghost, action, 'ml-auto')} disabled={dirty || !item || !!item.errors.length} onClick={() => setOperation('Duplicate factory')}><Icon icon="copy" size={13} />Duplicate</button>
        <button className={cn(btn.ghost, action)} disabled={dirty || !item} onClick={() => setDeleting(true)}><Icon icon="trash" size={13} />Delete</button>
        <button className={cn(btn.ghost, action)} disabled={dirty} onClick={() => setOperation('New factory')}><Icon icon="plus" size={14} />New factory</button>
        <button title="Reload from disk" aria-label="Reload from disk" className={cn(btn.icon, 'grid place-items-center')} onClick={reload}><Icon icon="reload" size={15} /></button>
      </div>
      {library?.active && (!active || active.error) && <p className="mb-2 text-warn">Active factory {library.active} is {active ? 'invalid' : 'missing'}.</p>}
      {error && <p role="alert" className="mb-2 whitespace-pre-wrap break-words bg-danger-tint p-3 text-danger-text">{error}</p>}
      {item ? <div className="overflow-hidden rounded-ui-xl border border-line bg-raised" inert={busy || generating}>
        <div className="flex min-h-10 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line px-2 py-1.5">
          {['Workflow', 'Files'].map((label, index) => {
            const current = Boolean(source) === Boolean(index)
            return <button key={label} aria-pressed={current} className={cn(action, 'h-7 rounded-ui-md px-2.5 focus-visible:outline-accent',
              current ? 'bg-hover text-fg' : 'text-dim hover:bg-overlay hover:text-fg')}
              onClick={() => { if (!current) setSource(index ? { path: Object.hasOwn(files, lastPath) ? lastPath : 'factory.yaml' } : undefined) }}>
              <Icon icon={index ? 'folder' : FEATURE_ICON.factoryWorkflow} size={14} />{label}
            </button>
          })}
          <div className="ml-auto flex flex-wrap items-center gap-3 py-1">
            <span role="status" className="flex items-center gap-1.5 text-[11px] text-dim">
              {dirty && <span className="text-warn">{proposed ? 'Preview · not saved' : 'Unsaved'}</span>}
              {!result ? 'Validating…' : result.errors.length ? <span className="text-danger-text">Invalid</span> : <><Icon icon="check" size={13} className="text-ok" />OFS 0.2.0</>}
            </span>
            {(source || dirty) && <>
              <button className="text-dim enabled:hover:text-fg disabled:text-faint" disabled={!dirty} onClick={() => {
                if (proposed && !edited) discardChanges()
                else guard(discardChanges)
              }}>Discard</button>
              <button className={btn.primary} disabled={!dirty || amending || !result || !!result.errors.length} onClick={save}>{proposed ? 'Save factory' : 'Save files'}</button>
            </>}
          </div>
        </div>
        {!!result?.errors.length && <div role="alert" className="max-h-32 overflow-auto whitespace-pre-wrap break-words bg-danger-tint px-3 py-2 leading-relaxed text-danger-text">
          {result.errors.map((message, index) => <p key={index}>{message}</p>)}
        </div>}
        {!source && result?.blueprint && <label className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-2">
          <span className="text-xs font-medium text-soft">When should Auto use this factory?</span>
          <textarea key={generation} rows={1} defaultValue={result.description}
            placeholder="Describe the work this factory handles best…"
            className="max-h-24 min-w-0 flex-1 basis-72 resize-none rounded-ui-sm bg-canvas px-2 py-1.5 text-xs text-fg field-sizing-content focus-visible:outline-accent"
            onChange={event => amend({ kind: 'description', description: event.currentTarget.value })} />
        </label>}
        {!source && result?.blueprint && <FactoryStrategy key={'strategy-' + (item.id || generation)} value={result.blueprint['x-anvil-strategy']} library={library}
          onChange={strategy => {
            amend({ kind: 'strategy', strategy })
            if (result.blueprint) setPreview({ ...result, blueprint: { ...result.blueprint, 'x-anvil-strategy': strategy } })
          }} />}
        {source ? <Suspense fallback={<p className="p-4">Loading editor…</p>}>
          <FactoryFiles key={generation} files={files} edits={edits} {...source} open={edit} change={text => change(source.path, text)} add={() => setOperation('Add file')} />
        </Suspense> : result?.blueprint && <FactoryWorkflow key={item.id || generation} blueprint={result.blueprint} files={files} edit={edit} amend={amend} defaultModel={result.defaultModel} workerModels={result.workerModels} />}
      </div> : <p className="p-3 text-dim">{busy ? 'Loading factories…' : 'Create a factory or add an existing folder to the library.'}</p>}
      {library && <details className="mt-3 text-xs text-dim">
        <summary className="cursor-pointer hover:text-fg">Use an existing folder</summary>
        <p className="mt-2">Copy a folder containing factory.yaml into the shared library, then choose Reload from disk.</p>
        <code className="mt-1 block select-text break-all text-soft">{library.root}</code>
      </details>}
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

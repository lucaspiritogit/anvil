import { TerminalDock, type TerminalDockSummary } from './components/TerminalDock'
import { WorkspaceBar } from './components/WorkspaceBar'
import type { JSX } from 'react'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppSkeleton } from './components/AppSkeleton'
import { Sidebar } from './components/Sidebar'
import { Workspace } from './components/Workspace'
import { DEFAULT_FONT_SIZE, normalizeFontSize } from '@anvil/protocol/appearance'
import { TaskContextMenu } from './components/TaskContextMenu'
import { CommandPalette } from './components/CommandPalette'
import { startWorkspaceUsage } from './workspace-usage-limits'
import { notifySessionRuns } from './components/session-notifications'
import { Toaster } from './components/Toaster'
import { NewSessionDialog } from './components/NewSessionDialog'
import { UpdateNotifier } from './components/UpdateNotifier'
import { AgentUpdateNotifier } from './components/AgentUpdateNotifier'
import { motionReduced, SPRING, SPRING_MS } from './hooks/use-list-motion'
import { matchesAccelerator, isTerminalShortcut } from './keys'
import { cn } from './ui'
import { useStore } from './state/store'
import { useTaskPresence } from './hooks/use-task-presence'
import { frameBatched } from './state/frame-batch'
import { useComposerPreferences } from './state/composer-preferences'
import { DEFAULT_KEYBINDINGS, SHORTCUTS } from '@anvil/protocol/keybindings'
import { activePins, useSessionPins } from './state/session-pins'
import { canRetryStage, retryStage } from './components/retry-stage'
import { showToast } from './state/toasts'
import type { ShortcutId } from '@anvil/protocol/keybindings'


const FactoryLibrary = lazy(async () => ({ default: (await import('./components/FactoryLibrary')).FactoryLibrary }))

const SettingsPage = lazy(async () => {
  const { SettingsPage } = await import('./components/SettingsPage')
  return { default: SettingsPage }
})

export function App(): JSX.Element {
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalCreated, setTerminalCreated] = useState(false)
  const [terminalSummary, setTerminalSummary] = useState<TerminalDockSummary | null>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [mobileNavigation, setMobileNavigation] = useState(() => window.matchMedia('(width < 700px)').matches)
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false)
  const projectId = useStore((s) => s.activeProjectId)
  const activeProject = useStore((s) => s.projects.find((project) => project.id === s.activeProjectId))
  const terminalTask = useStore((s) => {
    if (s.view.kind !== 'task') return undefined
    const taskId = s.view.taskId
    const task = s.tasks.find((entry) => entry.id === taskId)
    return task && task.projectId === s.activeProjectId && task.checkoutMode !== 'local' && task.branchName ? task : undefined
  })
  const workspaceRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const mobileNavigationButtonRef = useRef<HTMLButtonElement>(null)
  const mobileNavigationCloseRef = useRef<HTMLButtonElement>(null)
  const fontSize = useStore((s) => s.settings?.fontSize)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const workspaceId = useStore((s) => s.activeWorkspaceId)
  useTaskPresence()
  useEffect(() => {
    setTerminalOpen(false)
    setTerminalCreated(false)
    setCommandPaletteOpen(false)
  }, [workspaceId])
  useEffect(() => {
    if (workspaceId) return startWorkspaceUsage(workspaceId, window.anvil.accounts, useStore.subscribe)
  }, [workspaceId])
  const switching = useStore((s) => s.workspaceSwitching)
  const workspaceError = useStore((s) => s.workspaceError)
  const ready = useStore((s) => s.ready)
  const load = useStore((s) => s.load)
  const applyEvents = useStore((s) => s.applyEvents)
  const applyTaskUpdate = useStore((s) => s.applyTaskUpdate)
  const applyTaskDeleted = useStore((s) => s.applyTaskDeleted)
  const applyTaskResultNoticeChange = useStore((s) => s.applyTaskResultNoticeChange)
  const factoriesOpen = useStore((s) => s.factoriesOpen)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const taskMenu = useStore((s) => s.taskMenu)
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useStore((s) => s.toggleSidebar)
  const focusTaskComposer = useStore((s) => s.focusTaskComposer)
  const keybindings = useStore((s) => s.settings?.keybindings) ?? DEFAULT_KEYBINDINGS

  useEffect(() => {
    if (settingsOpen || factoriesOpen || switching) setCommandPaletteOpen(false)
  }, [settingsOpen, factoriesOpen, switching])

  const closeMobileNavigation = useCallback((returnFocus: boolean): void => {
    setMobileNavigationOpen(false)
    window.requestAnimationFrame(() => {
      if (returnFocus) mobileNavigationButtonRef.current?.focus()
      else workspaceRef.current?.focus()
    })
  }, [])

  const toggleNavigation = useCallback((): void => {
    if (!mobileNavigation) {
      toggleSidebar()
      return
    }
    if (mobileNavigationOpen) closeMobileNavigation(true)
    else setMobileNavigationOpen(true)
  }, [closeMobileNavigation, mobileNavigation, mobileNavigationOpen, toggleSidebar])

  const openTerminal = useCallback((): void => {
    setTerminalCreated(true)
    setTerminalOpen(true)
  }, [])

  const toggleTerminal = useCallback((): void => {
    if (terminalOpen) setTerminalOpen(false)
    else openTerminal()
  }, [openTerminal, terminalOpen])

  const cycleThinking = useCallback((): void => {
    const preferences = useComposerPreferences.getState()
    const agents = useStore.getState().agents
    const agentId = preferences.agentId || agents.find((agent) => agent.id === 'codex')?.id || agents[0]?.id || ''
    const model = preferences.modelsByAgent[agentId]?.trim() ?? ''
    const capabilities = useStore.getState().modelsByAgent[agentId]?.reasoningByModel?.[model]
    const options = capabilities?.options ?? []
    if (!options.length) return
    const saved = preferences.reasoningByAgentModel[JSON.stringify([agentId, model])]
    const current = options.find((option) => option.id === saved)?.id
      ?? options.find((option) => option.id === capabilities?.default)?.id
      ?? options[0].id
    const index = options.findIndex((option) => option.id === current)
    const next = options[(index + 1) % options.length]
    if (next) preferences.setReasoningEffort(agentId, model, next.id)
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(width < 700px)')
    const onChange = (event: MediaQueryListEvent): void => {
      setMobileNavigation(event.matches)
      if (!event.matches) setMobileNavigationOpen(false)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useLayoutEffect(() => {
    if (mobileNavigation && mobileNavigationOpen) mobileNavigationCloseRef.current?.focus()
  }, [mobileNavigation, mobileNavigationOpen])

  // Wait for the HTTP client and event stream before loading domain state.
  useEffect(() => {
    const offReady = window.anvil.app.onReady(() => { void load() })
    const offInitFailed = window.anvil.app.onInitFailed((message) => useStore.setState({ workspaceError: message }))
    return () => {
      offReady()
      offInitFailed()
    }
  }, [load])

  useEffect(() => {
    if (ready || !workspaceError) return
    const retry = window.setTimeout(() => { void load() }, 1500)
    return () => window.clearTimeout(retry)
  }, [ready, workspaceError, load])

  useEffect(() => {
    const scale = normalizeFontSize(fontSize) / DEFAULT_FONT_SIZE
    const root = document.getElementById('root')!
    root.style.zoom = String(scale)
    root.style.height = '100%'
  }, [fontSize])

  useEffect(() => {
    const offOpen = window.anvil.settings.onOpenRequested(() => setSettingsOpen(true))
    const offModels = window.anvil.agents.onModelsChanged(useStore.getState().invalidateAgentModels)
    const offSettings = window.anvil.settings.onChanged(useStore.getState().applySettingsChange)
    const offSelected = window.anvil.workspaces.onSelected(useStore.getState().receiveWorkspaceSelection)
    const offWorkspaces = window.anvil.workspaces.onChanged((workspaces) => useStore.setState({ workspaces }))
    const offProjects = window.anvil.projects.onChanged((projects) => {
      useStore.setState((state) => {
        const tasks = state.tasks.filter((task) => task.projectId === undefined || projects.some((project) => project.id === task.projectId))
        const view = state.view
        return {
          projects,
          tasks,
          taskResultNotices: state.taskResultNotices.filter((notice) => notice.projectId === undefined || projects.some((project) => project.id === notice.projectId)),
          activeProjectId: state.activeProjectId === null || projects.some((project) => project.id === state.activeProjectId)
            ? state.activeProjectId : projects[0]?.id ?? null,
          view: view.kind === 'task' && !tasks.some((task) => task.id === view.taskId) ? { kind: 'home' } : view
        }
      })
    })
    return () => {
      offOpen()
      offSettings()
      offModels()
      offWorkspaces()
      offSelected()
      offProjects()
    }
  }, [setSettingsOpen])

  useLayoutEffect(() => {
    if (sidebarCollapsed && document.activeElement?.closest('[aria-label="Task sidebar"]')) {
      workspaceRef.current?.focus()
    }
  }, [sidebarCollapsed])

  useLayoutEffect(() => useStore.subscribe((state, before) => {
    if (state.sidebarCollapsed === before.sidebarCollapsed || mobileNavigation || motionReduced()) return
    const tabs = document.querySelector<HTMLElement>('nav[aria-label="Open tabs"]')
    const center = (element: HTMLElement): number => element.getBoundingClientRect().left + element.offsetWidth * scale / 2
    const scale = normalizeFontSize(state.settings?.fontSize) / DEFAULT_FONT_SIZE
    const targets = [
      ...(panelRef.current ? [{ element: panelRef.current, position: center }] : []),
      ...(tabs ? [{ element: tabs, position: (element: HTMLElement) => element.getBoundingClientRect().left }] : [])
    ].map((target) => ({ ...target, from: target.position(target.element) }))
    window.requestAnimationFrame(() => {
      for (const { element, position, from } of targets) {
        element.getAnimations().forEach((animation) => animation.cancel())
        const shift = (from - position(element)) / scale
        element.animate({ transform: [`translateX(${shift}px)`, 'none'] }, { duration: SPRING_MS, easing: SPRING })
      }
    })
  }), [mobileNavigation])

  // F1 is captured separately so dialogs and terminal widgets that contain
  // their own key events cannot allow the browser help action to escape.
  useEffect(() => {
    const onF1 = (event: KeyboardEvent): void => {
      if (event.key !== 'F1') return
      event.preventDefault()
      const state = useStore.getState()
      if (event.repeat || !state.ready || state.workspaceSwitching || state.settingsOpen || state.factoriesOpen) return
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-terminal]') || document.querySelector('dialog:modal')) return
      setCommandPaletteOpen(true)
    }
    window.addEventListener('keydown', onF1, true)
    return () => window.removeEventListener('keydown', onF1, true)
  }, [])

  // Capture fields stop propagation so recording a shortcut never invokes it.
  useEffect(() => {
    const currentTask = () => {
      const { tasks, view } = useStore.getState()
      return view.kind === 'task' ? tasks.find(task => task.id === view.taskId) : undefined
    }
    const actions: Record<Exclude<ShortcutId, `pin${number}`>, () => void> = {
      newSession: () => useStore.getState().openNewSession(),
      palette: () => setCommandPaletteOpen(true),
      changes: () => document.getElementById('task-tab-changes')?.click(),
      parent: () => {
        const parent = currentTask()?.parentTaskId
        if (parent) void useStore.getState().openTask(parent)
      },
      retry: () => {
        const task = currentTask()
        if (task && canRetryStage(task)) {
          void retryStage(task).catch(error => showToast({ id: 'retry', title: 'Retry failed', body: String(error) }))
        }
      },
      toggleSidebar: toggleNavigation,
      focusTaskComposer,
      cycleThinking
    }
    const onKey = (event: KeyboardEvent): void => {
      // Auto-repeat fires while a chord is held down; a shortcut is an action
      // per press, so only the first event of a hold counts.
      if (event.repeat || useStore.getState().workspaceSwitching) return
      if (commandPaletteOpen || factoriesOpen) return
      if (isTerminalShortcut(event) || (event.ctrlKey && !event.metaKey && !event.altKey && event.code === 'Backquote')) {
        event.preventDefault()
        setSettingsOpen(false)
        if (terminalOpen) setTerminalOpen(false)
        else openTerminal()
        return
      }
      if ((event.target as HTMLElement)?.closest('[data-terminal]')) return
      if (!settingsOpen && event.key === 'Escape' && mobileNavigation && mobileNavigationOpen) {
        event.preventDefault()
        closeMobileNavigation(true)
        return
      }

      if (matchesAccelerator(event, 'Mod+,')) {
        event.preventDefault()
        if (!settingsOpen) setSettingsOpen(true)
        return
      }
      if (settingsOpen || event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal')) return
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey
        && !(event.target as HTMLElement)?.closest('input, textarea, [contenteditable]')) {
        const search = document.querySelector<HTMLInputElement>('input[aria-label="Search tasks"]')
        if (search) {
          event.preventDefault()
          search.focus()
        }
        return
      }
      for (const shortcut of SHORTCUTS) {
        if (!matchesAccelerator(event, keybindings[shortcut.id])) continue
        event.preventDefault()
        if (shortcut.id in actions) {
          actions[shortcut.id as keyof typeof actions]()
        } else {
          const { tasks, activeWorkspaceId, openTask } = useStore.getState()
          const ids = useSessionPins.getState().byWorkspace[activeWorkspaceId ?? ''] ?? []
          const id = activePins(ids, tasks)[Number(shortcut.id.slice(3)) - 1]
          if (id) void openTask(id)
        }
        return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keybindings, toggleNavigation, focusTaskComposer, cycleThinking, settingsOpen, factoriesOpen, setSettingsOpen,
    mobileNavigation, mobileNavigationOpen, closeMobileNavigation, commandPaletteOpen, terminalOpen, openTerminal])

  useEffect(() => {
    const events = frameBatched(applyEvents)
    const offEvent = window.anvil.tasks.onEvent(events.push)
    const offSessionNotifications = useStore.subscribe(notifySessionRuns)
    const offUpdate = window.anvil.tasks.onUpdated(applyTaskUpdate)
    const offRewind = window.anvil.tasks.onRewound(({ taskId }) => useStore.getState().reloadTaskHistory(taskId))
    const offMachineTasks = window.anvil.tasks.onMachineTasks(useStore.getState().applyMachineTasks)
    const offDelete = window.anvil.tasks.onDeleted(applyTaskDeleted)
    const offResultNotice = window.anvil.taskResultNotices.onChanged(applyTaskResultNoticeChange)
    return () => {
      offEvent()
      events.dispose()
      offUpdate()
      offRewind()
      offSessionNotifications()
      offMachineTasks()
      offDelete()
      offResultNotice()
    }
  }, [applyEvents, applyTaskUpdate, applyTaskDeleted, applyTaskResultNoticeChange])

  if (!ready) return <AppSkeleton />

  return (
    <>
      <div
        className={cn(
          'relative isolate grid h-full min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden bg-void',
          sidebarCollapsed
            ? 'grid-cols-[0_1fr] max-[700px]:grid-cols-1'
            : 'grid-cols-[304px_1fr] max-[700px]:grid-cols-1'
        )}
      >
        {mobileNavigation && mobileNavigationOpen && (
          <button
            type="button"
            aria-label="Dismiss navigation"
            className="fixed inset-0 z-20 bg-black/45"
            onClick={() => closeMobileNavigation(true)}
          />
        )}
        <div className="contents" inert={switching}>
          <Sidebar
            mobileNavigation={mobileNavigation}
            mobileNavigationOpen={mobileNavigationOpen}
            mobileNavigationCloseRef={mobileNavigationCloseRef}
            onCloseMobileNavigation={() => closeMobileNavigation(true)}
            onNavigate={() => closeMobileNavigation(false)}
          />
        </div>
        <div ref={workspaceRef} tabIndex={-1} aria-hidden={mobileNavigation && mobileNavigationOpen || undefined}
          className={cn('relative flex min-w-0 min-h-0 flex-col pr-2 pb-2 outline-none max-[700px]:p-0', sidebarCollapsed && 'pl-2')}
          inert={switching || (mobileNavigation && mobileNavigationOpen)}>
          <WorkspaceBar mobileNavigation={mobileNavigation} navigationOpen={mobileNavigation && mobileNavigationOpen}
            navigationHidden={mobileNavigation || sidebarCollapsed} navigationButtonRef={mobileNavigationButtonRef} onToggleNavigation={toggleNavigation}
            terminalOpen={terminalOpen} terminal={terminalCreated ? terminalSummary : null} onToggleTerminal={toggleTerminal} />
          <div ref={panelRef} className="min-h-0 min-w-0 flex-1"><Workspace key={workspaceId} /></div>
          {terminalCreated && <TerminalDock key={`${workspaceId}:${projectId ?? ''}`} projectId={projectId ?? undefined}
            projectName={projectId ? activeProject?.name ?? 'project' : '~'} task={terminalTask} open={terminalOpen}
            onCollapse={() => setTerminalOpen(false)} onSummary={setTerminalSummary}
            onCloseAll={() => { setTerminalOpen(false); setTerminalCreated(false) }} />}
          {taskMenu && <TaskContextMenu key={`${taskMenu.taskId}:${taskMenu.x}:${taskMenu.y}`} />}
        </div>
        {(settingsOpen || factoriesOpen) && <div className="contents" inert={switching}>
          <Suspense fallback={<p role="status" className="fixed inset-0 z-50 grid place-items-center bg-black/60 text-sm text-fg">
            {factoriesOpen ? 'Loading factories…' : 'Loading settings…'}
          </p>}>
            {factoriesOpen
              ? workspaceId && <FactoryLibrary key={workspaceId} workspaceId={workspaceId} />
              : <SettingsPage key={workspaceId} />}
          </Suspense>
        </div>}
      </div>
      {switching && <div role="status" className="fixed bottom-4 right-4 z-50 border border-line-strong bg-canvas p-3 text-sm shadow-[0_0_0_1px_var(--color-void)]">Switching workspace…</div>}
      {workspaceError && <div role="alert" className="fixed bottom-4 right-4 z-50 border border-line-strong bg-canvas p-3 text-sm shadow-[0_0_0_1px_var(--color-void)]">
        <p>{workspaceError}</p>
        <button className="mt-2 text-accent" onClick={() => { void load() }}>Retry workspace</button>
      </div>}
      <CommandPalette open={commandPaletteOpen} onClose={() => setCommandPaletteOpen(false)} onOpenTerminal={openTerminal} />
      <NewSessionDialog />
      <UpdateNotifier />
      <AgentUpdateNotifier />
      <Toaster />
    </>
  )
}

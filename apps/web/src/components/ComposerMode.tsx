import { useEffect, useState } from 'react'
import type { FactoryLibrary, SessionRouting } from '@anvil/protocol/factories'
import { FEATURE_ICON } from '../feature-icons'
import { useStore } from '../state/store'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'

export function composerModeInput(value: string, session: boolean): SessionRouting {
  if (value.startsWith('factory:')) {
    const factoryId = value.slice('factory:'.length)
    return session ? { sessionMode: 'factory', factoryId } : { factoryId }
  }
  if (!session) return {}
  return { sessionMode: value === 'chat' ? 'chat' : 'auto' }
}

export function factoryOptionDescription(item: FactoryLibrary['items'][number], active: boolean) {
  if (item.error) return item.error
  const summary = item.description?.trim().slice(0, 400) || 'Factory'
  const stages = item.stages === 1 ? '1 stage' : item.stages + ' stages'
  return [summary, stages, active ? 'workspace default' : undefined].filter(Boolean).join(' · ')
}

export function useComposerMode({ session, enabled, disabled, machineId, child = false }: {
  session: boolean
  enabled: boolean
  disabled: boolean
  machineId?: string | null
  child?: boolean
}) {
  const workspaceId = useStore(state => state.activeWorkspaceId)
  const libraryOpen = useStore(state => state.factoriesOpen)
  const [selection, select] = useState('auto')
  const [library, setLibrary] = useState<FactoryLibrary>()
  const [error, setError] = useState<string>()
  const [revision, setRevision] = useState(0)
  useEffect(() => enabled ? window.anvil.factories?.onChanged(() => setRevision(value => value + 1), machineId ?? undefined) : undefined, [enabled, machineId])
  useEffect(() => {
    select('auto')
  }, [workspaceId, session, machineId])
  useEffect(() => {
    setLibrary(undefined)
  }, [machineId])
  useEffect(() => {
    if (!enabled) {
      setLibrary(undefined)
      select(value => value === 'chat' ? value : 'auto')
    }
  }, [enabled])
  useEffect(() => {
    if (!enabled || !workspaceId || libraryOpen || !window.anvil.factories) return
    let current = true
    setError(undefined)
    const request = machineId ? window.anvil.factories.listOnMachine(machineId) : window.anvil.factories.list(workspaceId)
    request.then(result => {
      if (current) setLibrary(result)
    }, failure => {
      if (!current) return
      setLibrary(undefined)
      setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { current = false }
  }, [workspaceId, enabled, machineId, libraryOpen, revision])

  const active = library?.items.find(item => item.id === library.active)
  const delegation = active && !active.error ? ` Fall back to ${active.name}.` : ''
  const options: MenuSelectOption[] = session ? [
    { value: 'auto', label: 'Auto', description: `Discuss, steer, or choose a factory for this message.${delegation}` },
    { value: 'chat', label: 'Chat', description: 'Discuss and investigate without starting tasks.' }
  ] : [
    { value: 'auto', label: child ? 'Default' : 'Single agent', description: child && active ? `Use ${active.name}.` : 'Run a task without a factory.' }
  ]
  if (enabled) {
    for (const item of library?.items ?? []) {
      options.push({
        value: `factory:${item.id}`,
        label: item.name,
        icon: FEATURE_ICON.blueprint,
        description: factoryOptionDescription(item, active === item),
        disabled: Boolean(item.error)
      })
    }
    if (error) options.push({ value: 'error', label: 'Factories unavailable', description: error, disabled: true })
  }
  const value = enabled || (session && selection === 'chat') ? selection : 'auto'
  const picker = session || options.length > 1 ? (
    <span className="flex min-w-0 max-w-44 shrink items-center">
      <MenuSelect label={session ? 'Message mode' : 'Task workflow'} ghost
        title={session ? 'For this message only' : undefined}
        value={value} options={options} onChange={select} disabled={disabled}
        placeholder="Factory unavailable"
        className={session && value !== 'auto' ? 'max-w-[calc(100%-1.5rem)] rounded-ui-md border-transparent font-sans! text-[13px]!' : 'rounded-ui-md font-sans! text-[13px]! border-transparent text-dim hover:border-transparent hover:text-fg'} />
      {session && value !== 'auto' && <button type="button" title="Reset to Auto" aria-label="Reset to Auto"
        className="size-6 shrink-0 rounded-ui-md text-dim hover:bg-hover hover:text-fg" disabled={disabled} onClick={() => select('auto')}>×</button>}
    </span>
  ) : null
  return {
    picker,
    input: composerModeInput(value, session),
    direct: composerModeInput(value, false),
    reset: () => select('auto')
  }
}

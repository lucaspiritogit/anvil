import { useEffect, useState } from 'react'
import type { FactoryLibrary, SessionRouting } from '@anvil/protocol/factories'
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

export function useComposerMode({ session, enabled, disabled, child = false }: {
  session: boolean
  enabled: boolean
  disabled: boolean
  child?: boolean
}) {
  const workspaceId = useStore(state => state.activeWorkspaceId)
  const libraryOpen = useStore(state => state.factoriesOpen)
  const [selection, select] = useState('auto')
  const [library, setLibrary] = useState<FactoryLibrary>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    select('auto')
  }, [workspaceId, session])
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
    window.anvil.factories.list(workspaceId).then(result => {
      if (current) setLibrary(result)
    }, failure => {
      if (!current) return
      setLibrary(undefined)
      setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { current = false }
  }, [workspaceId, enabled, libraryOpen])

  const active = library?.items.find(item => item.id === library.active)
  const delegation = active && !active.error ? `Use ${active.name} for delegated work.` : 'Delegate work when needed.'
  const options: MenuSelectOption[] = session ? [
    { value: 'auto', label: 'Auto', description: `Discuss or act. ${delegation}` },
    { value: 'chat', label: 'Chat', description: 'Discuss and investigate without starting tasks.' }
  ] : [
    { value: 'auto', label: child ? 'Default' : 'Single agent', description: child && active ? `Use ${active.name}.` : 'Run a task without a factory.' }
  ]
  if (enabled) {
    for (const item of library?.items ?? []) {
      options.push({
        value: `factory:${item.id}`,
        label: item.name,
        icon: 'p-tool',
        description: item.error || `Factory · ${item.stages} ${item.stages === 1 ? 'stage' : 'stages'}${active === item ? ' · workspace default' : ''}`,
        disabled: Boolean(item.error)
      })
    }
    if (error) options.push({ value: 'error', label: 'Factories unavailable', description: error, disabled: true })
  }
  const value = enabled || (session && selection === 'chat') ? selection : 'auto'
  const picker = session || options.length > 1 ? (
    <span className="flex min-w-0 max-w-44 shrink">
      <MenuSelect label={session ? 'Message mode' : 'Task workflow'} ghost
        value={value} options={options} onChange={select} disabled={disabled}
        placeholder="Factory unavailable"
        className="rounded-ui-md border-transparent text-dim hover:border-transparent hover:text-fg" />
    </span>
  ) : null
  return {
    picker,
    input: composerModeInput(value, session),
    direct: composerModeInput(value, false),
    reset: () => select('auto')
  }
}

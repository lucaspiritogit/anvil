import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import type { DesignLibrary } from '@anvil/protocol/design'
import { useStore } from '../../state/store'
import { cn } from '../../ui'

type Tab = 'tokens' | 'components'

export function DesignLibraryPanel(): JSX.Element | null {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const [library, setLibrary] = useState<DesignLibrary | null>(null)
  const [tab, setTab] = useState<Tab>('tokens')

  useEffect(() => {
    setLibrary(null)
    if (!workspaceId || !designId) return
    let current = true
    const load = (): void => {
      window.anvil.designs.library(workspaceId, designId).then((value) => { if (current) setLibrary(value) }, () => {})
    }
    load()
    const off = window.anvil.designs.onChanged((change) => {
      if (change.designId === designId && change.paths.some((path) => path === 'tokens.json' || path.startsWith('components/'))) load()
    })
    return () => {
      current = false
      off()
    }
  }, [workspaceId, designId])

  if (!designId) return null
  const tokens = Object.entries(library?.tokens.tokens ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const themes = Object.keys(library?.tokens.themes ?? {})
  return (
    <section aria-label="Design library" className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" className="flex shrink-0 gap-3 px-4 pt-2 pb-1 font-mono text-[10px] tracking-[0.12em] uppercase">
        {(['tokens', 'components'] as const).map((name) => (
          <button key={name} role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
            className={cn('focus-visible:outline focus-visible:outline-accent', tab === name ? 'text-fg' : 'text-faint hover:text-dim')}>
            {name} {library && <span className="text-faint">{name === 'tokens' ? tokens.length : library.components.length}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="min-h-0 overflow-y-auto pb-2 font-mono text-[11px]">
        {!library && <p className="px-4 py-1 text-faint">loading…</p>}
        {library && tab === 'tokens' && (tokens.length ? <>
          {themes.length > 0 && <p className="px-4 py-1 text-faint">themes: {themes.join(', ')}</p>}
          <ul>
            {tokens.map(([name, token]) => (
              <li key={name} title={token.description ?? `${token.type}: ${token.value}`} className="flex h-6 items-center gap-2 px-4 text-dim">
                <span aria-hidden="true" className="size-3 shrink-0 border border-line-strong"
                  style={token.type === 'color' && !token.value.startsWith('{') ? { background: token.value } : undefined} />
                <span className="min-w-0 flex-1 truncate text-fg">--{name}</span>
                <span className="max-w-[45%] truncate text-faint">{token.value}</span>
              </li>
            ))}
          </ul>
        </> : <p className="px-4 py-1 text-faint">no tokens yet · the agent adds them as it designs</p>)}
        {library && tab === 'components' && (library.components.length ? (
          <ul>
            {library.components.map((component) => (
              <li key={component.name} className="px-4 py-1 text-dim">
                <span className="text-fg">{component.name}</span>
                {component.slots.length > 0 && <span className="text-faint"> · slots: {component.slots.join(', ')}</span>}
                {component.description && <p className="truncate text-faint">{component.description}</p>}
              </li>
            ))}
          </ul>
        ) : <p className="px-4 py-1 text-faint">no components yet</p>)}
      </div>
    </section>
  )
}

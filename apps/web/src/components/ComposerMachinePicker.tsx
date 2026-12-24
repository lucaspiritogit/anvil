import { useMachines, useMachineNames } from '../hooks/use-machine-names'
import { useUnreachableMachines } from '../hooks/use-unreachable-machines'
import { useEffect, useRef, useState, type JSX, type RefObject } from 'react'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'
import { serverAddress } from '@anvil/protocol/server-address'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { cn } from '../ui'
import { PickerDialog } from './PickerDialog'

const STORAGE_KEY = 'anvil.composer-machine'

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function useComposerMachine(): [string | null, (machineId: string | null) => void] {
  const machines = useMachines()
  const [stored, setStored] = useState<string | null>(() => {
    try { return localStorage.getItem(STORAGE_KEY) } catch { return null }
  })
  const choose = (machineId: string | null): void => {
    setStored(machineId)
    try {
      if (machineId) localStorage.setItem(STORAGE_KEY, machineId)
      else localStorage.removeItem(STORAGE_KEY)
    } catch {}
  }
  const value = stored && machines.some((machine) => machine.id === stored) ? stored : null
  return [value, choose]
}

export function ComposerMachinePicker({ value, onChange, disabled = false, separator = true, className }: {
  value: string | null
  onChange: (machineId: string | null) => void
  disabled?: boolean
  separator?: boolean
  className?: string
}): JSX.Element {
  const api = window.anvil.machines
  const { machines, home, homeLabel } = useMachineNames()
  const { homeUnreachable, isUnreachable } = useUnreachableMachines(machines, home)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)

  const selected = machines.find((machine) => machine.id === value)
  const label = selected?.label ?? homeLabel
  const offline = selected ? isUnreachable(selected.id) : homeUnreachable
  const location = selected ? (selected.local ? 'This computer' : `Remote server ${label}`) : home ? `Home server ${label}` : 'This computer'
  const description = offline ? `${location}, not reachable` : location
  const title = offline ? `${label} is not reachable` : `New sessions run on ${label}`

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Machine"
        aria-description={description}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
        className={cn('inline-flex min-w-0 max-w-56 items-center gap-1.5 px-2 py-1.5 font-mono text-[13px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-wait disabled:opacity-45', className, offline && 'text-faint')}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Icon icon={FEATURE_ICON.machine} size={15} className={cn('shrink-0', !offline && (selected ? !selected.local : home) && 'text-accent')} aria-hidden="true" />
        <span className="truncate">{label}</span>
        <Icon icon="chevron-down" size={12} className="shrink-0" aria-hidden="true" />
      </button>
      {separator && <span aria-hidden="true" className="text-sm text-faint">/</span>}
      {open && <MachinePickerDialog
        anchorRef={triggerRef}
        machines={machines}
        home={home}
        homeLabel={homeLabel}
        homeUnreachable={homeUnreachable}
        isUnreachable={isUnreachable}
        value={selected?.id ?? null}
        add={api?.add}
        onChange={onChange}
        onClose={() => setOpen(false)}
      />}
    </>
  )
}

function MachinePickerDialog({ anchorRef, machines, home, homeLabel, homeUnreachable, isUnreachable, value, add, onChange, onClose }: {
  anchorRef: RefObject<HTMLButtonElement | null>
  machines: DesktopMachine[]
  home: string | null
  homeLabel: string
  homeUnreachable: boolean
  isUnreachable: (id: string) => boolean
  value: string | null
  add?: (url: string) => Promise<DesktopMachine[]>
  onChange: (machineId: string | null) => void
  onClose: () => void
}): JSX.Element {
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const urlRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (adding) urlRef.current?.focus() }, [adding])

  const choose = (machineId: string | null): void => {
    onChange(machineId)
    onClose()
  }

  const submit = async (): Promise<void> => {
    if (pending || !add) return
    let normalized: string
    try {
      normalized = serverAddress(url.trim())
    } catch (problem) {
      setError(failure(problem, 'Enter a valid Anvil server URL.'))
      return
    }
    setPending(true)
    setError('')
    try {
      const next = await add(normalized)
      const machine = next.find((entry) => entry.url === normalized)
      if (machine) choose(machine.id)
    } catch (problem) {
      setError(failure(problem, 'Could not reach the Anvil server.'))
    } finally {
      setPending(false)
    }
  }

  const row = (key: string, selected: boolean, icon: 'pc-case' | 'server', title: string, detail: string, machineId: string | null, offline = false): JSX.Element => (
    <li key={key}>
      <button
        type="button"
        aria-pressed={selected}
        disabled={pending || offline}
        className={cn('flex w-full items-center gap-3 px-3 py-2 text-left enabled:hover:bg-hover focus-visible:bg-hover focus-visible:outline-none', offline ? 'cursor-not-allowed' : 'disabled:cursor-wait', selected && 'row-selected')}
        onClick={() => choose(machineId)}
      >
        <span className={cn('grid size-7 shrink-0 place-items-center border', offline ? 'border-line text-faint' : selected ? 'border-accent text-accent' : 'border-line-strong text-dim')}>
          <Icon icon={icon} size={15} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[13px]', offline ? 'text-faint' : 'text-fg')}>{title}</span>
          <span className={cn('block truncate font-mono text-[11px]', offline ? 'text-faint' : 'text-dim')}>{offline ? `${detail} · Not reachable` : detail}</span>
        </span>
        {selected && <Icon icon="check" size={14} className={cn('shrink-0', offline ? 'text-faint' : 'text-accent')} aria-hidden="true" />}
      </button>
    </li>
  )

  return (
    <PickerDialog anchorRef={anchorRef} label="Choose machine" onClose={onClose}>
      <div className="flex h-full flex-col">
        <header className="border-b border-line px-3 py-2.5">
          <h2 className="text-[13px] font-medium text-soft">Machine</h2>
          <p className="mt-0.5 text-xs text-faint">Where the next session runs. Your other tasks stay where they are.</p>
        </header>
        <ul aria-label="Machines" className="min-h-0 flex-1 overflow-y-auto py-1">
          {home
            ? row('home', value === null, 'server', homeLabel, 'Home server this window uses', null, homeUnreachable)
            : row('local', value === null, 'pc-case', homeLabel, 'This computer', null)}
          {machines.map((machine) => row(machine.id, value === machine.id, machine.local ? 'pc-case' : 'server', machine.label, machine.local ? 'This computer' : 'Remote server', machine.id, isUnreachable(machine.id)))}
        </ul>
        <div className="border-t border-line p-2">
          {!add ? (
            <p className="px-1.5 py-1 text-xs text-faint">To run sessions on other servers, use the Anvil desktop app.</p>
          ) : adding ? (
            <div role="group" aria-label="Add remote server" className="flex items-center gap-1.5">
              <input
                ref={urlRef}
                aria-label="Remote server URL"
                type="url"
                inputMode="url"
                spellCheck={false}
                placeholder="https://anvil.example.com"
                value={url}
                disabled={pending}
                className="h-8 min-w-0 flex-1 border border-line-strong bg-canvas px-2 font-mono text-xs text-fg placeholder:text-faint focus:border-accent focus:outline-none"
                onChange={(event) => { setUrl(event.target.value); setError('') }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void submit()
                  }
                }}
              />
              <button
                type="button"
                disabled={pending || url.trim().length === 0}
                onClick={() => { void submit() }}
                className="h-8 shrink-0 bg-accent px-2.5 text-xs font-semibold text-canvas enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:bg-overlay disabled:text-faint"
              >
                Add
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={pending}
              className="flex h-8 w-full items-center gap-2 px-1.5 text-left text-[13px] text-dim hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => { setAdding(true); setError('') }}
            >
              <span className="grid size-4 place-items-center bg-accent text-canvas"><Icon icon="plus" size={12} aria-hidden="true" /></span>
              Add remote server
            </button>
          )}
          {pending && <p role="status" className="mt-2 px-1.5 text-xs text-dim">Verifying the server…</p>}
          {error && <p role="alert" className="mt-2 px-1.5 text-xs text-danger">{error}</p>}
        </div>
      </div>
    </PickerDialog>
  )
}

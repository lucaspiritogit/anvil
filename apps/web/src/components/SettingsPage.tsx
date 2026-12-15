import { WorkspaceAgentAccounts } from './WorkspaceAgentAccounts'
import { version } from '../../package.json'
import type { JSX } from 'react'
import { Icon } from '../icons'
import { SETTINGS_SECTIONS } from '../settings-sections'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ComposerModelPicker } from './ComposerModelPicker'
import { OverviewBackgroundPicker, type OverviewAppearance } from './OverviewBackgroundPicker'
import { GitHubSettings } from './GitHubSettings'
import { Select } from './Select'
import { asciiBar } from './AsciiMeter'
import { OptionCards, SettingRow, SettingsPanel, ToggleRow } from './settings-controls'
import { acceleratorFromEvent, IS_MAC } from '../keys'
import { autosave, retryAutosave, useSettingsAutosave } from '../state/settings-autosave'
import { useStore } from '../state/store'
import { useProjectBranchList } from '../state/ship-target'
import { temporaryTaskBranchPrefix } from '@anvil/protocol/task-branch'
import { useComposerPreferences } from '../state/composer-preferences'
import { useUpdatePreferences } from '../state/update-preferences'
import { buildInfo } from '../build-info'
import { checkForUpdatesNow, installDesktopUpdate, type ManualUpdateCheckResult } from './UpdateNotifier'
import { desktopUpdatesActive, desktopUpdatesCoverServer, useDesktopUpdate } from '../hooks/use-desktop-update'
import { btn, cn, field } from '../ui'
import { DEFAULT_KEYBINDINGS, formatAccelerator, SHORTCUTS } from '@anvil/protocol/keybindings'
import type { Keybindings, ShortcutDefinition } from '@anvil/protocol/keybindings'
import { DEFAULT_FONT_SIZE, MIN_FONT_SIZE, MAX_FONT_SIZE, normalizeFontSize } from '@anvil/protocol/appearance'
import { DEFAULT_EMBEDDING_MODEL, DEFAULT_OLLAMA_BASE_URL } from '@anvil/protocol/memory-settings'
import { DEFAULT_DIFF_THEMES, DIFF_THEME_NAMES, type DiffThemes } from '@anvil/protocol/diff-themes'
import { serverAddress, type ServerTarget } from '@anvil/protocol/server-address'
import type { DesktopServerConnectionState } from '@anvil/protocol/desktop-requests'
import type { DesktopUpdateState } from '@anvil/protocol/desktop-updates'
import type { ConnectionsStatus, Settings } from '@anvil/protocol/types'
import { DEFAULT_CREW_DEFAULTS, type CrewDefaults } from '@anvil/protocol/crews'
import { WorkflowLibrary } from './WorkflowLibrary'

const DiffThemePreview = lazy(async () => ({
  default: (await import('./DiffThemePreview')).DiffThemePreview
}))

function desktopUpdateText(state: DesktopUpdateState): string {
  switch (state.status) {
    case 'checking': return 'Checking for updates…'
    case 'downloading': return `Downloading Anvil ${state.version ?? ''}${state.progress !== null ? ` (${Math.round(state.progress)}%)` : ''}…`
    case 'downloaded': return `Anvil ${state.version ?? ''} is ready. Restart to finish updating.`
    case 'up-to-date': return `Anvil ${state.currentVersion} is the latest version.`
    case 'error': return `Could not update: ${state.error ?? 'unknown error'}`
    default: return `Version ${state.currentVersion}. Updates download in the background.`
  }
}

function DesktopUpdateRow({ state }: { state: DesktopUpdateState }): JSX.Element {
  const busy = state.status === 'checking' || state.status === 'downloading'
  const checkNow = (): void => {
    void window.anvil.desktopUpdates?.check().catch((error: unknown) => console.warn('Could not check for Anvil updates:', error))
  }
  return (
    <SettingRow
      title="Desktop app"
      description={<span role="status" className={state.status === 'error' ? 'text-danger-text' : undefined}>{desktopUpdateText(state)}</span>}
    >
      {state.status === 'downloaded'
        ? <button type="button" className={btn.ghost} onClick={installDesktopUpdate}>Restart to update</button>
        : <button type="button" className={btn.ghost} disabled={busy} onClick={checkNow}>{busy ? 'Checking…' : 'Check now'}</button>}
    </SettingRow>
  )
}

function UpdateSettings(): JSX.Element {
  const checksEnabled = useUpdatePreferences((s) => s.checksEnabled)
  const setChecksEnabled = useUpdatePreferences((s) => s.setChecksEnabled)
  const desktop = useDesktopUpdate()
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<ManualUpdateCheckResult | null>(null)
  const available = !import.meta.env.DEV
  const desktopActive = desktopUpdatesActive(desktop)
  const remote = window.anvil.desktopUpdates?.managesServer() === false
  const showServerCheck = !desktopUpdatesCoverServer(desktop)
  const checkNow = (): void => {
    setChecking(true)
    setResult(null)
    void checkForUpdatesNow()
      .then(setResult, (error: unknown) => setResult({ kind: 'error', message: errorMessage(error, 'Could not check for updates.') }))
      .finally(() => setChecking(false))
  }
  const resultText = result?.kind === 'update-available'
    ? `Anvil ${result.version} is available.`
    : result?.kind === 'up-to-date' ? 'You are on the latest version.'
    : result?.kind === 'unavailable' ? 'Update checks are not available for this build.'
    : result?.kind === 'error' ? `Could not check for updates: ${result.message}` : null
  const source = 'new Anvil releases'
  return (
    <SettingsPanel title="Updates" aside={<span className="font-mono">{buildInfo.releaseBuild ? `v${buildInfo.version}` : `v${buildInfo.version} · build ${buildInfo.shortSha}`}</span>}>
      <ToggleRow
        title="Automatic update checks"
        description={desktopActive ? 'Download Anvil updates automatically and notify me when they are ready.' : `Notify me about ${source}.`}
        checked={checksEnabled}
        disabled={!available && !desktopActive}
        onChange={setChecksEnabled}
      />
      {desktopActive && <DesktopUpdateRow state={desktop} />}
      {showServerCheck && (
        <SettingRow
          title={remote ? 'Check server for updates' : 'Check for updates'}
          description={resultText
            ? <span role="status" className={result?.kind === 'error' ? 'text-danger-text' : undefined}>{resultText}</span>
            : available ? `Check for ${source} now and show the update notification if one is available.` : 'Update checks are not available for this build.'}
        >
          <button type="button" className={btn.ghost} disabled={!available || checking} onClick={checkNow}>
            {checking ? 'Checking…' : 'Check now'}
          </button>
        </SettingRow>
      )}
    </SettingsPanel>
  )
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function DesktopServerConnectionSettings(): JSX.Element | null {
  const serverConnection = window.anvil.serverConnection
  const [connection, setConnection] = useState<DesktopServerConnectionState | null>(null)
  const [mode, setMode] = useState<ServerTarget['mode']>('local')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [pending, setPending] = useState(false)
  const [requestError, setRequestError] = useState('')
  const [reconnecting, setReconnecting] = useState(false)
  const requestInFlight = useRef(false)

  useEffect(() => {
    if (!serverConnection) return
    let active = true
    void serverConnection.get().then((state) => {
      if (!active) return
      setConnection(state)
      setMode(state.target.mode)
      if (state.target.mode === 'remote') setRemoteUrl(state.target.url)
    }).catch((error) => {
      if (active) setRequestError(errorMessage(error, 'Could not load the desktop server target.'))
    })
    return () => { active = false }
  }, [serverConnection])

  if (!serverConnection) return null

  const apply = async (target: ServerTarget): Promise<void> => {
    if (requestInFlight.current) return
    let normalized = target
    if (target.mode === 'remote') {
      try {
        normalized = { mode: 'remote', url: serverAddress(target.url.trim()) }
      } catch (error) {
        setRequestError(errorMessage(error, 'Enter a valid Anvil server URL.'))
        return
      }
    }
    requestInFlight.current = true
    setPending(true)
    setReconnecting(false)
    setRequestError('')
    try {
      const next = await serverConnection.set(normalized)
      setConnection(next)
      setMode(next.target.mode)
      if (next.target.mode === 'remote') setRemoteUrl(next.target.url)
      setReconnecting(true)
    } catch (error) {
      setRequestError(errorMessage(error, 'Could not connect to the Anvil server.'))
    } finally {
      requestInFlight.current = false
      setPending(false)
    }
  }

  return (
    <section aria-labelledby="desktop-server-target" className="mb-6 border border-line bg-raised">
      <h3 id="desktop-server-target" className="border-b border-line px-4 py-2.5 font-mono text-[11px] font-medium tracking-[0.12em] uppercase text-dim">Connect to remote server</h3>
      <div className="px-4 pt-3.5">
      <p className="mb-4 text-xs text-dim">Choose the server used by this Electron client. Applying a change verifies the server, and saves the choice for future launches. Anvil switches over without reloading the window.</p>

      <div className="mb-1 border border-line-strong bg-canvas p-3 text-xs">
        <span className="block font-mono text-[10px] tracking-[0.12em] text-dim uppercase">Active client target</span>
        {connection
          ? <><strong className="mt-1 block">{connection.target.mode === 'local' ? 'Built-in local server' : 'Remote server'}</strong><code className="mt-1 block break-all text-dim">{connection.url}</code></>
          : <span role="status" className="mt-1 block text-dim">Loading desktop server target…</span>}
      </div>

      </div>
      <OptionCards
        ariaLabel="Electron server target"
        name="electron-server-target"
        value={mode}
        disabled={!connection || pending}
        onChange={(value) => {
          setMode(value as ServerTarget['mode'])
          setRequestError('')
          setReconnecting(false)
        }}
        options={[
          { value: 'local', label: 'Built-in local server', description: 'Run and connect to the Anvil server on this computer.' },
          { value: 'remote', label: 'Remote server', description: 'Connect this desktop client to another Anvil HTTP or HTTPS server.' }
        ]}
      />

      <div className="px-4 pb-3.5">
      {mode === 'remote' ? (
        <form noValidate onSubmit={(event) => { event.preventDefault(); void apply({ mode: 'remote', url: remoteUrl }) }}>
          <label className={field.wrap}>
            <span className={field.label}>Remote Anvil URL</span>
            <input
              aria-label="Remote Anvil URL"
              className={field.sized}
              type="url"
              inputMode="url"
              placeholder="https://anvil.example.com"
              value={remoteUrl}
              disabled={pending}
              spellCheck={false}
              onChange={(event) => {
                setRemoteUrl(event.target.value)
                setRequestError('')
                setReconnecting(false)
              }}
            />
            <small className={field.hint}>Enter the HTTP or HTTPS base address without a path, query, fragment, or credentials.</small>
          </label>
          <button className={btn.primary} type="submit" disabled={!connection || pending || remoteUrl.trim().length === 0}>
            {pending ? 'Connecting…' : 'Connect'}
          </button>
        </form>
      ) : (
        <button className={btn.primary} type="button" disabled={!connection || pending || connection.target.mode === 'local'} onClick={() => { void apply({ mode: 'local' }) }}>
          {pending ? 'Connecting…' : 'Use built-in local server'}
        </button>
      )}

      {pending && <p role="status" className="mt-3 text-xs text-dim">Verifying the server before reconnecting…</p>}
      {reconnecting && <p role="status" className="mt-3 text-xs text-ok">Server ready. Anvil is now using it.</p>}
      {requestError && <p role="alert" className="mt-3 text-xs text-danger">{requestError}</p>}
      </div>
    </section>
  )
}

function ConnectionsSettings({ workspaceId }: { workspaceId: string | null }): JSX.Element {
  const [status, setStatus] = useState<ConnectionsStatus | null>(null)
  const [password, setPassword] = useState('')
  const [passwordPurpose, setPasswordPurpose] = useState<'lan' | 'replace' | null>(null)
  const [requestError, setRequestError] = useState('')
  const savedTailscalePort = useStore((s) => s.settings?.tailscaleHttpsPort ?? 443)
  const [tailscalePort, setTailscalePort] = useState(savedTailscalePort)
  const [tailscalePortDraft, setTailscalePortDraft] = useState(String(savedTailscalePort))
  const statusRevision = useRef(0)
  const requestInFlight = useRef(false)

  useEffect(() => {
    setTailscalePort(savedTailscalePort)
    setTailscalePortDraft(String(savedTailscalePort))
  }, [savedTailscalePort, workspaceId])

  useEffect(() => {
    let active = true
    setStatus(null)
    setPassword('')
    setPasswordPurpose(null)
    setRequestError('')
    if (!workspaceId) return
    statusRevision.current += 1
    const unsubscribe = window.anvil.connections.onChanged((change) => {
      if (active && change.workspaceId === workspaceId) {
        statusRevision.current += 1
        setStatus(change.status)
        setRequestError('')
      }
    })
    // Rebinding disconnects SSE, so the final connection status can be missed.
    const unsubscribeReady = window.anvil.app.onReady(() => {
      const revision = ++statusRevision.current
      void window.anvil.connections.status(workspaceId).then((next) => {
        if (active && revision === statusRevision.current) {
          setStatus(next)
          setRequestError('')
        }
      }).catch((error) => {
        if (active && revision === statusRevision.current) {
          setRequestError(errorMessage(error, 'Could not load connection settings.'))
        }
      })
    })
    return () => {
      active = false
      statusRevision.current += 1
      unsubscribe()
      unsubscribeReady()
    }
  }, [workspaceId])

  useEffect(() => {
    if (!workspaceId || !status?.pending) return
    let active = true
    let refreshing = false
    const timer = setInterval(() => {
      if (refreshing || requestInFlight.current) return
      refreshing = true
      const revision = statusRevision.current
      void window.anvil.connections.status(workspaceId).then((next) => {
        if (active && revision === statusRevision.current) {
          statusRevision.current += 1
          setStatus(next)
          setRequestError('')
        }
      }).catch((error) => {
        if (active && revision === statusRevision.current) {
          setRequestError(errorMessage(error, 'Could not refresh connection settings.'))
        }
      }).finally(() => { refreshing = false })
    }, 2_000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [workspaceId, status?.pending])

  const configure = async (allowOtherDevices: boolean, nextPassword?: string, tailscaleHttps?: boolean, tailscaleHttpsPort?: number): Promise<void> => {
    if (!workspaceId || !status || requestInFlight.current) return
    requestInFlight.current = true
    const revision = ++statusRevision.current
    const previous = status
    setRequestError('')
    setStatus({ ...status, pending: true, error: undefined })
    try {
      const next = await window.anvil.connections.configure({
        workspaceId,
        allowOtherDevices,
        ...(tailscaleHttps !== undefined ? { tailscaleHttps } : {}),
        ...(tailscaleHttpsPort !== undefined ? { tailscaleHttpsPort } : {}),
        ...(nextPassword !== undefined ? { password: nextPassword } : {})
      })
      // A completion event can arrive before the configure response.
      if (revision === statusRevision.current) setStatus(next)
      if (nextPassword !== undefined) setPasswordPurpose(null)
    } catch (error) {
      if (revision === statusRevision.current) {
        setStatus({ ...previous, pending: false })
        setRequestError(errorMessage(error, 'Could not change connection settings.'))
      }
    } finally {
      requestInFlight.current = false
      if (nextPassword !== undefined) setPassword('')
    }
  }

  const submitPassword = (): void => {
    if (!password) {
      setRequestError('Enter a password before continuing.')
      return
    }
    if (!status) return
    void configure(
      passwordPurpose === 'lan' ? true : status.allowOtherDevices,
      password,
      status.tailscaleHttps
    )
  }

  const submitTailscalePort = (): void => {
    const port = Number(tailscalePortDraft)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setRequestError('Enter a Tailscale HTTPS port from 1 to 65535.')
      return
    }
    if (!status) return
    setTailscalePort(port)
    void configure(status.allowOtherDevices, undefined, status.tailscaleHttps, port)
  }

  const pending = status?.pending ?? false
  const showPasswordForm = status !== null && !status.headlessAccess && (!status.passwordConfigured || passwordPurpose !== null)
  return (
    <div>
      <DesktopServerConnectionSettings />
      <section aria-labelledby="server-access-settings" className="mb-6 border border-line bg-raised">
      <h3 id="server-access-settings" className="border-b border-line px-4 py-2.5 font-mono text-[11px] font-medium tracking-[0.12em] uppercase text-dim">Server access</h3>
      <p className="border-b border-line px-4 py-3 text-xs text-dim">Configure how other devices can reach the server currently shown above.</p>
      <div className="divide-y divide-line">
      <ToggleRow
        title="Allow other devices"
        description={<>Make Anvil available over HTTP on port 4780 to devices on this local network. Remote requests require the username <code>anvil</code> and your password.</>}
        checked={status?.allowOtherDevices ?? false}
        disabled={!status || Boolean(status.headlessAccess) || pending}
        onChange={(checked) => {
          if (checked && !status?.passwordConfigured) {
            setPasswordPurpose('lan')
            setRequestError('')
          } else {
            void configure(checked)
          }
        }}
      >
        <small className="mt-2 block text-xs text-warn">Trusted LAN only. Credentials and activity are not encrypted. Use Tailscale HTTPS on shared or remote networks.</small>
      </ToggleRow>

      <ToggleRow
        title="Tailscale HTTPS"
        description="Anyone allowed to reach this server through Tailscale has full access to Anvil without a server password."
        checked={status?.tailscaleHttps ?? false}
        disabled={!status || Boolean(status.headlessAccess) || pending}
        onChange={(checked) => void configure(status?.allowOtherDevices ?? false, undefined, checked)}
      >
        {status?.headlessAccess && <small className="mt-2 block text-xs text-dim">Connection access is managed by the server startup command.</small>}
      </ToggleRow>
      </div>
      <div className="border-t border-line px-4 py-3.5 empty:hidden">
      {status && !status.headlessAccess && (
        <form className="mb-3 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); submitTailscalePort() }}>
          <label className="block">
            <span className={field.label}>Tailscale HTTPS port</span>
            <input
              aria-label="Tailscale HTTPS port"
              className={cn(field.sized, 'w-28')}
              type="number"
              min={1}
              max={65535}
              value={tailscalePortDraft}
              disabled={pending}
              onChange={(event) => setTailscalePortDraft(event.target.value)}
            />
          </label>
          <button type="submit" className={btn.ghost} disabled={pending || tailscalePortDraft === String(tailscalePort)}>Apply</button>
        </form>
      )}
      {status?.tailscalePort !== undefined && status.tailscalePort !== tailscalePort && (
        <small className="mb-3 block text-xs text-warn">Port {tailscalePort} is used by another application, so Anvil is using port {status.tailscalePort}.</small>
      )}
      {status?.tailscaleUrl && (
        <label className={field.wrap}>
          <span className={field.label}>Tailscale HTTPS address</span>
          <input className={field.sized} readOnly value={status.tailscaleUrl} onFocus={(event) => event.target.select()} />
          <small className={field.hint}>Open this address on your phone while connected to Tailscale.</small>
        </label>
      )}

      {!status && !requestError && <p role="status" className="text-xs text-dim">Loading connection settings…</p>}
      {status && !status.headlessAccess && <div className="flex items-center justify-between gap-3 text-xs text-dim">
        <p>{status.passwordConfigured ? 'A server password is configured.' : 'Set a server password before enabling LAN access.'}</p>
        {status.passwordConfigured && passwordPurpose === null && (
          <button className={cn(btn.ghost, 'flex-none')} disabled={pending} onClick={() => {
            setPassword('')
            setPasswordPurpose('replace')
            setRequestError('')
          }}>Replace password</button>
        )}
      </div>}

      {showPasswordForm && (
        <form className="mt-5 border-t border-line pt-5" onSubmit={(event) => { event.preventDefault(); submitPassword() }}>
          <label className={field.wrap}>
            <span className={field.label}>{status.passwordConfigured ? 'New server password' : 'Server password'}</span>
            <input
              aria-label={status.passwordConfigured ? 'New server password' : 'Server password'}
              className={field.sized}
              type="password"
              autoComplete="new-password"
              value={password}
              disabled={pending}
              onChange={(event) => setPassword(event.target.value)}
            />
            <small className={field.hint}>Stored only as an Argon2id hash. Anvil never saves the plaintext password.</small>
          </label>
          <div className="flex items-center gap-3">
            <button className={btn.primary} type="submit" disabled={pending || password.length === 0}>
              {status.passwordConfigured
                ? 'Save new password'
                : passwordPurpose === 'lan'
                  ? 'Set password and enable LAN'
                  : 'Set server password'}
            </button>
            {status.passwordConfigured && <button className={btn.ghost} type="button" disabled={pending} onClick={() => {
              setPassword('')
              setPasswordPurpose(null)
              setRequestError('')
            }}>Cancel</button>}
          </div>
        </form>
      )}

      {status?.tailscaleSetupUrl && (
        <label className={field.wrap}>
          <span className={field.label}>Tailscale setup link</span>
          <input className={field.sized} readOnly value={status.tailscaleSetupUrl} onFocus={(event) => event.target.select()} />
          <small className={field.hint}>Open this link in your browser to approve HTTPS, then enable Tailscale HTTPS again.</small>
        </label>
      )}
      {pending && <p role="status" className="mt-4 text-xs text-dim">Changing connection access…</p>}
      {(requestError || status?.error) && <p role="alert" className="mt-4 text-xs text-danger">{requestError || status?.error}</p>}
      </div>
      </section>
    </div>
  )
}

/** Click, then press the chord you want. Escape leaves the binding alone. */
function ShortcutField({
  shortcut,
  accelerator,
  onChange
}: {
  shortcut: ShortcutDefinition
  accelerator: string
  onChange: (accelerator: string) => void
}): JSX.Element {
  const [capturing, setCapturing] = useState(false)
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <strong className="text-sm font-medium">{shortcut.label}</strong>
        <small className="text-xs text-dim">{shortcut.hint}</small>
      </span>
      {accelerator !== shortcut.defaultAccelerator && (
        <button className={btn.text} onClick={() => onChange(shortcut.defaultAccelerator)}>
          Reset
        </button>
      )}
      <button
        className={cn(
          'h-[30px] min-w-[92px] flex-none border border-b-2 px-2.5 font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          capturing ? 'border-accent bg-ember-950 text-ember-400' : 'border-line-strong bg-canvas text-fg hover:border-dim'
        )}
        onClick={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={(event) => {
          if (!capturing || event.repeat) return
          // Swallowed so the chord being recorded does not also trigger the
          // shortcut it is bound to.
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') {
            setCapturing(false)
            return
          }
          const next = acceleratorFromEvent(event.nativeEvent)
          if (!next) return
          onChange(next)
          setCapturing(false)
        }}
      >
        {capturing ? 'Press keys…' : formatAccelerator(accelerator, IS_MAC)}
      </button>
    </div>
  )
}

function ShipBranchRow({ projectId, value, onChange }: {
  projectId: string
  value: string
  onChange: (value: string) => void
}): JSX.Element {
  const branches = useProjectBranchList(projectId)
  const remotePrefix = 'refs/remotes/origin/'
  const names = [...new Set([
    ...(branches?.branches ?? []).map((branch) => branch.name),
    ...(branches?.worktreeBases ?? []).filter((base) => base.remote && base.ref.startsWith(remotePrefix)).map((base) => base.ref.slice(remotePrefix.length))
  ])].filter((name) => !name.startsWith(temporaryTaskBranchPrefix))
  const defaultBranch = branches?.defaultBranch
  return <SettingRow
    title="Ship target branch"
    description="Ship merges every worktree task into this branch and pushes it, whatever branch the project folder has checked out. Open pull request targets it too."
  >
    <label className="block min-w-[200px]">
      <span className="sr-only">Ship target branch</span>
      <Select aria-label="Ship target branch" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{defaultBranch ? `Default branch (${defaultBranch})` : 'Default branch'}</option>
        {value && !names.includes(value) && <option value={value}>{value}{branches ? ' (missing)' : ''}</option>}
        {names.map((name) => <option key={name} value={name}>{name}</option>)}
      </Select>
    </label>
  </SettingRow>
}

function CheckCommandRow({ value, projectName, onSave }: {
  value: string
  projectName: string
  onSave: (value: string) => void
}): JSX.Element {
  return <CommandRow
    title="Check command"
    description={<>Runs in the task's checkout when it is ready to ship, so you can see whether <strong className="font-mono">{projectName}</strong>'s checks pass before shipping. Best of N crews also score attempts with it. Leave empty to skip.</>}
    placeholder="npm run typecheck && npm test"
    value={value}
    onSave={onSave}
  />
}

function CommandRow({ title, description, placeholder, value, onSave, disabled }: {
  title: string
  description: React.ReactNode
  placeholder: string
  value: string
  onSave: (value: string) => void
  disabled?: boolean
}): JSX.Element {
  const [draft, setDraft] = useState(value)
  const save = (): void => {
    if (draft !== value) onSave(draft)
  }
  return <SettingRow title={title} description={description}>
    <input
      aria-label={title}
      className={cn(field.sized, 'w-[min(320px,60vw)] font-mono text-xs')}
      placeholder={placeholder}
      disabled={disabled}
      value={draft}
      maxLength={2_000}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => { if (event.key === 'Enter') save() }}
    />
  </SettingRow>
}

export function SettingsPage(): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const contentRef = useRef<HTMLElement>(null)
  const selectSection = useStore((s) => s.setSettingsSection)
  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const workspaceId = useStore((s) => s.activeWorkspaceId)
  const workspaceName = useStore((s) => s.workspaces.find((workspace) => workspace.id === s.activeWorkspaceId)?.name)
  const section = useStore((s) => s.settingsSection)
  useLayoutEffect(() => {
    contentRef.current?.scrollTo(0, 0)
    dialogRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [section])
  const [memoryEnabled, setMemoryEnabled] = useState(false)
  const [memoryEmbeddingModel, setMemoryEmbeddingModel] = useState(DEFAULT_EMBEDDING_MODEL)
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(DEFAULT_OLLAMA_BASE_URL)
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE)
  const [diffThemes, setDiffThemes] = useState<DiffThemes>(DEFAULT_DIFF_THEMES)
  const [crewDefaults, setCrewDefaults] = useState<CrewDefaults>(DEFAULT_CREW_DEFAULTS)
  const selectProject = useStore((s) => s.setSettingsProject)
  const settings = useStore((s) => s.settings)
  const agents = useStore((s) => s.agents)
  const composer = useComposerPreferences()
  const projects = useStore((s) => s.projects)
  const activeProjectId = useStore((s) => s.settingsProjectId)
  const removeProject = useStore((s) => s.removeProject)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)

  const [chatLinkBrowser, setChatLinkBrowser] = useState(settings?.chatLinkBrowser ?? 'anvil')
  const [autoCompactContext, setAutoCompactContext] = useState(settings?.autoCompactContext ?? true)
  const [contextCompactionThreshold, setContextCompactionThreshold] = useState(settings?.contextCompactionThreshold ?? 75)
  const [keybindings, setKeybindings] = useState<Keybindings>(
    settings?.keybindings ?? DEFAULT_KEYBINDINGS
  )
  const edits = useSettingsAutosave((s) => s.edits)
  const workspaceKey = `workspace:${workspaceId}`
  const relevantEdits = Object.entries(edits).filter(([key]) => key === workspaceKey || projects.some((p) => key === `project:${workspaceId}:${p.id}`))
  const saving = relevantEdits.some(([, edit]) => edit.status === 'pending')
  const failed = relevantEdits.filter(([, edit]) => edit.status === 'error')
  const saved = relevantEdits.length > 0 && !saving && failed.length === 0
  const persist = (patch: Partial<Settings>, draft: Record<string, unknown> = patch): void => {
    if (settings && workspaceId) autosave(workspaceKey, patch, draft)
  }
  const [projectRemovalError, setProjectRemovalError] = useState('')
  const initialSettings = useRef<Partial<Settings> | null>(null)
  const [appearance, setAppearance] = useState<OverviewAppearance>({
    overviewBackgroundMode: 'color', overviewBackgroundColor: '#0c0d10', overviewWallpaperId: null
  })
  useEffect(() => { initialSettings.current = null }, [workspaceId])
  useEffect(() => {
    if (!settings || initialSettings.current) return
    const pending = useSettingsAutosave.getState().edits[`workspace:${workspaceId}`]
    const hydrated = { ...settings, ...(pending?.status !== 'saved' ? pending?.draft : {}) }
    initialSettings.current = hydrated
    setAppearance({ overviewBackgroundMode: hydrated.overviewBackgroundMode,
      overviewBackgroundColor: hydrated.overviewBackgroundColor, overviewWallpaperId: hydrated.overviewWallpaperId })
    setMemoryEnabled(hydrated.memoryEnabled)
    setMemoryEmbeddingModel(hydrated.memoryEmbeddingModel)
    setOllamaBaseUrl(hydrated.ollamaBaseUrl)
    setFontSize(hydrated.fontSize)
    setDiffThemes(hydrated.diffThemes ?? DEFAULT_DIFF_THEMES)
    setCrewDefaults(hydrated.crewDefaults ?? DEFAULT_CREW_DEFAULTS)
    setChatLinkBrowser(hydrated.chatLinkBrowser ?? 'anvil')
    setAutoCompactContext(hydrated.autoCompactContext ?? true)
    setContextCompactionThreshold(hydrated.contextCompactionThreshold ?? 75)
    setKeybindings(hydrated.keybindings)
  }, [settings, workspaceId])

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0]

  const currentSection = SETTINGS_SECTIONS.find((item) => item.id === section)!

  const statusTone = failed.length > 0 ? 'bg-danger-tint text-danger-text' : saving ? 'bg-run-tint text-run-text' : saved ? 'bg-ok-tint text-ok-text' : 'bg-overlay text-dim'

  return (
    <dialog ref={dialogRef} data-testid="settings-page" aria-label="Settings"
      className="m-auto h-[min(760px,calc(100dvh-72px))] max-h-none w-[min(1024px,calc(100vw-80px))] max-w-none overflow-hidden border border-line-strong bg-canvas p-0 text-fg shadow-2xl backdrop:bg-black/65 open:flex open:flex-col max-[760px]:h-[calc(100dvh-24px)] max-[760px]:w-[calc(100vw-24px)]"
      onCancel={(event) => { event.preventDefault(); setSettingsOpen(false) }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) setSettingsOpen(false)
      }}>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-raised px-4">
        <Icon icon="settings" size={16} className="text-accent" />
        <h1 className="font-mono text-sm font-semibold">Settings</h1>
        <kbd aria-hidden="true" className="ml-auto border border-line-strong px-1.5 font-mono text-[10px] text-dim">esc</kbd>
        <button type="button" aria-label="Back to workspace" title="Close settings" onClick={() => setSettingsOpen(false)}
          className="grid size-7 place-items-center text-dim hover:bg-hover hover:text-fg focus-visible:outline-accent">
          <Icon icon="x" size={16} />
        </button>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[204px_minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="flex min-h-0 flex-col overflow-auto border-r border-line py-2 max-[760px]:flex-row max-[760px]:border-b max-[760px]:border-r-0 max-[760px]:py-0">
          {SETTINGS_SECTIONS.map((item) => (
            <button type="button" key={item.id} aria-current={section === item.id ? 'page' : undefined}
              className={cn('flex h-10 shrink-0 items-center gap-2.5 whitespace-nowrap px-4 text-[13px] focus-visible:-outline-offset-2 focus-visible:outline-accent',
                section === item.id ? 'row-selected text-fg' : 'text-dim hover:bg-hover hover:text-fg')}
              onClick={() => selectSection(item.id)}>
              <Icon icon={item.icon} size={16} aria-hidden="true" />
              {item.label}
            </button>
          ))}
        </nav>
      <main ref={contentRef} className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-6 max-[600px]:p-4" aria-labelledby="settings-section-title">
        <div className="mx-auto max-w-[760px]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="min-w-0 break-words font-mono text-[11px] tracking-[0.12em] text-dim uppercase" aria-label="Settings workspace">Workspace: <span className="text-fg normal-case tracking-normal">{workspaceName}</span></p>
            <span className={cn('inline-flex h-[22px] shrink-0 items-center gap-1.5 px-2 font-mono text-[11px]', statusTone)}>
              <span aria-hidden="true">{failed.length > 0 ? '✕' : saving ? '⠿' : saved ? '✓' : '·'}</span>
              <span role="status">{saving ? 'Saving settings…' : saved ? 'Saved' : 'Changes save automatically.'}</span>
            </span>
          </div>
          <h2 id="settings-section-title" className="font-mono text-[22px] font-semibold tracking-[-0.02em]">{currentSection.label}</h2>
          <p className="mb-6 mt-2 text-sm leading-normal text-dim">{currentSection.description}</p>
          {(projectRemovalError || failed.length > 0) && <div aria-live="polite" className="mb-6 min-w-0 space-y-2 break-words border border-danger/40 bg-danger-tint px-4 py-3 text-xs">
            {projectRemovalError && <p role="alert" className="text-danger-text">{projectRemovalError}</p>}
            {failed.length > 0 && <p role="alert" className="text-danger-text">Could not save settings. Your changes are retained. <button className={btn.text} onClick={() => failed.forEach(([key]) => retryAutosave(key))}>Retry</button></p>}
          </div>}
          {!settings && <p role="status" className="mb-4 font-mono text-xs text-dim">Loading settings…</p>}
          {(section === 'general' || section === 'source-control') && projects.length > 0 && (
            <SettingsPanel title="Active project">
              <SettingRow title="Project" description="Project settings below apply to this project.">
                <label className="block min-w-[200px]">
                  <span className="sr-only">Project</span>
                  <Select aria-label="Project" value={activeProject?.id ?? ''} onChange={(event) => selectProject(event.target.value)}>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </Select>
                </label>
              </SettingRow>
            </SettingsPanel>
          )}
          <fieldset className="min-w-0" disabled={!settings}>
            {section === 'providers' && <>
              <SettingsPanel title="Session defaults">
                <SettingRow title={<span id="session-default-title">Default for new sessions</span>} description="Provider and model used when you start a task in this workspace.">
                  <ComposerModelPicker
                    agents={agents}
                    agentId={composer.agentId}
                    selectedModels={composer.modelsByAgent}
                    value={composer.modelsByAgent[composer.agentId] ?? ''}
                    onChange={composer.setSelection}
                  />
                </SettingRow>
                {composer.saveError && <p role="alert" className="px-4 py-2 text-xs text-danger">{composer.saveError}</p>}
              </SettingsPanel>
              <WorkspaceAgentAccounts />
              <SettingsPanel title="Context">
                <ToggleRow
                  title={<span id="session-context-title">Auto-compact task context</span>}
                  description="Compact the model session before resuming when it reaches the threshold."
                  checked={autoCompactContext}
                  onChange={(value) => {
                    setAutoCompactContext(value)
                    persist({ autoCompactContext: value })
                  }}
                />
                <SettingRow
                  title="Context threshold"
                  description={<span className="font-mono">compacts at <span aria-hidden="true" className="tracking-[-0.02em] text-warn">{asciiBar(contextCompactionThreshold / 100, 10)}</span> {contextCompactionThreshold}%</span>}
                  disabled={!autoCompactContext}
                >
                  <label className="inline-flex h-8 w-28 shrink-0 items-center border border-line-strong bg-canvas focus-within:border-accent">
                    <input
                      aria-label="Context threshold (%)"
                      className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-right font-mono text-sm text-fg tabular-nums outline-none disabled:cursor-not-allowed"
                      type="number" min={1} max={100} step={1} disabled={!autoCompactContext}
                      value={contextCompactionThreshold} onChange={(event) => {
                        const value = Number(event.target.value)
                        if (!Number.isInteger(value) || value < 1 || value > 100) return
                        setContextCompactionThreshold(value)
                        persist({ contextCompactionThreshold: value })
                      }}
                    />
                    <span aria-hidden="true" className="pr-2.5 font-mono text-xs text-dim">%</span>
                  </label>
                </SettingRow>
              </SettingsPanel>
            </>}
            {section === 'general' && <SettingsPanel title="Chat">
              <SettingRow title="Open links in" description="Choose where web links from chat open in the desktop app.">
                <Select aria-label="Open chat links in" value={chatLinkBrowser} onChange={(event) => {
                  const browser = event.target.value === 'system' ? 'system' : 'anvil'
                  setChatLinkBrowser(browser)
                  persist({ chatLinkBrowser: browser })
                }}>
                  <option value="anvil">Anvil browser</option>
                  <option value="system">System default browser</option>
                </Select>
              </SettingRow>
            </SettingsPanel>}
            {section === 'general' && <UpdateSettings />}
            {section === 'general' && activeProject && (
              <SettingsPanel title={<><span aria-hidden="true">▲ </span>Danger zone</>} tone="danger">
                <SettingRow
                  title={<>Remove <strong className="font-mono">{activeProject.name}</strong> and its task history</>}
                  description="Deletes its task history from Anvil. Files on disk stay."
                >
                  <button
                    className={btn.danger}
                    onClick={() => {
                      void removeProject(activeProject.id).then(() => setSettingsOpen(false)).catch((error) => {
                        setProjectRemovalError(error instanceof Error ? error.message : 'Could not remove project.')
                      })
                    }}
                  >
                    Remove
                  </button>
                </SettingRow>
              </SettingsPanel>
            )}
            <div hidden={section !== 'source-control'}>
              {activeProject && <SettingsPanel title="Shipping">
                <ShipBranchRow
                  key={`ship-branch:${workspaceId}:${activeProject.id}`}
                  projectId={activeProject.id}
                  value={(edits[`project:${workspaceId}:${activeProject.id}`]?.draft.shipBranch as string | null | undefined) ?? activeProject.shipBranch ?? ''}
                  onChange={(value) => {
                    if (workspaceId) autosave(`project:${workspaceId}:${activeProject.id}`, { shipBranch: value || null }, { shipBranch: value })
                  }}
                />
                <ToggleRow
                  title="Ship automatically when checks pass"
                  description="Ships a task as soon as its checks pass. Tasks that touch secrets, migrations, CI config or delete a lot of code still wait for you."
                  disabled={!((edits[`project:${workspaceId}:${activeProject.id}`]?.draft.checkCommand as string | undefined) ?? activeProject.checkCommand)?.trim()}
                  checked={Boolean((edits[`project:${workspaceId}:${activeProject.id}`]?.draft.autoShip as boolean | undefined) ?? activeProject.autoShip)}
                  onChange={(value) => {
                    if (workspaceId) autosave(`project:${workspaceId}:${activeProject.id}`, { autoShip: value })
                  }}
                />
                <CheckCommandRow
                  key={`${workspaceId}:${activeProject.id}`}
                  value={(edits[`project:${workspaceId}:${activeProject.id}`]?.draft.checkCommand as string | undefined) ?? activeProject.checkCommand ?? ''}
                  projectName={activeProject.name}
                  onSave={(value) => {
                    if (workspaceId) autosave(`project:${workspaceId}:${activeProject.id}`, { checkCommand: value.trim() || null }, { checkCommand: value })
                  }}
                />
              </SettingsPanel>}
              {activeProject && <SettingsPanel title="Dependencies">
                <ToggleRow
                  title="Install dependencies in new worktrees"
                  description="Before an agent starts in a fresh worktree, Anvil installs the project's dependencies, so builds, tests and browsers work. Read-only crew checkouts reuse the task's install."
                  checked={((edits[`project:${workspaceId}:${activeProject.id}`]?.draft.autoSetup as boolean | undefined) ?? activeProject.autoSetup) !== false}
                  onChange={(value) => {
                    if (workspaceId) autosave(`project:${workspaceId}:${activeProject.id}`, { autoSetup: value })
                  }}
                />
                <CommandRow
                  key={`setup:${workspaceId}:${activeProject.id}`}
                  title="Setup command"
                  description="Leave empty to detect it from the lockfile: npm ci, pnpm, yarn, bun, uv, poetry, bundler or composer."
                  placeholder="Detected from the lockfile"
                  disabled={((edits[`project:${workspaceId}:${activeProject.id}`]?.draft.autoSetup as boolean | undefined) ?? activeProject.autoSetup) === false}
                  value={(edits[`project:${workspaceId}:${activeProject.id}`]?.draft.setupCommand as string | undefined) ?? activeProject.setupCommand ?? ''}
                  onSave={(value) => {
                    if (workspaceId) autosave(`project:${workspaceId}:${activeProject.id}`, { setupCommand: value.trim() || null }, { setupCommand: value })
                  }}
                />
              </SettingsPanel>}
              <GitHubSettings />
            </div>
            {section === 'shortcuts' && <SettingsPanel title="Shortcuts" aside="Select a shortcut, then press the keys you want to use. Escape cancels.">
              {SHORTCUTS.map((shortcut) => (
                <ShortcutField
                  key={shortcut.id}
                  shortcut={shortcut}
                  accelerator={keybindings[shortcut.id]}
                  onChange={(accelerator) => {
                    const value = { ...keybindings, [shortcut.id]: accelerator }
                    setKeybindings(value)
                    persist({ keybindings: value })
                  }}
                />
              ))}
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-sm text-dim">Open settings</span>
                <kbd className="border border-line px-2.5 py-1 font-mono text-xs text-dim">{formatAccelerator('Mod+,', IS_MAC)}</kbd>
              </div>
            </SettingsPanel>}
            {section === 'memory' && <SettingsPanel title="Project memory">
              <ToggleRow
                title="Enable project memory"
                description="Save completed task context and include relevant memories in future tasks. Off by default."
                checked={memoryEnabled}
                disabled={!settings}
                onChange={(value) => {
                  setMemoryEnabled(value)
                  persist({ memoryEnabled: value })
                }}
              />
              {memoryEnabled && <div className="grid gap-x-4 px-4 pt-3.5 min-[640px]:grid-cols-2">
                <label className={field.wrap}>
                  <span className={field.label}>Embedding model</span>
                  <input aria-label="Embedding model" className={cn(field.sized, 'font-mono text-xs')} list="embedding-models" value={memoryEmbeddingModel}
                    onChange={(event) => {
                      const value = event.target.value
                      setMemoryEmbeddingModel(value)
                      persist({ memoryEmbeddingModel: value.trim() }, { memoryEmbeddingModel: value })
                    }} spellCheck={false} />
                  <datalist id="embedding-models"><option value={DEFAULT_EMBEDDING_MODEL} /></datalist>
                  <small className={field.hint}>Choose or enter an installed Ollama model with 1,024-dimensional embeddings.</small>
                </label>
                <label className={field.wrap}>
                  <span className={field.label}>Ollama base URL</span>
                  <input aria-label="Ollama base URL" className={cn(field.sized, 'font-mono text-xs')} type="url" value={ollamaBaseUrl}
                    onChange={(event) => {
                      const value = event.target.value
                      setOllamaBaseUrl(value)
                      persist({ ollamaBaseUrl: value.trim() }, { ollamaBaseUrl: value })
                    }} spellCheck={false} />
                  <small className={field.hint}>Use the OpenAI-compatible endpoint, including /v1.</small>
                </label>
              </div>}
            </SettingsPanel>}
            {section === 'connections' && <ConnectionsSettings workspaceId={workspaceId} />}
            {section === 'crews' && <WorkflowLibrary defaults={crewDefaults} agents={agents}
              fallback={{ agentId: composer.agentId || settings?.defaultAgentId || 'codex', model: composer.modelsByAgent[composer.agentId] || undefined }}
              onChange={(next) => {
                setCrewDefaults(next)
                persist({ crewDefaults: next })
              }} />}
            {section === 'display' && <>
              <SettingsPanel title="Text">
                <SettingRow title="Font size" description="Scales text and controls across Anvil automatically.">
                  <label className="block min-w-[160px]">
                    <span className="sr-only">Font size</span>
                    <Select aria-label="Font size" value={fontSize} onChange={(event) => {
                      const value = Number(event.target.value)
                      setFontSize(value)
                      persist({ fontSize: value })
                    }}>
                      {Array.from({ length: MAX_FONT_SIZE - MIN_FONT_SIZE + 1 }, (_, index) => MIN_FONT_SIZE + index).map((size) => (
                        <option key={size} value={size}>{size} px{size === DEFAULT_FONT_SIZE ? ' (Default)' : ''}</option>
                      ))}
                    </Select>
                  </label>
                </SettingRow>
                <div className="px-4 py-3.5">
                  <div className="border border-dashed border-line-strong bg-canvas px-4 py-3.5" style={{ fontSize: fontSize * DEFAULT_FONT_SIZE / normalizeFontSize(settings?.fontSize) }} aria-label="Font size preview">
                    <p className="font-medium">Your next task starts here.</p>
                    <p className="mt-1 text-dim">Add a feature or fix a bug.</p>
                  </div>
                </div>
              </SettingsPanel>
              <section className="mb-6 border border-line bg-raised" aria-labelledby="diff-themes-heading">
                <h3 id="diff-themes-heading" className="border-b border-line px-4 py-2.5 font-mono text-[11px] font-medium tracking-[0.12em] text-dim uppercase">Diff themes</h3>
                <div className="px-4 py-3.5">
                  <p className="mb-4 text-xs leading-normal text-dim">Choose the Shiki theme used to highlight code changes. The dark theme applies when the system is dark and the light theme when it is light.</p>
                  <div className="grid gap-x-4 min-[560px]:grid-cols-2">
                    <label className={field.wrap}>
                      <span className={field.label}>Dark diff theme</span>
                      <Select aria-label="Dark diff theme" value={diffThemes.dark} onChange={(event) => {
                        const value = { ...diffThemes, dark: event.target.value }
                        setDiffThemes(value)
                        persist({ diffThemes: value })
                      }}>
                        {DIFF_THEME_NAMES.map((name) => <option key={name} value={name}>{name}</option>)}
                      </Select>
                    </label>
                    <label className={field.wrap}>
                      <span className={field.label}>Light diff theme</span>
                      <Select aria-label="Light diff theme" value={diffThemes.light} onChange={(event) => {
                        const value = { ...diffThemes, light: event.target.value }
                        setDiffThemes(value)
                        persist({ diffThemes: value })
                      }}>
                        {DIFF_THEME_NAMES.map((name) => <option key={name} value={name}>{name}</option>)}
                      </Select>
                    </label>
                  </div>
                  <div className="mt-1" aria-label="Diff theme preview">
                    <Suspense fallback={<p className="text-xs text-dim">Loading diff preview…</p>}>
                      <DiffThemePreview themes={diffThemes} />
                    </Suspense>
                  </div>
                </div>
              </section>
              {settings && <OverviewBackgroundPicker value={appearance} onChange={(value) => {
                setAppearance(value)
                persist(Object.fromEntries(Object.entries(value).filter(([key, next]) => next !== appearance[key as keyof OverviewAppearance])))
              }} />}
            </>}
          </fieldset>
          <p className="mt-8 text-right font-mono text-[11px] text-faint" aria-label="Anvil version">anvil v{version}</p>
        </div>
      </main>
      </div>
    </dialog>
  )
}

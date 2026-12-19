import { useState } from 'react'
import type { Project, WorktreeEntry, WorktreeProfile } from '@anvil/protocol/types'
import { useProjectBranchList } from '../state/ship-target'
import { useStore } from '../state/store'
import { btn, field } from '../ui'
import { SettingsPanel, SettingRow } from './settings-controls'

function size(bytes: number | null): string {
  if (bytes === null) return 'Size unavailable'
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function WorktreeSettings({ project }: { project: Project }) {
  const update = useStore(state => state.updateProject)
  const branches = useProjectBranchList(project.id)
  const profile = project.worktreeProfile
  const [base, setBase] = useState(profile?.base ?? '')
  const [commands, setCommands] = useState(profile?.commands?.join('\n') ?? '')
  const [trusted, setTrusted] = useState(false)
  const [cleanup, setCleanup] = useState<WorktreeProfile['cleanup']>(profile?.cleanup ?? 'archive')
  const [days, setDays] = useState(String(profile?.retainDays ?? 0))
  const [entries, setEntries] = useState<WorktreeEntry[]>()
  const [pending, setPending] = useState<WorktreeEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const steps = commands.split('\n').map(line => line.trim()).filter(Boolean)
  const changedCommands = steps.join('\n') !== (profile?.commands ?? []).join('\n')
  const needsTrust = changedCommands && steps.length > 0
  const changed = changedCommands || base !== (profile?.base ?? '') || cleanup !== (profile?.cleanup ?? 'archive') || days !== String(profile?.retainDays ?? 0)
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  const refresh = async () => {
    setPending([])
    setEntries(await window.anvil.projects.worktrees(project.id))
  }
  const remove = async () => {
    try {
      for (const entry of pending) {
        await window.anvil.projects.cleanWorktree({ projectId: project.id, taskId: entry.taskId, branch: entry.branch })
      }
    } finally { await refresh() }
  }
  const eligible = entries?.filter(entry => !entry.reason && !entry.orphan) ?? []
  return <>
    <SettingsPanel title="Worktree profile" aside={project.name}>
      <form onSubmit={event => {
        event.preventDefault()
        if (busy || (needsTrust && !trusted)) return
        void run(async () => {
          await update(project.id, { worktreeProfile: {
            base: base || undefined, commands: steps.length ? steps : undefined, cleanup, retainDays: Number(days)
          } })
          setTrusted(false)
        })
      }}>
        <SettingRow title="Default base" description="Applies to new worktrees unless you choose another branch.">
          <select aria-label="Default worktree base" className={field.sized} value={base} onChange={event => setBase(event.target.value)}>
            <option value="">Automatic</option>
            {base && !branches?.worktreeBases?.some(item => item.ref === base) && <option value={base}>{base} (unavailable)</option>}
            {branches?.worktreeBases?.map(item => <option key={item.ref} value={item.ref}>{item.name}</option>)}
          </select>
        </SettingRow>
        <SettingRow title="Additional setup steps" description="One shell command per line, up to 12. Runs after dependency installation in fresh worktrees. A failure skips remaining steps and appears in task output."
          below={<>
            <textarea aria-label="Worktree setup steps" className="mt-3 w-full rounded-ui-sm border border-line bg-canvas p-2 font-mono text-xs" rows={3}
              placeholder="npm run build" value={commands} onChange={event => { setCommands(event.target.value); setTrusted(false) }} />
            {needsTrust && <label className="flex items-center gap-2 text-xs text-warn">
              <input type="checkbox" checked={trusted} onChange={event => setTrusted(event.target.checked)} />
              I trust these commands and project scripts to run on this server.
            </label>}
          </>} />
        <SettingRow title="Automatic cleanup" description="Clean checkouts only. Ignored files are removed too. Local branches and task history stay available.">
          <select aria-label="Automatic worktree cleanup" value={cleanup} className={field.sized} onChange={event => setCleanup(event.target.value as WorktreeProfile['cleanup'])}>
            <option value="archive">After archive</option>
            <option value="merged">After approval</option>
            <option value="manual">Manual only</option>
          </select>
          {cleanup !== 'manual' && <label className="text-xs text-soft">Keep <input aria-label="Worktree retention days" type="number" required min={0} max={365}
            value={days} onChange={event => setDays(event.target.value)} className="w-16 border border-line bg-canvas px-2 py-1" /> days</label>}
        </SettingRow>
        <div className="flex items-center justify-end gap-3 px-4 pb-3">
          <span className="text-xs text-dim">{changed ? 'Unsaved profile' : 'Profile up to date'}</span>
          <button className={btn.primary} type="submit" disabled={busy || !changed || (needsTrust && !trusted)}>Save profile</button>
        </div>
      </form>
    </SettingsPanel>
    <SettingsPanel title="Managed worktrees" aside={entries && size(entries.some(entry => entry.bytes === null) ? null : entries.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0))}>
      <SettingRow title={entries ? `${entries.length} checkouts · ${entries.filter(entry => entry.orphan).length} orphaned` : 'Disk usage and cleanup'}
        description="Inspect Git status, ownership and disk usage before removing a directory.">
        <button disabled={busy} className={btn.ghost} onClick={() => void run(refresh)}>{busy ? 'Working…' : entries ? 'Refresh' : 'Inspect worktrees'}</button>
        {!!eligible.length && <button disabled={busy} className={btn.ghost} onClick={() => setPending(eligible)}>Clean eligible ({eligible.length})</button>}
      </SettingRow>
      {pending.length > 0 && <SettingRow title={`Remove ${pending.length} checkout(s)?`} description={`${pending.map(entry => entry.branch).join(', ')} · This removes the directories including ignored files. Branches are preserved.`}>
        <button disabled={busy} className={btn.ghost} onClick={() => setPending([])}>Cancel</button>
        <button disabled={busy} className={btn.danger} onClick={() => void run(remove)}>Confirm removal</button>
      </SettingRow>}
      {entries?.map(entry => <SettingRow key={entry.taskId} title={<span className="break-all">{entry.title}</span>}
        description={<span className="break-all">{entry.branch} · {size(entry.bytes)} · {entry.reason ?? 'Clean'}<br />{entry.path}</span>}>
        {!entry.reason && <button className={btn.ghost} disabled={busy} onClick={() => setPending([entry])}>Remove checkout</button>}
      </SettingRow>)}
      {error && <p role="alert" className="break-words p-4 text-xs text-danger">{error}</p>}
    </SettingsPanel>
  </>
}

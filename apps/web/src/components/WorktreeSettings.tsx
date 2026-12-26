import { useState } from 'react'
import type { Project, WorktreeProfile } from '@anvil/protocol/types'
import { useProjectBranchList } from '../state/ship-target'
import { useStore } from '../state/store'
import { btn, field } from '../ui'
import { SettingsPanel, SettingRow } from './settings-controls'

export function WorktreeSettings({ project }: { project: Project }) {
  const update = useStore(state => state.updateProject)
  const branches = useProjectBranchList(project.id)
  const profile = project.worktreeProfile
  const [base, setBase] = useState(profile?.base ?? '')
  const [commands, setCommands] = useState(profile?.commands?.join('\n') ?? '')
  const [trusted, setTrusted] = useState(false)
  const [cleanup, setCleanup] = useState<WorktreeProfile['cleanup']>(profile?.cleanup ?? 'archive')
  const [days, setDays] = useState(String(profile?.retainDays ?? 0))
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
  return (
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
        {error && <p role="alert" className="break-words px-4 pb-3 text-xs text-danger">{error}</p>}
      </form>
    </SettingsPanel>
  )
}

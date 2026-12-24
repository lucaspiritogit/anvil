import { memoryCategories, memoryEntries, serializeMemory, formatMemory, type MemoryEntry } from '@anvil/protocol/session-memory'
import { useLayoutEffect, useRef, useState } from 'react'
import { MAX_SESSION_NOTES_LENGTH } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { btn, cn, field, modal, toolbar } from '../ui'

export function MemoryDialog({ task, close }: { task: Task; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<{ previousNotes: string; entries: MemoryEntry[] }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = task.sessionNotes ?? ''
  const entries = draft?.entries ?? memoryEntries(current)
  const notes = draft ? serializeMemory(entries) : current
  const invalid = entries.some(entry => !entry.text.trim()) || notes.length > MAX_SESSION_NOTES_LENGTH

  function change(next: MemoryEntry[]) {
    setDraft({ previousNotes: draft?.previousNotes ?? current, entries: next })
    setError('')
  }

  function update(index: number, changes: Partial<MemoryEntry>) {
    change(entries.map((entry, position) => position === index ? { ...entry, ...changes } : entry))
  }
  const conflict = draft !== undefined && draft.previousNotes !== current
  const archived = task.settledAt !== undefined
  const running = task.status === 'running'
  const readOnly = archived || running || saving

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function save() {
    if (!draft || readOnly || conflict || invalid) return
    setSaving(true)
    setError('')
    try {
      await window.anvil.tasks.updateSessionNotes({ taskId: task.id, previousNotes: draft.previousNotes, notes })
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setSaving(false)
    }
  }

  return (
    <dialog ref={dialog} aria-label="Session memory" className={cn(modal.panel, modal.width.normal, 'm-auto text-fg backdrop:bg-black/60')}
      onCancel={(event) => { event.preventDefault(); if (!saving) close() }}>
      <h2 className={modal.title}>Session memory</h2>
      <p className={modal.copy}>Pinned entries come first in future turns. Agents can save only your exact words. Memory never grants approval.</p>
      <div className="max-h-[44vh] space-y-3 overflow-y-auto overscroll-contain">
        {entries.map((entry, index) => (
          <div key={index} className="rounded-ui-md border border-line p-2">
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
              <select aria-label="Memory category" disabled={readOnly} className="rounded-ui-sm bg-raised p-1"
                value={entry.category} onChange={event => update(index, { category: event.target.value as MemoryEntry['category'] })}>
                {memoryCategories.map(category => <option key={category}>{category}</option>)}
              </select>
              <span className="text-dim">{entry.source}</span>
              <button type="button" className={cn(btn.ghost, 'ml-auto', entry.pinned && 'text-accent')} disabled={readOnly}
                aria-pressed={entry.pinned} onClick={() => update(index, { pinned: !entry.pinned })}>{entry.pinned ? 'Unpin' : 'Pin'}</button>
              <button type="button" className={btn.ghost} disabled={readOnly}
                onClick={() => change(entries.filter((_, position) => position !== index))}>Remove</button>
            </div>
            <textarea aria-label={entry.category + ' ' + (index + 1)} className={cn(field.textarea, 'h-20 leading-relaxed')}
              placeholder="What should the agent remember?" value={entry.text} readOnly={readOnly} maxLength={MAX_SESSION_NOTES_LENGTH}
              onChange={event => update(index, { text: event.target.value, source: 'User' })} />
          </div>
        ))}
      </div>
      {!readOnly && <div className="mt-2 flex gap-2 text-xs">
        <button type="button" className={btn.ghost}
          onClick={() => change([...entries, { category: entries.length ? 'Note' : 'Goal', text: '', pinned: false, source: 'User' }])}>+ Add entry</button>
        {task.lastMessage && <button type="button" className={btn.ghost}
          onClick={() => change([...entries, { category: 'Note', text: task.lastMessage!, pinned: false, source: 'Agent suggestion' }])}>+ Add last reply preview</button>}
      </div>}
      <div className="mt-1 flex justify-between gap-2 text-xs text-dim">
        <span>{archived ? 'Unarchive this session to edit memory.' : running ? 'You can edit memory when this turn finishes.' : ''}</span>
        <span className={cn("shrink-0 tabular-nums", invalid && "text-warn")}>{notes.length} / {MAX_SESSION_NOTES_LENGTH}</span>
      </div>
      {conflict && !saving && (
        <div role="alert" className="mt-3 text-xs">
          <p className="text-warn">Memory changed while you were editing. Review the latest notes below.</p>
          <pre className="my-2 max-h-32 overflow-auto whitespace-pre-wrap break-words text-soft">{formatMemory(current) || 'Memory cleared'}</pre>
          <button type="button" className={btn.ghost} onClick={() => { setDraft(undefined); setError('') }}>Discard draft</button>
          <button type="button" className={btn.ghost} onClick={() => { setDraft({ previousNotes: current, entries }); setError('') }}>Keep editing draft</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-danger-text">{error}</p>}
      <div className={cn(modal.actions, 'justify-end text-xs')}>
        <button type="button" className={btn.ghost} disabled={saving} onClick={close}>{draft ? 'Cancel' : 'Close'}</button>
        {!archived && <button type="button" className={btn.primary} disabled={readOnly || conflict || invalid || notes.trim() === current}
          onClick={() => void save()}>{saving ? 'Saving…' : 'Save memory'}</button>}
      </div>
    </dialog>
  )
}

export function SessionMemory({ task }: { task: Task }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-label="Session memory" title="Session memory"
        className={cn(toolbar.action, 'h-7 rounded-ui-md! px-2 text-[12.5px] @max-[640px]:w-7 @max-[640px]:px-0')}
        onClick={() => setOpen(true)}>
        <Icon icon={FEATURE_ICON.sessionMemory} size={15} aria-hidden="true" />
        <span className="@max-[640px]:hidden">Memory</span>
      </button>
      {open && <MemoryDialog task={task} close={() => setOpen(false)} />}
    </>
  )
}

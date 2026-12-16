import { useLayoutEffect, useRef, useState } from 'react'
import { MAX_SESSION_NOTES_LENGTH } from '@anvil/protocol/task-sessions'
import type { Task } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { btn, cn, field, modal, toolbar } from '../ui'

function MemoryDialog({ task, close }: { task: Task; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<{ previousNotes: string; notes: string }>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = task.sessionNotes ?? ''
  const notes = draft?.notes ?? current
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
    if (!draft || readOnly || conflict) return
    setSaving(true)
    setError('')
    try {
      await window.anvil.tasks.updateSessionNotes({ taskId: task.id, ...draft })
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
      <p className={modal.copy}>Edit these notes to guide future turns. The agent can only append your latest message verbatim. Memory never grants approval.</p>
      <textarea aria-label="Session notes" className={cn(field.textarea, 'h-[min(38vh,320px)] leading-relaxed')}
        placeholder="What should the agent remember?" value={notes} readOnly={readOnly} maxLength={MAX_SESSION_NOTES_LENGTH}
        onChange={(event) => {
          const value = event.target.value
          setDraft(value === current ? undefined : { previousNotes: draft?.previousNotes ?? current, notes: value })
          setError('')
        }} />
      <div className="mt-1 flex justify-between gap-2 text-xs text-dim">
        <span>{archived ? 'Unarchive this session to edit memory.' : running ? 'You can edit memory when this turn finishes.' : ''}</span>
        <span className="shrink-0 tabular-nums">{notes.length} / {MAX_SESSION_NOTES_LENGTH}</span>
      </div>
      {conflict && !saving && (
        <div role="alert" className="mt-3 text-xs">
          <p className="text-warn">Memory changed while you were editing. Review the latest notes below.</p>
          <pre className="my-2 max-h-32 overflow-auto whitespace-pre-wrap break-words text-soft">{current || 'Memory cleared'}</pre>
          <button type="button" className={btn.ghost} onClick={() => { setDraft(undefined); setError('') }}>Discard draft</button>
          <button type="button" className={btn.ghost} onClick={() => { setDraft({ previousNotes: current, notes }); setError('') }}>Keep editing draft</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-danger-text">{error}</p>}
      <div className={cn(modal.actions, 'justify-end text-xs')}>
        <button type="button" className={btn.ghost} disabled={saving} onClick={close}>{draft ? 'Cancel' : 'Close'}</button>
        {!archived && <button type="button" className={btn.primary} disabled={readOnly || conflict || notes.trim() === current}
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
        <Icon icon="file-text" size={15} aria-hidden="true" />
        <span className="@max-[640px]:hidden">Memory</span>
      </button>
      {open && <MemoryDialog task={task} close={() => setOpen(false)} />}
    </>
  )
}

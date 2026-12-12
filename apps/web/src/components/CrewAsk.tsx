import { useRef, useState, type JSX, type KeyboardEvent } from 'react'
import type { CrewItem, CrewQuestionAnswer, CrewWorker } from '@anvil/protocol/crews'
import { cn } from '../ui'
import { shortLabel } from './CrewTimeline'

export interface AskDraft { option: number | null; reply: string }
export type AskDrafts = Record<string, AskDraft>

export interface AskGroup { key: string; worker?: CrewWorker; items: CrewItem[] }

const EMPTY: AskDraft = { option: null, reply: '' }

export function askGroups(items: CrewItem[], workers: CrewWorker[]): AskGroup[] {
  const byId = new Map(workers.map((worker) => [worker.id, worker]))
  const groups = new Map<string, AskGroup>()
  const keyOf = (item: CrewItem): string => `${item.workerId ?? ''}:${item.groupId ?? item.id}`
  for (const item of items) {
    if (item.kind !== 'question') continue
    const key = keyOf(item)
    if (!groups.has(key)) groups.set(key, { key, worker: item.workerId ? byId.get(item.workerId) : undefined, items: [] })
  }
  for (const item of items) {
    if (item.kind !== 'question' && !(item.kind === 'answer' && item.groupId)) continue
    groups.get(keyOf(item))?.items.push(item)
  }
  for (const group of groups.values()) group.items.sort((a, b) => a.createdAt - b.createdAt)
  return [...groups.values()]
}

export function draftAnswer(item: CrewItem, draft: AskDraft | undefined): CrewQuestionAnswer | null {
  if (!draft) return null
  if (draft.option !== null && item.options?.[draft.option] !== undefined) return { itemId: item.id, option: draft.option }
  const reply = draft.reply.trim()
  return reply ? { itemId: item.id, reply } : null
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

function Options({ item, number, draft, onChange }: { item: CrewItem; number: number; draft: AskDraft; onChange: (draft: AskDraft) => void }): JSX.Element {
  const options = item.options ?? []
  const radios = useRef<(HTMLButtonElement | null)[]>([])
  const custom = draft.option === null && draft.reply.trim().length > 0
  const pick = (index: number): void => {
    onChange({ option: index, reply: '' })
    radios.current[index]?.focus()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = options.length - 1
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : null
    if (next === null) return
    event.preventDefault()
    pick(next)
  }
  const reply = (
    <div className={cn('flex items-center gap-2 border bg-canvas pl-2.5 focus-within:border-accent', custom ? 'is-on border-accent' : 'border-line-strong')}>
      <span aria-hidden="true" className="font-mono text-sm text-ember-400">›</span>
      <input type="text" value={draft.reply} aria-label={`Your own answer to question ${number}`} placeholder="Or type your own answer…"
        className="h-8 min-w-0 flex-1 bg-transparent font-mono text-[13px] outline-none placeholder:text-dim"
        onChange={(event) => onChange({ option: null, reply: event.target.value })} />
    </div>
  )
  if (!options.length) return <div className="mt-2 max-w-[560px]">{reply}</div>
  const focusable = draft.option ?? 0
  return (
    <div role="radiogroup" aria-label={`Answer question ${number}`} className="mt-2 flex max-w-[560px] flex-col gap-1">
      {options.map((option, index) => {
        const on = draft.option === index
        return (
          <button key={option} type="button" role="radio" aria-checked={on} tabIndex={index === focusable ? 0 : -1}
            ref={(element) => { radios.current[index] = element }}
            onClick={() => pick(index)} onKeyDown={(event) => onKeyDown(event, index)}
            className={cn('flex h-[34px] items-center gap-2.5 border bg-canvas px-2.5 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              on ? 'border-accent text-fg' : 'border-line-strong text-soft hover:border-ember-800 hover:text-fg')}>
            <span aria-hidden="true" className={cn('grid size-3.5 shrink-0 place-items-center rounded-full border', on ? 'border-accent' : 'border-dim')}>
              {on && <span className="size-1.5 rounded-full bg-accent" />}
            </span>
            {option}
          </button>
        )
      })}
      {reply}
    </div>
  )
}

export function AskCard({ group, drafts, onDraft, onSend }: {
  group: AskGroup
  drafts: AskDrafts
  onDraft: (itemId: string, draft: AskDraft | null) => void
  onSend: (answers: CrewQuestionAnswer[]) => Promise<void>
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = group.worker ? shortLabel(group.worker) : 'An agent'
  const open = group.items.filter((item) => item.kind === 'question')
  const answered = group.items.length - open.length
  const answers = open.map((item) => draftAnswer(item, drafts[item.id])).filter((answer): answer is CrewQuestionAnswer => answer !== null)
  const ready = answers.length === open.length && open.length > 0
  const paused = group.worker && group.worker.status !== 'failed' && group.worker.status !== 'cancelled'
  const send = (): void => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    onSend(answers)
      .then(() => { for (const item of open) onDraft(item.id, null) })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setBusy(false))
  }
  return (
    <section aria-label={`Questions from ${name}`} className="relative shrink-0 overflow-hidden border border-ember-800 bg-ember-950">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgb(255_106_31/.55)_.7px,transparent_.9px)] bg-[length:4px_4px] [mask-image:linear-gradient(90deg,transparent_55%,#000)]" />
      <div className="relative px-3.5 py-3">
        <div className="flex items-baseline gap-2.5">
          <h3 className="font-mono text-[11px] uppercase tracking-[0.1em] text-ember-300">{name} asks</h3>
          <span className="font-mono text-[11px] text-soft">{plural(group.items.length, 'question')} · {answered} answered</span>
        </div>
        <ol className="mt-2 flex flex-col">
          {group.items.map((item, index) => {
            const done = item.kind !== 'question'
            return (
              <li key={item.id} className="grid grid-cols-[22px_minmax(0,1fr)] gap-2 border-t border-ember-800 py-2.5 first:border-t-0 first:pt-1">
                <span className={cn('font-mono text-xs font-semibold leading-[22px]', done ? 'text-ok' : 'text-ember-300')}>{index + 1}</span>
                <div className="min-w-0">
                  <p className={cn('whitespace-pre-wrap break-words text-[15px] leading-[22px]', done ? 'font-medium text-soft' : 'font-semibold')}>{item.title}</p>
                  {item.body && <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-[13px] text-soft">{item.body}</p>}
                  {done
                    ? <p className="mt-1 flex gap-2 font-mono text-[13px] text-fg"><span aria-hidden="true" className="text-ember-400">›</span><span className="min-w-0 whitespace-pre-wrap break-words">{item.reply}</span>
                      {item.custom && item.options?.length ? <span className="h-fit shrink-0 bg-hover px-1 text-[11px] uppercase tracking-[0.08em] text-soft">custom</span> : null}</p>
                    : <Options item={item} number={index + 1} draft={drafts[item.id] ?? EMPTY} onChange={(draft) => onDraft(item.id, draft)} />}
                </div>
              </li>
            )
          })}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ember-800 pt-2.5">
          <span className="font-mono text-[11px] text-soft">
            {paused ? `${name} is paused until all questions are answered` : 'Answers are sent together'}
          </span>
          <button type="button" disabled={!ready || busy} onClick={send}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap border border-accent bg-accent px-3 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-canvas enabled:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-line-strong disabled:bg-canvas disabled:text-dim">
            {busy ? 'Sending…' : `Send ${plural(open.length, 'answer')}`}
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
      </div>
    </section>
  )
}

import type { JSX } from 'react'
import type { Task } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { cn } from '../ui'
import type { ReplyMarks } from './session-conversation'
import { sessionRequests, sessionRunState } from './session-runs'
import { StatusGlyph } from './StatusGlyph'

const pill = 'flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs text-dim'

export function SessionPills({ session, marks, onOpen }: { session: Task; marks: ReplyMarks; onOpen: (requestId: string) => void }): JSX.Element {
  const tasks = useStore((state) => state.tasks)
  const waiting = new Set(sessionRequests(session, tasks).map((request) => request.id))
  const questions = (session.sessionQuestions ?? []).filter((question) => marks.questionIds.includes(question.id))
  const children = tasks.filter((task) => task.parentTaskId === session.id && marks.taskIds.includes(task.id))
  const render = (id: string, content: JSX.Element, title: string): JSX.Element => <li key={id} className="flex max-w-full min-w-0">
    {waiting.has(id)
      ? <button type="button" title={title} onClick={() => onOpen(id)} className={cn(pill, 'hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent')}>{content}</button>
      : <span title={title} className={pill}>{content}</span>}
  </li>
  return <ul aria-label="Status of this update" className="mt-2 flex flex-wrap gap-1.5">
    {questions.map((question) => {
      const open = question.closedAt === undefined
      const label = open ? 'Needs your answer' : question.answer ?? 'Dismissed'
      return render(question.id, <>
        <StatusGlyph glyph={open ? 'warn' : question.answer === undefined ? 'cancelled' : 'done'} size={14}
          className={open ? 'text-warn-text' : question.answer === undefined ? 'text-dim' : 'text-ok-text'} />
        <span className={cn('min-w-0 truncate text-soft', !open && question.answer === undefined && 'line-through')}>{question.title}</span>
        <span className={cn('max-w-48 shrink-0 truncate', open && 'text-warn-text')}>{label}</span>
      </>, `${question.title}\n${label}`)
    })}
    {children.map((task) => {
      const { style, label } = sessionRunState(task)
      return render(task.id, <>
        <StatusGlyph glyph={task.status === 'cancelled' ? 'cancelled' : style.glyph} size={14} className={style.text} />
        <span className="min-w-0 truncate text-soft">{taskName(task)}</span>
        <span className="shrink-0">{label}</span>
        {waiting.has(task.id) && <Icon icon="chevron-right" size={12} aria-hidden="true" />}
      </>, `${taskName(task)}\n${label}`)
    })}
  </ul>
}

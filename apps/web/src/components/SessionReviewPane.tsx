import { useEffect, useState, type ComponentProps, type CSSProperties, type JSX } from 'react'
import type { Task } from '@anvil/protocol/types'
import { Icon } from '../icons'
import { useStore } from '../state/store'
import { taskName } from '../task-name'
import { cn, toolbar } from '../ui'
import { ChangesPanel, type CommentDraft } from './changes/ChangesPanel'

export function SessionReviewPane({ task, deliveryLabels, className, style, onClose }: {
  task: Task
  deliveryLabels: ComponentProps<typeof ChangesPanel>['deliveryLabels']
  className?: string
  style?: CSSProperties
  onClose: () => void
}): JSX.Element {
  const diff = useStore((state) => state.diffsByTask[task.id])
  const diffError = useStore((state) => state.diffErrorsByTask[task.id])
  const comments = useStore((state) => state.commentsByTask[task.id])
  const loadComments = useStore((state) => state.loadComments)
  const commentError = useStore((state) => state.commentError)
  const [draft, setDraft] = useState<CommentDraft | null>(null)
  useEffect(() => {
    if (!comments) void loadComments(task.id)
  }, [comments, loadComments, task.id])

  return <aside aria-label={`Changes in ${taskName(task)}`} className={cn('flex min-h-0 min-w-0 flex-col', className)} style={style}>
    <div className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-4 text-[13px]">
      <h2 className="min-w-0 truncate font-medium text-fg" title={taskName(task)}>{taskName(task)}</h2>
      <button type="button" className={cn(toolbar.icon, 'ml-auto size-7 rounded-ui-md!')} aria-label="Close changes" title="Close changes (Esc)" onClick={onClose}>
        <Icon icon="p-x" size={15} aria-hidden="true" />
      </button>
    </div>
    {commentError && <p role="alert" className="shrink-0 px-4 pb-2 text-xs text-danger-text">{commentError}</p>}
    <ChangesPanel task={task} hidden={false} diff={diff} diffError={diffError} opened comments={comments}
      draft={draft} onDraftChange={setDraft} deliveryLabels={deliveryLabels} />
  </aside>
}

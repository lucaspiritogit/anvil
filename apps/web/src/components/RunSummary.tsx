import { useMemo } from 'react'
import type { Task, TaskEvent } from '@anvil/protocol/types'
import { parseDelegationPrompt } from '@anvil/protocol/session-delegation'
import { describeModel } from '../model-options'
import { Icon } from '../icons'
import { cn } from '../ui'
import { activityLabel } from './TaskActivity'
import { factorySelectionLabel, sessionRunState } from './session-runs'

export function RunSummary({ task, event }: { task: Task; event?: TaskEvent }) {
  const factory = task.factoryRun
  const input = useMemo(() => task.parentTaskId ? parseDelegationPrompt(task.prompt) : undefined, [task.parentTaskId, task.prompt])
  const state = sessionRunState(task)
  const model = task.model ? describeModel(task.model, task.agentId).name : task.agentLabel
  const status = task.status === 'running' && !task.deliveryError ? state.label + ' · ' + activityLabel(task, event) : state.label
  return <section aria-label="Run details" className="shrink-0 border-b border-line bg-raised px-5 py-2 text-xs">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-dim">
      <span className="truncate font-medium text-fg">{factory ? factorySelectionLabel(factory) : 'Single agent'}</span>
      {factory && factory.stage !== 'end' && <span className="truncate">Stage <span className="text-soft">{factory.stage}</span></span>}
      {factory?.worker && <span className="truncate">Worker <span className="text-soft">{factory.worker}</span></span>}
      <span className="truncate" title={[task.agentLabel, task.model].filter(Boolean).join(' · ')}>{model}</span>
      <span className={cn('max-w-full truncate', state.style.text)} title={status}>{status}</span>
    </div>
    {input && <details className="group mt-1">
      <summary className="flex cursor-pointer items-center gap-2 text-dim hover:text-fg">
        <Icon icon="chevron-right" size={13} className="shrink-0 group-open:rotate-90" aria-hidden="true" />
        <span className="shrink-0 font-medium text-soft">Task input</span>
        <span className="truncate group-open:hidden">{input.brief ?? input.message}</span>
      </summary>
      <div className="mt-2 select-text space-y-2 pb-1 pl-5 [overflow-wrap:anywhere]">
        {factory?.assignment && <div>
          <h4 className="font-medium text-dim">Current assignment</h4>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{factory.assignment}</p>
        </div>}
        <div>
          <h4 className="font-medium text-dim">Your message</h4>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{input.message}</p>
        </div>
        {input.brief !== undefined && <div>
          <h4 className="font-medium text-dim">Session brief · Agent suggestion</h4>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-fg">{input.brief}</p>
        </div>}
        {factory?.routingSource === 'auto' && factory.routingReason && <div>
          <h4 className="font-medium text-dim">Why Auto chose {factory.name}</h4>
          <p className="text-sm text-soft">{factory.routingReason}</p>
        </div>}
      </div>
    </details>}
  </section>
}

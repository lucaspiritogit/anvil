import type { JSX } from 'react'
import { useEffect } from 'react'
import { useStore } from '../state/store'
import { TaskComposer } from './TaskComposer'
import { WorkspaceUsageLimits } from './WorkspaceUsageLimits'
import { OverviewBackground } from './OverviewBackground'
import { RecentSessions } from './RecentSessions'
import { BrowserPane, BrowserToggle, useBrowserPane } from './TaskBrowser'
import { cn } from '../ui'
import type { Project } from '@anvil/protocol/types'

interface Props {
  project?: Project
}

const SPREAD = 'w-full max-w-[840px] mx-auto'

function GitAlert({ project }: { project: Project }): JSX.Element | null {
  const status = useStore((s) => s.gitStatusByProject[project.id])
  const pending = useStore((s) => s.gitInitPending === project.id)
  const error = useStore((s) => s.gitInitError)
  const loadGitStatus = useStore((s) => s.loadGitStatus)
  const initGitRepo = useStore((s) => s.initGitRepo)

  useEffect(() => {
    void loadGitStatus(project.id)
  }, [loadGitStatus, project.id])

  if (!status || status.isRepository) return null

  const canInit = status.pathExists && status.gitAvailable
  const detail = !status.pathExists
    ? 'The project folder no longer exists at this path.'
    : status.gitAvailable
      ? 'Starting a worktree task initializes Git automatically. Existing files stay in this folder and are left uncommitted.'
      : 'Git could not be run on this machine, so task branches and reviewable diffs are skipped.'

  return (
    <div
      className={cn(
        'flex gap-4 items-center justify-between px-[18px] py-3.5 mb-6',
        'max-[700px]:mb-4 max-[700px]:flex-col max-[700px]:items-stretch max-[700px]:gap-3 max-[700px]:px-4',
        'rounded-ui-xl text-warn-text bg-warn-tint border border-warn/35'
      )}
      role="status"
    >
      <div className="flex flex-col gap-[3px]">
        <strong className="text-[13px] font-semibold"><span aria-hidden="true">▲ </span>This project is not using Git</strong>
        <span className="text-xs text-dim">{detail}</span>
        {error && <span className="text-xs text-danger">{error}</span>}
      </div>
      {canInit && (
        <button
          className="flex-none self-start px-3.5 py-[7px] font-medium text-warn whitespace-nowrap border border-warn/45 enabled:hover:bg-warn/12 disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={pending}
          onClick={() => void initGitRepo(project.id)}
        >
          {pending ? 'Initializing…' : 'Initialize Git repository'}
        </button>
      )}
    </div>
  )
}

export function ProjectOverview({ project }: Props): JSX.Element {
  const browser = useBrowserPane(`new-task:${project?.id ?? 'none'}`)
  return (
    <div data-theme="dark" className="relative isolate flex h-full min-h-0 min-w-0 bg-canvas text-fg">
      <OverviewBackground />
      <div
        data-testid="project-overview"
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden"
      >
        {browser.available && <BrowserToggle className="absolute right-3 top-2 z-10" shown={browser.shown} open={browser.state.open}
          onToggle={() => browser.setShown((value) => !value)} />}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className="flex min-h-full flex-col px-8 max-[980px]:px-[22px] max-[700px]:px-3">
            <div aria-hidden="true" className="min-h-10 flex-[1_1_0] max-[700px]:hidden" />
            <div className={cn(SPREAD, 'flex-none max-[700px]:py-2')}>
              {project && <GitAlert project={project} />}
              <TaskComposer key={project?.id ?? 'no-project'} />
              <RecentSessions />
            </div>
            <div className="flex min-w-0 flex-[1_1_0] items-end pb-4 pt-4">
              <div aria-hidden="true" className="h-10 w-0 flex-none max-[700px]:hidden" />
              <WorkspaceUsageLimits className="min-w-0 flex-1" />
            </div>
          </div>
        </div>
      </div>
      {browser.shown && <BrowserPane state={browser.state} visible onClose={() => browser.setShown(false)} />}
    </div>
  )
}

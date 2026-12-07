import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import type { Project } from '@anvil/protocol/types'

const owners = new Map<string, Promise<string | null>>()

function githubOwner(projectId: string): Promise<string | null> {
  let owner = owners.get(projectId)
  if (!owner) {
    owner = window.anvil.projects.githubOwner(projectId).catch(() => null)
    owners.set(projectId, owner)
  }
  return owner
}

export function ProjectAvatar({ project, size = 18 }: { project: Project; size?: number }): JSX.Element {
  const [owner, setOwner] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    setFailed(false)
    setOwner(null)
    void githubOwner(project.id).then((value) => { if (current) setOwner(value) })
    return () => { current = false }
  }, [project.id])
  const style = { width: size, height: size }
  if (owner && !failed) {
    return <img src={`https://avatars.githubusercontent.com/${owner}?s=${size * 2}`} alt="" aria-hidden="true" style={style}
      data-project-avatar={project.id}
      className="shrink-0 rounded-sm bg-overlay object-cover" onError={() => setFailed(true)} />
  }
  return <span aria-hidden="true" style={style}
    data-project-avatar={project.id}
    className="grid shrink-0 place-items-center rounded-sm border border-line-strong bg-overlay font-mono text-[10px] font-semibold text-soft">
    {project.name.charAt(0).toUpperCase()}
  </span>
}

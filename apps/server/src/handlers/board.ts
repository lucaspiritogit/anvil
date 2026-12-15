import type { BoardCard, BoardCardChange } from '@anvil/protocol/board'
import type { HandlerRegistry } from '../handler-registry'
import type { Store } from '../store'

export function registerBoardHandlers(ipc: HandlerRegistry, store: Store, broadcast: (channel: string, payload: unknown) => void): void {
  const requireWorkspace = (workspaceId: string): void => {
    if (workspaceId !== store.getActiveWorkspace().id) throw new Error('Workspace changed. Retry.')
  }
  const requireProject = (workspaceId: string, projectId: string | null | undefined): void => {
    if (projectId && !store.getProjects(workspaceId).some((project) => project.id === projectId)) throw new Error('Project not found')
  }
  const changed = (change: BoardCardChange): void => broadcast('board:changed', change)
  const saved = (card: BoardCard): BoardCard => {
    changed({ workspaceId: card.workspaceId, id: card.id, card })
    return card
  }

  ipc.handle('board:list', (workspaceId) => {
    requireWorkspace(workspaceId)
    return store.getBoardCards(workspaceId)
  })
  ipc.handle('board:create', ({ description = '', ...input }) => {
    requireWorkspace(input.workspaceId)
    requireProject(input.workspaceId, input.projectId)
    return saved(store.createBoardCard({ ...input, description }))
  })
  ipc.handle('board:update', ({ workspaceId, id, ...patch }) => {
    requireWorkspace(workspaceId)
    requireProject(workspaceId, patch.projectId)
    return saved(store.updateBoardCard(workspaceId, id, patch))
  })
  ipc.handle('board:delete', ({ workspaceId, id }) => {
    requireWorkspace(workspaceId)
    store.deleteBoardCard(workspaceId, id)
    changed({ workspaceId, id })
  })
}

import type { HandlerRegistry } from '../handler-registry'
import type { createDesigns } from '../design/designs'

export function registerDesignHandlers(ipc: HandlerRegistry, designs: ReturnType<typeof createDesigns>): void {
  ipc.handle('designs:list', (workspaceId) => designs.list(workspaceId))
  ipc.handle('designs:create', ({ workspaceId, name }) => designs.create(workspaceId, name))
  ipc.handle('designs:rename', ({ workspaceId, designId, name }) => designs.rename(workspaceId, designId, name))
  ipc.handle('designs:delete', ({ workspaceId, designId }) => designs.remove(workspaceId, designId))
  ipc.handle('designs:open', ({ workspaceId, designId }) => designs.open(workspaceId, designId))
  ipc.handle('designs:activity', ({ workspaceId, designId }) => designs.activity(workspaceId, designId))
  ipc.handle('designs:canvas', ({ workspaceId, designId }) => designs.canvas(workspaceId, designId))
  ipc.handle('designs:frame', ({ workspaceId, designId, frameId }) => designs.frameHtml(workspaceId, designId, frameId))
}

import type { HandlerRegistry } from '../handler-registry'
import type { PortForwardManager } from '../port-forwards'
import type { Store } from '../store'

export function registerPortHandlers(ipc: HandlerRegistry, ports: PortForwardManager, store: Store): void {
  ipc.handle('ports:list', () => ports.list())
  ipc.handle('ports:expose', async (input) => {
    if (input.taskId && !store.getTask(input.taskId)) throw new Error('Task not found')
    return ports.expose(input.port, {
      createdBy: input.createdBy ?? 'user',
      publish: input.publish === true,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.label ? { label: input.label.trim() } : {})
    })
  })
  ipc.handle('ports:stop', (input) => ports.stop(input.port))
}

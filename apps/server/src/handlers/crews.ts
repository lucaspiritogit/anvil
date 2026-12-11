import type { HandlerRegistry } from '../handler-registry'
import type { CrewEngine } from '../orchestration/engine'

export function registerCrewHandlers(ipc: HandlerRegistry, crews: CrewEngine): void {
  ipc.handle('crews:get', (taskId: string) => crews.snapshot(taskId))
  ipc.handle('crews:message', (input) => crews.message(input))
  ipc.handle('crews:answer', (input) => crews.answer(input))
}

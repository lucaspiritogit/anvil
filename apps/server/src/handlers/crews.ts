import type { HandlerRegistry } from '../handler-registry'
import type { CrewEngine } from '../orchestration/engine'
import { crewSkills } from '../orchestration/skills'

export function registerCrewHandlers(ipc: HandlerRegistry, crews: CrewEngine): void {
  ipc.handle('crews:get', (taskId: string) => crews.snapshot(taskId))
  ipc.handle('crews:message', (input) => crews.message(input))
  ipc.handle('crews:answer', (input) => crews.answer(input))
  ipc.handle('crews:choose', (input) => crews.choose(input))
  ipc.handle('crews:pick', (input) => crews.pick(input))
  ipc.handle('crews:resolve', (input) => crews.resolve(input))
  ipc.handle('crews:fix', (input) => crews.fix(input))
  ipc.handle('crews:skills', () => crewSkills())
}

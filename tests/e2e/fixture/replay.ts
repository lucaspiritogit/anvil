import type { Task, TaskEvent } from '@anvil/protocol/types'
import { TASK_EVENT_CATEGORIES } from '@anvil/protocol/types'
import { CONTEXT_COMPACTED } from '@anvil/protocol/task-context'

type Output = Pick<TaskEvent, 'category' | 'text'> & Partial<Pick<TaskEvent, 'id' | 'kind' | 'stream' | 'title'>>
type State = Partial<Pick<Task, 'status' | 'deliveryStatus' | 'contextUsed' | 'contextSize' | 'contextCompacting' | 'factoryRun' | 'error' |
  'inputTokens' | 'cachedTokens' | 'outputTokens' | 'totalTokens' | 'costUsd'>>
type Frame = { after: number; output?: Output; state?: State }
export interface Recording { title: string; prompt: string; frames: Frame[] }

const plan = '1. Keep the selected row visible.\n2. Cover keyboard navigation with a browser test.'
const revised = plan + '\n3. Check compact layouts at 390px.'
const gate = (revision: boolean): Frame => ({
  after: 700,
  state: {
    status: 'pending', deliveryStatus: 'unavailable',
    factoryRun: {
      id: 'builder', revision: 'replay', name: 'Builder', stage: 'plan', gateKind: 'approval',
      waitingFor: revision ? revised : plan,
      ...(revision ? { planRevision: { gate: 'review', original: plan } } : {})
    }
  }
})
const message = (text: string, after = 400): Frame => ({ after, output: { category: 'message', text } })
const done: Frame = { after: 200, state: { status: 'succeeded', deliveryStatus: 'no_changes' } }
const planning = { title: 'Review keyboard navigation', prompt: 'Plan a fix for keyboard navigation in the project list.' }

const usage = (requests: number, contextUsed: number): State => ({
  contextSize: 200000, contextUsed, inputTokens: requests * 61000, cachedTokens: requests * 54000, outputTokens: requests * 1300,
  totalTokens: requests * 62300, costUsd: requests * 0.041
})
const traceTools = [['Read', 'src/projects/project-list.tsx', 900], ['Bash', 'npx vitest run tests/project-list.test.ts', 1400], ['Grep', 'selectedProjectId', 260], ['mcp__browser__snapshot', 'Project list', 700]] as const
const traceSteps = (name: string, count: number, from: number, growth: number, firstRequest: number): Frame[] => Array.from({ length: count }, (_, i) => {
  const [tool, detail, lines] = traceTools[i % traceTools.length]
  const id = name + '-' + i
  return [
    { after: 40, output: { category: 'thinking', text: 'The selection changes before the list reloads, so the identifier may be stale. '.repeat(8) } },
    { after: 40, output: { id: 'tool-use:' + id, category: 'tool_use', text: tool + '\n' + detail } },
    { after: 80, output: { id: 'tool-result:' + id, category: 'tool_result', text: 'const selected = projects.find(item => item.id === id)\n'.repeat(Math.round(lines * (1 + i % 3) / 6)) }, state: usage(firstRequest + i, from + growth * (i + 1)) }
  ] satisfies Frame[]
}).flat()

export const recordings: Record<string, Recording> = {
  approval: {
    ...planning,
    frames: [message('I checked how the project list handles focus. Here is the proposed plan.'), gate(false)]
  },
  'long-task': {
    title: 'Audit package imports', prompt: 'Check each module for unresolved imports and report the result.',
    frames: [
      message('Checking 200 modules across the workspace.'),
      ...Array.from({ length: 200 }, (_, i) => [
        { after: 25, output: { id: 'tool-use:' + i, category: 'tool_use', text: 'Read\nsrc/modules/module-' + (i + 1) + '.ts' } },
        { after: 25, output: { id: 'tool-result:' + i, category: 'tool_result', text: 'import { run } from "./shared"' } },
        { after: 25, output: { category: 'system', text: 'Checked module ' + (i + 1) + ' of 200' } }
      ] satisfies Frame[]).flat(),
      message('All 200 modules resolved successfully.'), done
    ]
  },
  'tool-failure': {
    title: 'Check the build', prompt: 'Run the build and identify the failing step.',
    frames: [
      message('Starting the project build.'),
      { after: 350, output: { id: 'tool-use:build', category: 'tool_use', text: 'Shell\nnpm run build' } },
      { after: 900, output: { id: 'tool-result:build', category: 'error', stream: 'stderr', text: 'src/index.ts(4,1): error TS2304: Cannot find name renderApp.' } },
      { after: 300, state: { status: 'failed', deliveryStatus: 'agent_failed', error: 'Build exited with code 1' } }
    ]
  },
  'factory-revision': {
    ...planning, title: 'Revise the navigation plan',
    frames: [
      message(plan),
      { after: 800, output: { category: 'system', kind: 'delivery', stream: 'system', text: 'You:\nInclude a mobile layout check.' } },
      message('I added a narrow screen verification step.'), gate(true)
    ]
  },
  'context-compaction': {
    title: 'Compact a long session', prompt: 'Continue the investigation and summarize the current findings.',
    frames: [
      { ...message('Reading the selection code and its tests first.'), state: usage(1, 21000) },
      ...traceSteps('before', 24, 21000, 6900, 2),
      { ...message('I have collected the relevant traces.'), state: usage(26, 188000) },
      { after: 800, state: { contextCompacting: true } },
      { after: 1500, output: { category: 'system', text: CONTEXT_COMPACTED, stream: 'system', kind: 'delivery' }, state: { contextCompacting: false, contextUsed: 16400 } },
      ...traceSteps('after', 7, 24000, 6100, 27),
      message('The stale selection comes from the cached project identifier.'), done
    ]
  }
}

export function captureEvents(events: TaskEvent[], sanitize: (text: string) => string): Recording {
  if (!events.length || events.some(event => event.taskId !== events[0].taskId)) throw Error('Select events from one task.')
  const ids = new Map<string, number>()
  return {
    title: 'Captured task', prompt: 'Replay captured agent output.',
    frames: events.map(({ id, ts, category, text, kind, stream }, i) => {
      const prefix = id.match(/^tool-(?:use|result):/)?.[0] ?? ''
      const key = prefix ? 'tool:' + id.slice(prefix.length) : 'event:' + id
      if (!ids.has(key)) ids.set(key, ids.size)
      return {
        after: i ? Math.max(0, ts - events[i - 1].ts) : 0,
        output: { id: prefix + ids.get(key), category, text: sanitize(text), kind, stream }
      }
    })
  }
}

export function parseCapture(json: string): Recording {
  const events: unknown = JSON.parse(json)
  if (!Array.isArray(events) || events.length > 50000 || !events.every(event => event && typeof event.id === 'string' &&
    typeof event.taskId === 'string' && Number.isSafeInteger(event.ts) && event.ts >= 0 &&
    ['output', 'delivery', 'did_not_commit'].includes(event.kind) && ['stdout', 'stderr', 'system'].includes(event.stream) &&
    TASK_EVENT_CATEGORIES.includes(event.category) && typeof event.text === 'string')) {
    throw Error('Expected a JSON array of up to 50,000 task events.')
  }
  return captureEvents(events, text => text)
}

export function loadRecording(recording: Recording, base: Task, start: number) {
  let task: Task = {
    ...base, title: recording.title, prompt: recording.prompt, startedAt: start, endedAt: undefined,
    status: 'running', deliveryStatus: 'working', sessionId: 'replay', branchName: undefined
  }
  const initial = task
  let elapsed = 0
  const frames = recording.frames.map(({ after, output, state }, index) => {
    if (!Number.isSafeInteger(after) || after < 0) throw Error('Invalid replay delay.')
    elapsed += after
    const ts = start + elapsed
    const event: TaskEvent | undefined = output && {
      id: 'frame-' + index, kind: 'output', stream: 'stdout', ...output, taskId: task.id, ts
    }
    if (state) task = { ...task, ...state, ...(state.status ? { endedAt: state.status === 'running' ? undefined : ts } : {}) }
    return { at: elapsed, event, task: state ? task : undefined }
  })
  return { initial, frames }
}

export function replayPlayer(frames: ReturnType<typeof loadRecording>['frames'], publish: (frame: typeof frames[number], position: number) => void) {
  let position = 0
  let elapsed = 0
  let speed = 1
  let timer: ReturnType<typeof setTimeout> | undefined
  let started = 0
  function pause() {
    if (timer === undefined) return
    elapsed += (performance.now() - started) * speed
    clearTimeout(timer)
    timer = undefined
  }
  function play(rate: number) {
    if (!Number.isFinite(rate) || rate <= 0) throw Error('Invalid replay speed.')
    pause()
    speed = rate
    started = performance.now()
    const tick = () => {
      const now = elapsed + (performance.now() - started) * speed
      while (position < frames.length && frames[position].at <= now) publish(frames[position], ++position)
      timer = position < frames.length ? setTimeout(tick, Math.min(2147483647, (frames[position].at - now) / speed)) : undefined
    }
    tick()
  }
  function step() {
    pause()
    if (position === frames.length) return
    elapsed = frames[position].at
    publish(frames[position], ++position)
  }
  return { play, pause, step }
}

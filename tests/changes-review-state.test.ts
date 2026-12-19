import { describe, expect, test } from 'vitest'
import { parsePatchFiles } from '@pierre/diffs'
import type { Task } from '@anvil/protocol/types'
import { hasPartialTaskDiff } from '@anvil/protocol/task-checkout'
import {
  changesEmptyState,
  childTasksWithChanges,
  latestStep,
  fileChangeKind,
  fileLineStats,
  jumpToFile,
  fileFingerprint,
  unviewedTarget,
  loadViewed,
  patchKey,
  reviewProgress,
  saveViewed,
  splitPath,
  withMember,
  type ViewedStorage
} from '../apps/web/src/components/changes/review-state'

const makeTask = (patch: Partial<Task> = {}): Task => ({
  workspaceId: 'ws-1',
  id: 'task-1',
  projectId: 'proj-a',
  title: 'Task',
  prompt: 'Prompt',
  agentId: 'codex',
  agentLabel: 'Codex',
  cwd: '/tmp/proj-a',
  status: 'succeeded',
  deliveryStatus: 'no_changes',
  startedAt: 100,
  endedAt: 200,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  filesChanged: 0,
  additions: 0,
  deletions: 0,
  ...patch
})

const memoryStorage = (): ViewedStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) }
}

const PATCH = [
  'diff --git a/src/new.ts b/src/new.ts',
  'new file mode 100644',
  'index 0000000..1111111',
  '--- /dev/null',
  '+++ b/src/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const a = 1',
  '+export const b = 2',
  'diff --git a/src/edit.ts b/src/edit.ts',
  'index 2222222..3333333 100644',
  '--- a/src/edit.ts',
  '+++ b/src/edit.ts',
  '@@ -1,3 +1,3 @@',
  ' const keep = true',
  '-const old = 1',
  '+const next = 2',
  ' export { keep }',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  'index 4444444..0000000',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1,3 +0,0 @@',
  '-one',
  '-two',
  '-three',
  'diff --git a/src/before.ts b/src/after.ts',
  'similarity index 100%',
  'rename from src/before.ts',
  'rename to src/after.ts',
  ''
].join('\n')

const files = () => parsePatchFiles(PATCH).flatMap((parsed) => parsed.files)

describe('changesEmptyState', () => {
  test('shows the diff for reviewable, shipped and running tasks with a preview', () => {
    expect(changesEmptyState(makeTask({ deliveryStatus: 'reviewable' }))).toBe('diff')
    expect(changesEmptyState(makeTask({ deliveryStatus: 'approved' }))).toBe('diff')
    expect(changesEmptyState(makeTask({ status: 'running', deliveryStatus: 'working', baseCommit: 'a', headCommit: 'b', filesChanged: 2 }))).toBe('diff')
    expect(changesEmptyState(makeTask({ kind: 'session', deliveryStatus: 'reviewable' }))).toBe('diff')
  })

  test('points sessions at their child tasks', () => {
    expect(changesEmptyState(makeTask({ kind: 'session', status: 'running', deliveryStatus: 'working' }))).toBe('session')
    expect(changesEmptyState(makeTask({ deliveryStatus: 'no_changes' }), [{ parentTaskId: 'task-1' }])).toBe('session')
    expect(changesEmptyState(makeTask(), [{ parentTaskId: 'other' }])).toBe('no_changes')
  })

  test('reports running tasks with no diff yet', () => {
    expect(changesEmptyState(makeTask({ status: 'running', deliveryStatus: 'working' }))).toBe('running')
    expect(changesEmptyState(makeTask({ status: 'succeeded', deliveryStatus: 'finalizing' }))).toBe('running')
    expect(changesEmptyState(makeTask({ status: 'succeeded', deliveryStatus: 'did_not_commit' }))).toBe('running')
  })

  test('reports pending tasks as idle', () => {
    expect(changesEmptyState(makeTask({ status: 'pending', deliveryStatus: 'preparing' }))).toBe('idle')
  })

  test('reports finished tasks without changes', () => {
    expect(changesEmptyState(makeTask({ deliveryStatus: 'no_changes' }))).toBe('no_changes')
    expect(changesEmptyState(makeTask({ checkoutMode: 'local', deliveryStatus: 'unavailable' }))).toBe('no_changes')
  })

  test('reports failed and cancelled tasks', () => {
    expect(changesEmptyState(makeTask({ status: 'failed', deliveryStatus: 'agent_failed' }))).toBe('failed')
    expect(changesEmptyState(makeTask({ status: 'cancelled', deliveryStatus: 'agent_failed' }))).toBe('failed')
    expect(changesEmptyState(makeTask({ status: 'succeeded', deliveryStatus: 'agent_failed' }))).toBe('failed')
  })

  test('reports paused tasks with an error as failed', () => {
    expect(changesEmptyState(makeTask({ status: 'pending', deliveryStatus: 'agent_failed', error: 'Interrupted by app restart' }))).toBe('failed')
    expect(changesEmptyState(makeTask({ status: 'pending', deliveryStatus: 'preparing', error: '  ' }))).toBe('idle')
  })

  test('falls back to unavailable', () => {
    expect(changesEmptyState(makeTask({ deliveryStatus: 'unavailable' }))).toBe('unavailable')
    expect(changesEmptyState(makeTask({ deliveryStatus: 'failed' }))).toBe('unavailable')
  })
})

describe('childTasksWithChanges', () => {
  test('keeps only direct children that changed files', () => {
    const session = makeTask({ id: 'session-1', kind: 'session' })
    const tasks = [
      session,
      makeTask({ id: 'a', parentTaskId: 'session-1', filesChanged: 3 }),
      makeTask({ id: 'b', parentTaskId: 'session-1', filesChanged: 0 }),
      makeTask({ id: 'c', parentTaskId: 'other', filesChanged: 2 }),
      makeTask({ id: 'd', filesChanged: 5 }),
      makeTask({ id: 'e', parentTaskId: 'session-1', filesChanged: 1 }),
      makeTask({ id: 'f', parentTaskId: 'session-1', filesChanged: 0, additions: 4 })
    ]
    expect(childTasksWithChanges(session, tasks).map((task) => task.id)).toEqual(['a', 'e', 'f'])
    expect(childTasksWithChanges(session, [session])).toEqual([])
  })
})

describe('hasPartialTaskDiff', () => {
  test('loads a partial diff only for stopped tasks with recorded changes', () => {
    const commits = { baseCommit: 'a', headCommit: 'b', filesChanged: 2 }
    expect(hasPartialTaskDiff(makeTask({ status: 'failed', deliveryStatus: 'agent_failed', ...commits }))).toBe(true)
    expect(hasPartialTaskDiff(makeTask({ status: 'pending', deliveryStatus: 'agent_failed', error: 'boom', ...commits }))).toBe(true)
    expect(hasPartialTaskDiff(makeTask({ status: 'failed', deliveryStatus: 'agent_failed', ...commits, filesChanged: 0 }))).toBe(false)
    expect(hasPartialTaskDiff(makeTask({ status: 'failed', deliveryStatus: 'agent_failed' }))).toBe(false)
    expect(hasPartialTaskDiff(makeTask({ status: 'succeeded', deliveryStatus: 'no_changes', ...commits }))).toBe(false)
    expect(hasPartialTaskDiff(makeTask({ status: 'pending', deliveryStatus: 'preparing', ...commits }))).toBe(false)
    expect(hasPartialTaskDiff(makeTask({ status: 'cancelled', deliveryStatus: 'agent_failed', checkoutMode: 'local', reviewPaths: ['a.ts'] }))).toBe(true)
  })
})

describe('latestStep', () => {
  test('names the running tool and keeps the last message as detail', () => {
    expect(latestStep({ lastMessage: '  Patching auth  ' }, { category: 'tool_use', text: 'Bash\nnpm test' }))
      .toEqual({ label: 'Running Bash', detail: 'Patching auth' })
  })

  test('falls back to a generic label', () => {
    expect(latestStep({})).toEqual({ label: 'Working', detail: undefined })
    expect(latestStep({ lastMessage: '' }, { category: 'thinking', text: '' }).label).toBe('Thinking')
  })
})

describe('file stats', () => {
  test('detects added, modified, deleted and renamed files', () => {
    expect(files().map((file) => [file.name, fileChangeKind(file)])).toEqual([
      ['src/new.ts', 'A'],
      ['src/edit.ts', 'M'],
      ['src/gone.ts', 'D'],
      ['src/after.ts', 'R']
    ])
  })

  test('counts added and deleted lines', () => {
    expect(files().map(fileLineStats)).toEqual([
      { additions: 2, deletions: 0 },
      { additions: 1, deletions: 1 },
      { additions: 0, deletions: 3 },
      { additions: 0, deletions: 0 }
    ])
  })
})

describe('review progress', () => {
  test('counts only viewed files that are still in the diff', () => {
    const list = [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }]
    expect(reviewProgress(list, new Set(['a', 'c', 'gone']))).toEqual({ viewed: 2, total: 4, fraction: 0.5 })
    expect(reviewProgress([], new Set())).toEqual({ viewed: 0, total: 0, fraction: 0 })
  })
})

describe('viewed persistence', () => {
  test('round-trips viewed files for the same patch', () => {
    const storage = memoryStorage()
    const key = patchKey(PATCH)
    saveViewed('task-1', key, new Set(['src/new.ts', 'src/edit.ts']), storage)
    expect([...loadViewed('task-1', key, storage)].sort()).toEqual(['src/edit.ts', 'src/new.ts'])
    expect(loadViewed('task-2', key, storage).size).toBe(0)
  })

  test('resets when the patch changes', () => {
    const storage = memoryStorage()
    saveViewed('task-1', patchKey(PATCH), new Set(['src/new.ts']), storage)
    const changed = patchKey(`${PATCH}\n+more`)
    expect(changed).not.toBe(patchKey(PATCH))
    expect(loadViewed('task-1', changed, storage).size).toBe(0)
  })

  test('ignores corrupt or missing storage', () => {
    const storage = memoryStorage()
    storage.data.set('anvil.changesViewed.task-1', '{not json')
    expect(loadViewed('task-1', 'k', storage).size).toBe(0)
    expect(loadViewed('task-1', 'k', null).size).toBe(0)
    expect(() => saveViewed('task-1', 'k', new Set(['a']), null)).not.toThrow()
  })
})

describe('file list helpers', () => {
  test('splits a path into a dimmed directory and a basename', () => {
    expect(splitPath('src/components/App.tsx')).toEqual({ dir: 'src/components/', base: 'App.tsx' })
    expect(splitPath('README.md')).toEqual({ dir: '', base: 'README.md' })
  })

  test('adds and removes set members without mutating', () => {
    const start = new Set(['a'])
    expect([...withMember(start, 'b', true)]).toEqual(['a', 'b'])
    expect([...withMember(start, 'a', false)]).toEqual([])
    expect([...start]).toEqual(['a'])
  })
})

test('only modified file fingerprints change and navigation wraps past viewed files', () => {
  const files = parsePatchFiles(PATCH)[0].files
  const updated = parsePatchFiles(PATCH.replace('const next = 2', 'const next = 3'))[0].files
  expect(fileFingerprint(files[0])).toBe(fileFingerprint(updated[0]))
  expect(fileFingerprint(files[1])).not.toBe(fileFingerprint(updated[1]))
  const viewed = new Set([files[1].name])
  expect(unviewedTarget(files, viewed, files[0].name, 1)).toBe(files[2].name)
  expect(unviewedTarget(files, viewed, files[0].name, -1)).toBe(files.at(-1)?.name)
  expect(unviewedTarget(files, new Set(files.map(file => file.name)), undefined, 1)).toBeUndefined()
})

describe('jumpToFile', () => {
  const list = [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }]

  test('renders up to the target file', () => {
    expect(jumpToFile(list, 'e', { rendered: 2, collapsed: new Set(), viewed: new Set() })?.rendered).toBe(5)
    expect(jumpToFile(list, 'a', { rendered: 3, collapsed: new Set(), viewed: new Set() })?.rendered).toBe(3)
  })

  test('expands a collapsed file that is not viewed', () => {
    const collapsed = new Set(['b', 'c'])
    expect([...jumpToFile(list, 'b', { rendered: 5, collapsed, viewed: new Set() })!.collapsed]).toEqual(['c'])
  })

  test('keeps viewed files collapsed', () => {
    const collapsed = new Set(['b'])
    expect(jumpToFile(list, 'b', { rendered: 5, collapsed, viewed: new Set(['b']) })!.collapsed).toBe(collapsed)
  })

  test('ignores files outside the diff', () => {
    expect(jumpToFile(list, 'z', { rendered: 1, collapsed: new Set(), viewed: new Set() })).toBeNull()
  })
})

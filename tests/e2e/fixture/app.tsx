import { DEFAULT_CREW_DEFAULTS } from '@anvil/protocol/crews'
import { pageTaskEvents } from './task-events'
import { fixtureAccounts } from './accounts'
import React, { useState } from 'react'
import { useTaskIssues } from '../../../apps/web/src/hooks/use-task-issues'
import { createRoot } from 'react-dom/client'
import type { AnalyticsRange, WorkspaceAnalytics, Workspace, WorkspacePreferences, WorkspaceSnapshot, Project, Task, TaskIssueSnapshot, TaskComment, TaskDiff, TaskEvent, TaskMergeAndPushPreview, TaskMergeConflict, TaskMergeConflictSnapshot, TaskMergePreview, TaskPushPreview, BranchSyncStatus, PullRequestPreview, PullRequestField, Settings, Wallpaper, ProviderModelList, ConnectionsStatus, ConnectionsConfigure, TaskResultNotice, TaskResultNoticeChange } from '@anvil/protocol/types'
import { DEFAULT_KEYBINDINGS } from '@anvil/protocol/keybindings'
import { DEFAULT_DIFF_THEMES } from '@anvil/protocol/diff-themes'
import { canSettleTask } from '@anvil/protocol/task-settlement'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import { DesignPdfUnavailableError } from '@anvil/protocol/browser-host'
import type { Design, DesignCanvas, DesignFrame, DesignFramePatch, DesignSelection } from '@anvil/protocol/design'
import type { DesktopMachine, DesktopServerConnectionState } from '@anvil/protocol/desktop-requests'
import { serverAddress, type ServerTarget } from '@anvil/protocol/server-address'
import type { ServerUpdateState } from '@anvil/protocol/server-updates'
import { useStore } from '../../../apps/web/src/state/store'
import '../../../apps/web/src/styles.css'

// Only the Electron bridge is replaced. Tests interact with the real App through Playwright.
const noop = () => {}
const subscribe = () => noop
const query = new URLSearchParams(location.search)
let failFirstSnapshot = query.has('snapshotFailure')

// Mirror the preload readiness latch: buffer the signal so a late App effect
// still observes it, and schedule delivery asynchronously so the skeleton can
// paint before the shell swaps in.
type AppReadiness = { ok: true } | { ok: false; message: string }
let readiness: AppReadiness | null = null
const readinessHandlers = new Set<(readiness: AppReadiness) => void>()
const deliverReadiness = (value: AppReadiness): void => {
  readiness = value
  for (const handler of [...readinessHandlers]) handler(value)
}
const subscribeReadiness = (handler: (readiness: AppReadiness) => void): (() => void) => {
  readinessHandlers.add(handler)
  if (readiness) handler(readiness)
  return () => { readinessHandlers.delete(handler) }
}
const now = Date.now()
let projects: Project[] = ['Anvil', 'Workbench'].map((name, index) => ({
  id: `project-${index}`, name, path: `/tmp/${name.toLowerCase()}`, createdAt: now,
  monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github',
  ...(query.has('checks') ? { checkCommand: 'npm run typecheck && npm test' } : {})
}))
const base: Task = {
  workspaceId: 'default',
  id: 'approved', projectId: projects[0].id, title: 'Polish task cards', prompt: 'Polish task cards',
  agentId: 'codex', agentLabel: 'Codex', status: 'succeeded', deliveryStatus: 'approved',
  startedAt: now - 60 * 60 * 1000, endedAt: now - 30 * 60 * 1000, reviewedAt: now,
  inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedTokens: 0, costUsd: 0,
  cwd: projects[0].path, filesChanged: 1, additions: 1, deletions: 0, branchName: 'anvil/polish-task-cards'
}
let tasks: Task[] = [
  { ...base, id: 'running', title: 'Build streaming support', prompt: 'Build streaming support', status: 'running', deliveryStatus: 'working', endedAt: undefined, reviewedAt: undefined },
  { ...base, id: 'review', title: 'Review sidebar changes', prompt: 'Keep the task list readable and preserve the existing keyboard shortcuts.', deliveryStatus: 'reviewable', reviewedAt: undefined, filesChanged: 2, additions: 3, deletions: 1, baseBranch: 'main', model: 'gpt-5' },
  base,
  { ...base, id: 'output', title: 'Layout test task', prompt: query.has('longPrompt') ? 'A long task description\n'.repeat(100) : 'Layout test task', projectId: projects[1].id, deliveryStatus: 'no_changes', reviewedAt: undefined, filesChanged: 0, additions: 0, deletions: 0 },
  { ...base, id: 'failed', title: 'Retry provider setup', prompt: 'Retry provider setup', projectId: projects[1].id, status: 'failed', deliveryStatus: 'agent_failed', reviewedAt: undefined },
  { ...base, id: 'settled', title: 'Clean up old logs', prompt: 'Clean up old logs', settledAt: now - 60000 }
]
if (query.has('usage')) {
  tasks = tasks.map((task) => task.id === 'approved'
    ? { ...task, startedAt: now, inputTokens: 126268, outputTokens: 1759, totalTokens: 128027, costUsd: 12.34 }
    : task)
}
if (query.has('contextUsage')) {
  tasks = tasks.map((task) => ({ ...task, sessionId: 'fixture-session', contextUsed: 142000, contextSize: 213000 }))
}
if (query.has('taskUsage')) {
  tasks = tasks.map((task) => task.id === 'output'
    ? { ...task, inputTokens: 688809, outputTokens: 3639, cachedTokens: 638208, totalTokens: 692448 }
    : task)
}
if (query.has('steering')) {
  tasks = tasks.map((task) => task.id === 'output' ? {
    ...task, sessionId: query.has('noSession') ? undefined : 'latest-session', model: 'task-model',
    ...(query.has('pending') ? { status: 'pending', deliveryStatus: 'agent_failed' } : {}),
    ...(query.has('running') ? { status: 'running', deliveryStatus: 'working', endedAt: undefined } : {}),
    ...(query.has('unsupported') ? { agentId: 'legacy-cli', agentLabel: 'Legacy CLI' } : {}),
    ...(query.has('agent') ? { agentId: query.get('agent')!, agentLabel: query.get('agent')! } : {}),
    ...(query.has('queued') ? { promptQueue: [
      { id: 'queued-1', message: 'Also update the README with the new keyboard shortcuts once the tests pass', queuedAt: Date.now() - 60_000 },
      { id: 'queued-2', message: 'Run the e2e suite', queuedAt: Date.now() - 30_000 }
    ] } : {})
  } : task)
}
if (query.has('cancelled')) {
  tasks = tasks.map((task) => task.id === 'failed' ? { ...task, status: 'cancelled' as const } : task)
}
if (query.has('openPr')) {
  tasks = tasks.map((task) => task.id === 'review'
    ? { ...task, pullRequest: { number: 42, url: 'https://github.com/developer/anvil/pull/42' } }
    : task)
}
if (query.has('multiArchived')) {
  tasks = [
    ...tasks,
    { ...base, id: 'settled-workbench', projectId: projects[1].id, title: 'Trim workbench cache', prompt: 'Trim workbench cache', settledAt: now - 30000 }
  ]
}
tasks = tasks.map((task) => ({ ...task, branchName: `anvil/${task.id === 'approved' ? 'polish-task-cards' : task.id}` }))
if (query.has('demo')) tasks = []
const issueSnapshots: Record<string, TaskIssueSnapshot | null> = {}
window.addEventListener('fixture:issues', (event) => {
  const { taskId, snapshot } = (event as CustomEvent<{ taskId: string; snapshot: TaskIssueSnapshot | null }>).detail
  issueSnapshots[taskId] = snapshot
})
if (query.has('manyProjects')) {
  projects = [...projects, ...Array.from({ length: 150 }, (_, index) => ({
    ...projects[0], id: `extra-${index}`, name: index < 2 ? 'Duplicate' : `Project ${index}`,
    path: `/tmp/organization/${'long-directory/'.repeat(5)}repository-${index}`
  }))]
}
if (query.has('noProjects')) { projects = []; tasks = [] }
window.addEventListener('fixture:remove-project', (event) => {
  const id = (event as CustomEvent<string>).detail
  projects = projects.filter((project) => project.id !== id)
  window.dispatchEvent(new CustomEvent('fixture:projects-changed', { detail: projects }))
})
const updates = new Set<(task: Task) => void>()
const update = (task: Task): Task => {
  tasks = tasks.map((item) => item.id === task.id ? task : item)
  updates.forEach((listener) => listener(task))
  return task
}
window.addEventListener('fixture:task-updated', (event) => update((event as CustomEvent<Task>).detail))
const reviewDiff: TaskDiff = {
  commits: [{ sha: '1234567890abcdef', subject: 'Update sidebar spacing' }, { sha: 'abcdef1234567890', subject: 'Document review behavior' }],
  patch: `diff --git a/src/sidebar.ts b/src/sidebar.ts
index 1111111..2222222 100644
--- a/src/sidebar.ts
+++ b/src/sidebar.ts
@@ -1,3 +1,4 @@
 export const sidebar = {
-  spacing: 8
+  spacing: 12,
+  showBranch: true
 }
diff --git a/README.md b/README.md
index 3333333..4444444 100644
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Anvil
+Review the final task diff before approving.
` + (query.has('risky') ? `diff --git a/apps/server/src/db/migrations/20261104_add_flags/migration.sql b/apps/server/src/db/migrations/20261104_add_flags/migration.sql
new file mode 100644
--- /dev/null
+++ b/apps/server/src/db/migrations/20261104_add_flags/migration.sql
@@ -0,0 +1 @@
+ALTER TABLE \`tasks\` ADD \`flags\` text;
diff --git a/package-lock.json b/package-lock.json
index 5555555..6666666 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,2 +1,2 @@
 {
-  "version": "1.0.0"
+  "version": "1.0.1"
diff --git a/.env.production b/.env.production
new file mode 100644
--- /dev/null
+++ b/.env.production
@@ -0,0 +1 @@
+API_URL=https://example.invalid
` : '')
}
let githubTokenConfigured = false
let comments: TaskComment[] = []
let diffRequests = 0
const conflictFiles = (): TaskMergeConflictSnapshot['files'] => [
  {
    path: 'src/sidebar.ts', status: 'both_modified', stages: [1, 2, 3], support: 'text', contentsHash: 'sidebar-1',
    contents: 'export const spacing =\n<<<<<<< HEAD\n12\n=======\n16\n>>>>>>> anvil/review\n'
  },
  {
    path: 'README.md', status: 'both_modified', stages: [1, 2, 3], support: 'text', contentsHash: 'readme-1',
    contents: '# Anvil\n<<<<<<< HEAD\nResolve locally.\n=======\nResolve in the task.\n>>>>>>> anvil/review\n'
  },
  ...(query.has('conflictUnsupported')
    ? [{ path: 'public/logo.png', status: 'both_modified' as const, stages: [1, 2, 3] as (1 | 2 | 3)[], support: 'unsupported' as const, reason: 'binary' as const }]
    : [])
]
let activeConflict: TaskMergeConflict | null = null
let activeConflictFiles = conflictFiles()
let conflictReads = 0
window.mergeConflictTest = {
  saves: [], fixes: [], completions: [], aborts: [],
  resolve: () => {
    const task = tasks.find((entry) => entry.id === activeConflict?.taskId)
    if (!task) return
    activeConflict = null
    update({ ...task, deliveryStatus: 'approved', mergeConflict: undefined, reviewedAt: Date.now() })
  }
}
const conflictSnapshot = (): TaskMergeConflictSnapshot => ({
  id: activeConflict!.id,
  taskId: activeConflict!.taskId,
  sourceBranch: activeConflict!.sourceBranch,
  targetBranch: activeConflict!.targetBranch,
  requestedAction: activeConflict!.requestedAction,
  files: structuredClone(activeConflictFiles),
  canComplete: activeConflictFiles.length === 0
})
const beginConflict = (taskId: string, requestedAction: TaskMergeConflict['requestedAction']): Task => {
  const task = tasks.find((entry) => entry.id === taskId)!
  if (!task.projectId) throw new Error('A merge requires a project')
  activeConflictFiles = conflictFiles()
  conflictReads = 0
  activeConflict = {
    id: 'fixture-conflict', taskId, workspaceId: task.workspaceId, projectId: task.projectId,
    repositoryRoot: '/tmp/anvil', sourceBranch: task.branchName!, targetBranch: 'user-current',
    sourceCommit: 'source-head', targetCommit: 'target-head', mergeHeadCommit: 'source-head',
    conflictedFiles: activeConflictFiles.map((file) => file.path), requestedAction, createdAt: Date.now()
  }
  return update({ ...task, deliveryStatus: 'merge_conflict', mergeConflict: activeConflict, reviewedAt: undefined, deliveryError: undefined })
}
const crewHistory = (taskId: string, size: number): TaskEvent[] => Array.from({ length: size }, (_, index): TaskEvent => {
  const workerId = `worker-${index % 4}`
  const common = { taskId, ts: now - (size - index) * 1000, stream: 'stdout' as const, kind: 'output' as const, workerId }
  const step = index % 6
  if (step === 0) return { ...common, id: `crew-${index}`, category: 'thinking', text: `Considering step ${index}.\n\n${'The agent weighs **several** options and reads `apps/web/src/state/store.ts` again. '.repeat(6)}` }
  if (step === 1 || step === 3) return { ...common, id: `tool-use:crew-${index}`, category: 'tool_use', text: `Bash\nrg -n "pattern-${index}" apps packages --glob "*.ts"` }
  if (step === 2 || step === 4) return { ...common, id: `tool-result:crew-${index - 1}`, category: 'tool_result', text: Array.from({ length: Number(query.get('crewResultLines') ?? 400) }, (_, line) => `apps/web/src/components/File${line}.tsx:${line}: const value${line} = compute(${index}, ${line}) // ${'x'.repeat(60)}`).join('\n') }
  return { ...common, id: `crew-${index}`, category: 'message', text: `## Progress ${index}\n\n${Array.from({ length: 12 }, (_, line) => `- Updated [File${line}.tsx](apps/web/src/components/File${line}.tsx:${line}) so that \`value${line}\` is **memoized** and _stable_ across renders, see https://example.com/docs/${line}`).join('\n')}\n\n| File | Change | Notes |\n| --- | --- | --- |\n${Array.from({ length: 8 }, (_, line) => `| \`File${line}.tsx\` | +${line} −${line} | ${'note '.repeat(6)} |`).join('\n')}\n\n\`\`\`ts\n${Array.from({ length: 20 }, (_, line) => `const value${line} = compute(${line})`).join('\n')}\n\`\`\`` }
})
const events = (taskId: string): TaskEvent[] => {
  if (query.has('crewHistory')) return crewHistory(taskId, Number(query.get('crewHistory')))
  if (query.has('historySize')) return Array.from({ length: Number(query.get('historySize')) }, (_, index) => ({
    id: `history-${index + 1}`, taskId, ts: index, stream: 'stdout', kind: 'output', category: 'message',
    text: `History row ${index + 1}`
  }))
  if (taskId === 'review') return [
    { id: 'review-user', taskId, ts: now - 2000, stream: 'system', kind: 'output', category: 'system', text: 'You:\nKeep existing keyboard shortcuts working.' },
    { id: 'review-agent', taskId, ts: now - 1000, stream: 'stdout', kind: 'output', category: 'message', text: 'The sidebar spacing is updated. Keyboard shortcuts are unchanged and the changes are ready for review.' },
    ...(query.has('crewEvents') ? [
      { id: 'crew-builder', taskId, ts: now - 900, stream: 'stdout' as const, kind: 'output' as const, category: 'message' as const, workerId: 'builder', text: 'Added the limiter and wired it into the export route.' },
      { id: 'crew-security', taskId, ts: now - 800, stream: 'stdout' as const, kind: 'output' as const, category: 'message' as const, workerId: 'security', text: 'The counters live in memory, so a restart clears every limit.' }
    ] : [])
  ]
  if (taskId !== 'output' || query.has('emptyOutput')) return []
  if (query.has('tools')) return [
    { id: 'tool-use:first', taskId, ts: 0, stream: 'stdout', kind: 'output', category: 'tool_use', text: 'Shell\npwd && rg --files' },
    { id: 'tool-result:first', taskId, ts: 1, stream: 'stdout', kind: 'output', category: 'tool_result', text: '/tmp/project\nfirst.ts\nsecond.ts' }
  ]
  return Array.from({ length: 300 }, (_, index) => ({
    id: String(index), taskId, ts: index, stream: 'stdout', kind: 'output', category: 'message',
    text: `Output ${index}: ${'long-token'.repeat(80)}`
  }))
}

const eventHistories = new Map<string, TaskEvent[]>()
const deliveryFailure = (taskId: string, label: string, message: string): Error => {
  window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: `delivery-failure-${Date.now()}`, taskId, ts: Date.now(), stream: 'system', kind: 'delivery', category: 'error', text: `${label}: ${message}`
  } satisfies TaskEvent }))
  return new Error(message)
}

const taskHistory = (taskId: string): TaskEvent[] => {
  if (!eventHistories.has(taskId)) eventHistories.set(taskId, events(taskId).map((event, index) => ({ ...event, sequence: index + 1 })))
  return eventHistories.get(taskId)!
}

let releaseOutput: ((fail: boolean) => void) | null = null
window.outputTest = {
  hold: false,
  failNext: query.has('outputFailure'),
  requests: [],
  release: (fail = false) => { releaseOutput?.(fail); releaseOutput = null }
}

let settings: Settings = { memoryEnabled: false, memoryEmbeddingModel: 'mxbai-embed-large', ollamaBaseUrl: 'http://localhost:11434/v1', fontSize: 14, overviewBackgroundMode: 'color', overviewBackgroundColor: '#0c0d10', overviewWallpaperId: null, defaultAgentId: 'codex', defaultModel: '', caffeineMode: false, allowOtherDevices: false, tailscaleHttps: false, tailscaleHttpsPort: 443, keybindings: DEFAULT_KEYBINDINGS, diffThemes: DEFAULT_DIFF_THEMES, crewDefaults: DEFAULT_CREW_DEFAULTS }

const fixtureDesign: { design: Design; canvas: DesignCanvas; html: Record<string, string> } | null = query.has('design') ? {
  design: { id: 'design-1', workspaceId: 'default', projectId: null, name: 'Fixture design', createdAt: 0 },
  canvas: {
    pages: [{ id: 'page-1', name: 'Page 1' }, ...(query.get('design') === 'transfer' ? [{ id: 'page-2', name: 'Settings page' }] : [])],
    frames: query.get('design') === 'layout' ? [
      { id: 'layout', name: 'Layout', page: 'page-1', file: 'frames/layout.html', width: 400, height: 320, x: 0, y: 0 },
      { id: 'baseline', name: 'Baseline', page: 'page-1', file: 'frames/baseline.html', width: 400, height: 320, x: 480, y: 0, locked: true }
    ] : query.get('design') === 'editing' ? [
      { id: 'editor', name: 'Editor', page: 'page-1', file: 'frames/editor.html', width: 400, height: 320, x: 0, y: 0 },
      { id: 'baseline', name: 'Baseline', page: 'page-1', file: 'frames/baseline.html', width: 400, height: 320, x: 480, y: 0, locked: true }
    ] : [
      { id: 'home', name: 'Home', page: 'page-1', file: 'frames/home.html', width: 400, height: 320, x: 0, y: 0 },
      { id: 'pricing', name: 'Pricing', page: 'page-1', file: 'frames/pricing.html', width: 400, height: 320, x: 480, y: 0 },
      ...(query.get('design') === 'restricted' ? [{ id: 'baseline', name: 'Baseline', page: 'page-1', file: 'frames/baseline.html', width: 400, height: 200, x: 0, y: 420, locked: true }] : []),
      ...(query.get('design') === 'transfer' ? [{ id: 'settings', name: 'Settings', page: 'page-2', file: 'frames/app/settings.html', width: 390, height: 600, x: 40, y: -60 }] : [])
    ]
  },
  html: {
    layout: `<!doctype html>
<html>
<head><style>
  body { margin: 0; padding: 16px; font: 14px sans-serif }
  #row { display: flex; gap: 8px; padding: 8px; background: #eee }
  #row > div, #stack > div { width: 80px; height: 40px; background: #9cf }
  #stack { margin-top: 12px; padding: 8px; background: #ddd }
  #stage { position: relative; height: 70px; margin: 12px 0; background: #f4f4f4 }
  #pin { position: absolute; left: 20px; top: 10px; width: 60px; height: 30px; background: #fc9 }
  #corner { position: absolute; right: 10px; bottom: 10px; width: 40px; height: 20px; background: #c9f }
  #grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin-top: 8px }
  #grid > div { height: 16px; background: #cfc; font-size: 11px }
</style></head>
<body>
  <div id="row">
    <div id="one">One</div>
    <div id="two">Two</div>
  </div>
  <div id="stack">
    <div id="three">Three</div>
  </div>
  <div id="stage">
    <div id="pin">Pin</div>
    <div id="corner">Corner</div>
  </div>
  <anvil-use component="button" id="cta">Buy now</anvil-use>
  <div id="grid">
    <div id="g1">G1</div>
    <div id="g2">G2</div>
    <div id="g3">G3</div>
  </div>
</body>
</html>
`,
    editor: `<!doctype html>
<html>
<head><style>body { margin: 0; padding: 16px; font: 14px sans-serif } pre { white-space: pre-wrap }</style></head>
<body>
  <h1 id="title">Editable title</h1>
  <p id="mixed">Plain start <strong id="strong">bold</strong> plain end</p>
  <pre id="notes">Line one</pre>
  <section id="actions">
    <anvil-use component="button" id="cta">Buy now</anvil-use>
  </section>
  <script>
    window.heard = []
    for (const type of ['keydown', 'keyup', 'input', 'click']) document.addEventListener(type, () => window.heard.push(type))
  </script>
</body>
</html>
`,
    home: `<!doctype html><html><head><style>
      body { margin: 0; font: 14px sans-serif; color: #111 }
      main { padding: 16px }
      #counter:hover { background: gold }
    </style></head><body><main id="app">
      <h1 id="title">Fixture home</h1>
      <p id="links"><a id="link" href="pricing.html">Pricing</a> <a id="external" href="https://example.invalid/" target="_blank">External</a> <a id="jump" href="#signup">Jump</a></p>
      <button id="counter" type="button">Clicked 0</button>
      <form id="signup" action="/submitted"><input id="email" name="email" value="dev@example.com"><button id="send" type="submit">Send</button></form>
      <p id="state">idle</p>
    </main><script>
      let clicks = 0
      let submits = 0
      const counter = document.getElementById('counter')
      counter.addEventListener('click', () => { clicks += 1; counter.textContent = 'Clicked ' + clicks })
      document.getElementById('signup').addEventListener('submit', () => { submits += 1; document.getElementById('state').textContent = 'submitted ' + submits })
    </script></body></html>`,
    pricing: `<!doctype html><html><head><style>body { margin: 0; padding: 16px; font: 14px sans-serif }</style></head><body>
      <h1 id="title">Fixture pricing</h1>
      <p><a id="back" href="home.html">Back home</a></p>
    </body></html>`,
    baseline: '<!doctype html><html><body><h1 id="title">Fixture baseline</h1></body></html>',
    settings: '<!doctype html><html><body><h1 id="title">Fixture settings</h1></body></html>'
  }
} : null
type FixtureDesign = NonNullable<typeof fixtureDesign>
const fixtureDesigns = new Map<string, FixtureDesign>(fixtureDesign ? [[fixtureDesign.design.id, fixtureDesign]] : [])
const fixtureDesignById = (designId: string): FixtureDesign => {
  const entry = fixtureDesigns.get(designId)
  if (!entry) throw new Error('Designs are unavailable in this fixture')
  return entry
}

declare global {
  interface Window {
    designTest: {
      selections: DesignSelection[][]
      frameCalls: Array<{ type: 'update' | 'delete' | 'duplicate'; frameId: string; patch?: DesignFramePatch }>
      edits: Array<IpcRequests['designs:editElement']>
      transfers: Array<{ type: 'export' | 'import'; designId?: string }>
      pdfExports: Array<{ designId: string; pageId?: string; frameIds?: string[] }>
      releasePdf?: () => void
      releaseImport?: () => void
      steps: Array<'undo' | 'redo'>
      sources: Record<string, string>
      reload: () => void
    }
    outputCommits: Record<string, number>
    outputTest: {
      hold: boolean
      failNext: boolean
      requests: import('@anvil/protocol/types').TaskEventsRequest[]
      release: (fail?: boolean) => void
    }
    workspaceTest: { select: (id: string) => Promise<void>; create: (name: string) => Promise<void> }
    fileMentionTest: { paths: Record<string, string[]>; delay: Record<string, number>; error: string | null; calls: string[] }
    slashCommandTest: { commands: Record<string, import('@anvil/protocol/agent-commands').AgentCommand[]>; error: string | null; delay: number; calls: IpcRequests['agents:commands'][] }
    crewTest: { snapshot: import('@anvil/protocol/crews').CrewSnapshot | null; calls: [string, unknown][]; failAnswer?: string }
    composerTest: {
      starts: IpcRequests['tasks:start'][]
      failNextStart: boolean
      selectProject: (id: string) => void
      overview: () => void
    }
    wallpaperTest: { items: Wallpaper[]; reads: string[]; uploads: IpcRequests['wallpapers:upload'][]; fail: boolean; failUpload: boolean; loading: boolean }
    projectSettingsTest: { calls: IpcRequests['projects:update'][]; release: (reject?: boolean) => void }
    settingsTest: {
      apply: (patch: Partial<Settings>) => void
      calls: Partial<Settings>[]
      destinations: string[]
      release: (reject?: boolean) => void
      finishLoading: () => void
    }
    analyticsTest: {
      requests: AnalyticsRange[]
      response: WorkspaceAnalytics
      failNext: boolean
    }
    connectionsTest: {
      calls: Array<{ allowOtherDevices: boolean; tailscaleHttps?: boolean; passwordProvided: boolean }>
      failNextRequest: boolean
      failNextRebind: boolean
    }
    desktopServerTest: {
      calls: ServerTarget[]
      failNext: boolean
      holdNext: boolean
      reconnects: number
      release: () => void
      machineStarts: Array<{ machineId: string; workspaceId: string; prompt: string }>
    }
    terminalTest: {
      creates: Array<{ input: IpcRequests['terminals:create']; sessionId: string }>
      attaches: string[]
      disposes: string[]
    }
    morningBriefTest: {
      calls: Array<{ operation: 'seen' | 'dismiss'; workspaceId: string; noticeId: string }>
      delay: number
      failNext: boolean
      emit: (notice: TaskResultNotice) => void
      resolve: (noticeId: string) => void
    }
    mergeConflictTest: {
      saves: IpcRequests['tasks:merge-conflict-save'][]
      fixes: IpcRequests['tasks:merge-conflict-fix-agent'][]
      completions: IpcRequests['tasks:merge-conflict-complete'][]
      aborts: IpcRequests['tasks:merge-conflict-abort'][]
      resolve: () => void
    }
  }
}

window.wallpaperTest = { items: [], reads: [], uploads: [], fail: false, failUpload: false, loading: false }
if (query.has('wallpapers')) {
  window.wallpaperTest.items = Array.from({ length: 31 }, (_, index) => ({
    id: `image-${index}.png`, name: `image-${index}.png`, width: 4, height: 3
  }))
}
if (query.has('appearance')) {
  settings.overviewBackgroundMode = 'image'
  settings.overviewBackgroundColor = '#123456'
  settings.overviewWallpaperId = 'image-0.png'
}
let releaseProject: ((reject?: boolean) => void) | undefined
window.projectSettingsTest = {
  calls: [],
  release: (reject) => {
    if (!releaseProject) throw new Error('No project write is pending')
    const release = releaseProject
    releaseProject = undefined
    release(reject)
  }
}
let releaseSettings: ((reject?: boolean) => void) | undefined
let finishLoading: () => void = noop
const settingsLoaded = new Promise<void>((resolve) => { finishLoading = resolve })
window.settingsTest = {
  apply: (patch) => { settings = { ...settings, ...patch }; workspaceSettings[selectedWorkspace] = settings; persistWorkspaces(); useStore.setState({ settings }) },
  calls: [],
  destinations: [],
  release: (reject) => {
    if (!releaseSettings) throw new Error('No settings write is pending')
    const release = releaseSettings
    releaseSettings = undefined
    release(reject)
  },
  finishLoading
}
const analyticsResponse: WorkspaceAnalytics = {
  range: { startAt: 0, endAt: 0 },
  daily: [
    { date: '2026-09-09', inputTokens: 48_000, outputTokens: 8_000, cachedTokens: 20_000, totalTokens: 56_000, reportedCostUsd: 1.2, taskCount: 2, statusCounts: { pending: 0, running: 0, succeeded: 2, failed: 0, cancelled: 0 }, workingTimeMs: 180_000, filesChanged: 4, additions: 120, deletions: 18 },
    { date: '2026-09-10', inputTokens: 62_000, outputTokens: 12_000, cachedTokens: 30_000, totalTokens: 74_000, reportedCostUsd: 1.5, taskCount: 2, statusCounts: { pending: 0, running: 0, succeeded: 1, failed: 1, cancelled: 0 }, workingTimeMs: 240_000, filesChanged: 5, additions: 144, deletions: 32 },
    { date: '2026-09-11', inputTokens: 80_000, outputTokens: 14_000, cachedTokens: 42_000, totalTokens: 94_000, reportedCostUsd: 1.9, taskCount: 3, statusCounts: { pending: 0, running: 0, succeeded: 3, failed: 0, cancelled: 0 }, workingTimeMs: 330_000, filesChanged: 7, additions: 210, deletions: 45 },
    { date: '2026-09-12', inputTokens: 56_000, outputTokens: 10_000, cachedTokens: 25_000, totalTokens: 66_000, reportedCostUsd: 1.3, taskCount: 2, statusCounts: { pending: 0, running: 0, succeeded: 2, failed: 0, cancelled: 0 }, workingTimeMs: 260_000, filesChanged: 4, additions: 98, deletions: 21 },
    { date: '2026-09-13', inputTokens: 105_000, outputTokens: 18_000, cachedTokens: 66_000, totalTokens: 123_000, reportedCostUsd: 2.4, taskCount: 4, statusCounts: { pending: 0, running: 0, succeeded: 3, failed: 0, cancelled: 1 }, workingTimeMs: 450_000, filesChanged: 9, additions: 265, deletions: 88 },
    { date: '2026-09-14', inputTokens: 92_000, outputTokens: 16_000, cachedTokens: 51_000, totalTokens: 108_000, reportedCostUsd: 2.1, taskCount: 3, statusCounts: { pending: 0, running: 0, succeeded: 3, failed: 0, cancelled: 0 }, workingTimeMs: 390_000, filesChanged: 8, additions: 190, deletions: 52 },
    { date: '2026-09-15', inputTokens: 100_000, outputTokens: 25_000, cachedTokens: 40_000, totalTokens: 125_000, reportedCostUsd: 4.25, taskCount: 6, statusCounts: { pending: 0, running: 1, succeeded: 4, failed: 1, cancelled: 0 }, workingTimeMs: 900_000, filesChanged: 12, additions: 350, deletions: 90 }
  ],
  tokens: { input: 543_000, output: 103_000, cached: 274_000, total: 646_000 },
  cost: { reportedUsd: 14.65, reportedTaskCount: 20, unreportedTaskCount: 2 },
  tasks: {
    total: 22,
    completed: 21,
    successful: 18,
    successRate: 18 / 21,
    statusCounts: { pending: 0, running: 1, succeeded: 18, failed: 2, cancelled: 1 }
  },
  favoriteModel: { key: 'openai/gpt-5.2', label: 'openai/gpt-5.2', taskCount: 11 },
  favoriteProvider: { key: 'codex', label: 'Codex', taskCount: 14 },
  timing: { workingTimeMs: 2_750_000, averageWorkingTimeMs: 125_000 },
  codeChanges: { filesChanged: 49, additions: 1377, deletions: 346 },
  breakdowns: {
    providers: [
      { key: 'codex', label: 'Codex', taskCount: 14, totalTokens: 421_000, reportedCostUsd: 10.15 },
      { key: 'opencode', label: 'OpenCode', taskCount: 8, totalTokens: 225_000, reportedCostUsd: 4.5 }
    ],
    models: [
      { key: 'openai/gpt-5.2', label: 'openai/gpt-5.2', taskCount: 11, totalTokens: 332_000, reportedCostUsd: 8.4 },
      { key: 'anthropic/claude-sonnet-4-6', label: 'anthropic/claude-sonnet-4-6', taskCount: 7, totalTokens: 214_000, reportedCostUsd: 4.65 },
      { key: 'google/gemini-3-pro', label: 'google/gemini-3-pro', taskCount: 4, totalTokens: 100_000, reportedCostUsd: 1.6 }
    ],
    statuses: [],
    projects: [
      { key: 'project-0', label: 'Anvil', taskCount: 15, totalTokens: 438_000, reportedCostUsd: 10.2 },
      { key: 'project-1', label: 'Workbench', taskCount: 7, totalTokens: 208_000, reportedCostUsd: 4.45 }
    ]
  }
}
if (query.has('analyticsEmpty')) {
  analyticsResponse.daily = []
  analyticsResponse.tokens = { input: 0, output: 0, cached: 0, total: 0 }
  analyticsResponse.cost = { reportedUsd: 0, reportedTaskCount: 0, unreportedTaskCount: 0 }
  analyticsResponse.tasks = { total: 0, completed: 0, successful: 0, successRate: null, statusCounts: { pending: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 } }
  analyticsResponse.favoriteModel = null
  analyticsResponse.favoriteProvider = null
  analyticsResponse.timing = { workingTimeMs: 0, averageWorkingTimeMs: 0 }
  analyticsResponse.codeChanges = { filesChanged: 0, additions: 0, deletions: 0 }
  analyticsResponse.breakdowns = { providers: [], models: [], statuses: [], projects: [] }
}
window.analyticsTest = { requests: [], response: analyticsResponse, failNext: query.has('analyticsError') }
let connectionStatus: ConnectionsStatus = {
  allowOtherDevices: false,
  tailscaleHttps: false,
  passwordConfigured: query.has('connectionConfigured'),
  pending: false
}
window.connectionsTest = { calls: [], failNextRequest: false, failNextRebind: false }
let releaseDesktopServer: (() => void) | undefined
window.desktopServerTest = {
  calls: [],
  failNext: false,
  holdNext: false,
  reconnects: 0,
  machineStarts: [],
  release: () => {
    if (!releaseDesktopServer) throw new Error('No desktop server request is pending')
    const release = releaseDesktopServer
    releaseDesktopServer = undefined
    release()
  }
}
const savedDesktopTarget = JSON.parse(localStorage.getItem('fixture:desktop-server-target') ?? 'null') as ServerTarget | null
let desktopServerState: DesktopServerConnectionState = savedDesktopTarget?.mode === 'remote'
  ? { target: savedDesktopTarget, url: savedDesktopTarget.url }
  : { target: { mode: 'local' }, url: 'http://127.0.0.1:4780' }
const desktopRemotes: string[] = JSON.parse(localStorage.getItem('fixture:desktop-remotes') ?? 'null') ?? (savedDesktopTarget?.mode === 'remote' ? [savedDesktopTarget.url] : [])
desktopServerState = { ...desktopServerState, remotes: [...desktopRemotes] }
const desktopMachine = (url: string): DesktopMachine => ({ id: Array.from(url, (character) => character.charCodeAt(0).toString(16)).join('').padEnd(16, '0').slice(0, 16), url, label: new URL(url).host })
if (query.has('machineNames')) {
  const url = 'https://build.example.com:4780'
  desktopRemotes.push(url)
  tasks = tasks.map((task) => ['running', 'settled'].includes(task.id) ? { ...task, machineId: desktopMachine(url).id } : task)
}
const machineListeners = new Set<(machines: DesktopMachine[]) => void>()
const fixtureMachines = (): DesktopMachine[] => desktopServerState.target.mode === 'remote'
  ? [{ ...desktopMachine('http://127.0.0.1:4780'), label: 'This computer', local: true }, ...desktopRemotes.filter((url) => url !== desktopServerState.url).map(desktopMachine)]
  : desktopRemotes.map(desktopMachine)
if (query.has('settingsLoading')) {
  settings.caffeineMode = true
  // Exercise a Settings modal mounted before the initial settings read finishes.
  useStore.setState({ ready: true, activeWorkspaceId: 'default', settingsOpen: true })
}

const defaultSettings = structuredClone(settings)
let selectedWorkspace = localStorage.getItem('fixture:workspace') ?? 'default'
const workspaceRows: Workspace[] = JSON.parse(localStorage.getItem('fixture:workspaces') ?? 'null') ?? [{ id: 'default', name: 'Default', createdAt: 0 }]
const workspacePreferences: Record<string, WorkspacePreferences> = JSON.parse(localStorage.getItem('fixture:preferences') ?? '{}')
const workspaceSettings: Record<string, Settings> = JSON.parse(localStorage.getItem('fixture:settings') ?? '{}')
const seededTaskResultNotices: TaskResultNotice[] = query.has('morningBrief') ? [
  { id: 'notice-review', workspaceId: 'default', projectId: 'project-0', taskId: 'review', resultVersion: 2, kind: 'reviewable', headCommit: '1234567890abcdef', createdAt: now - 60_000 },
  { id: 'notice-empty', workspaceId: 'default', projectId: 'project-0', taskId: 'settled', resultVersion: 1, kind: 'no_changes', createdAt: now - 2 * 60_000 },
  { id: 'notice-complete', workspaceId: 'default', projectId: 'project-0', taskId: 'approved', resultVersion: 1, kind: 'completed', createdAt: now - 3 * 60_000 },
  { id: 'notice-other-project', workspaceId: 'default', projectId: 'project-1', taskId: 'output', resultVersion: 1, kind: 'no_changes', createdAt: now - 30_000 },
  { id: 'notice-old-version', workspaceId: 'default', projectId: 'project-0', taskId: 'review', resultVersion: 1, kind: 'reviewable', headCommit: 'older', createdAt: now - 4 * 60_000, seenAt: now - 3 * 60_000, dismissedAt: now - 2 * 60_000 }
] : []
let taskResultNotices: TaskResultNotice[] = JSON.parse(localStorage.getItem('fixture:task-result-notices') ?? 'null') ?? seededTaskResultNotices
workspaceSettings.default ??= settings
settings = workspaceSettings[selectedWorkspace] ?? settings
const preferencesFor = (id: string): WorkspacePreferences => workspacePreferences[id] ??= { composer: { agentId: '', modelsByAgent: {}, reasoningByAgentModel: {} }, lastProjectId: null }
const persistWorkspaces = (): void => {
  localStorage.setItem('fixture:workspaces', JSON.stringify(workspaceRows))
  localStorage.setItem('fixture:workspace', selectedWorkspace)
  localStorage.setItem('fixture:preferences', JSON.stringify(workspacePreferences))
  localStorage.setItem('fixture:settings', JSON.stringify(workspaceSettings))
  localStorage.setItem('fixture:task-result-notices', JSON.stringify(taskResultNotices))
}
const snapshot = (): WorkspaceSnapshot => ({
  workspaces: structuredClone(workspaceRows), workspace: workspaceRows.find((row) => row.id === selectedWorkspace)!,
  preferences: structuredClone(preferencesFor(selectedWorkspace)), settings: structuredClone(settings),
  projects, tasks: tasks.filter((task) => task.workspaceId === selectedWorkspace),
  taskResultNotices: structuredClone(taskResultNotices.filter((notice) => notice.workspaceId === selectedWorkspace))
})
window.workspaceTest = { select: (id) => useStore.getState().selectWorkspace(id), create: (name) => useStore.getState().createWorkspace(name) }

const taskResultNoticeListeners = new Set<(change: TaskResultNoticeChange) => void>()
const publishTaskResultNotice = (change: TaskResultNoticeChange): void => {
  for (const listener of taskResultNoticeListeners) listener(structuredClone(change))
}
window.morningBriefTest = {
  calls: [],
  delay: 0,
  failNext: false,
  emit: (notice) => {
    taskResultNotices = [structuredClone(notice), ...taskResultNotices.filter((item) => item.id !== notice.id)]
    persistWorkspaces()
    publishTaskResultNotice({ workspaceId: notice.workspaceId, projectId: notice.projectId, noticeId: notice.id, notice })
  },
  resolve: (noticeId) => {
    const notice = taskResultNotices.find((item) => item.id === noticeId)
    if (!notice) return
    const resolved = { ...notice, dismissedAt: Date.now() }
    taskResultNotices = taskResultNotices.map((item) => item.id === noticeId ? resolved : item)
    const task = tasks.find((item) => item.id === notice.taskId)
    if (task) update({ ...task, deliveryStatus: 'approved', reviewedAt: Date.now() })
    persistWorkspaces()
    publishTaskResultNotice({ workspaceId: resolved.workspaceId, projectId: resolved.projectId, noticeId, notice: resolved })
  }
}

const projectBranches: Record<string, string> = Object.fromEntries(projects.map((project) => [project.id, 'main']))

window.fileMentionTest = {
  paths: {
    'project-0': ['src/TaskComposer.tsx', 'src/TaskCompletion.ts', 'apps/desktop/src/main/index.ts', 'apps/web/src/main.tsx', 'docs/My notes 日本語.md', 'new-untracked.txt'],
    'project-1': ['workbench/OnlyHere.ts']
  }, delay: {}, error: null, calls: []
}
window.crewTest = { snapshot: null, calls: [] }
window.slashCommandTest = { commands: {}, error: null, delay: 0, calls: [] }
window.composerTest = {
  starts: [],
  failNextStart: false,
  selectProject: (id) => useStore.setState({ activeProjectId: id }),
  overview: () => useStore.setState({ view: { kind: 'home' } })
}

let projectTerminalSequence = 0
window.terminalTest = { creates: [], attaches: [], disposes: [] }
const fixtureServerUpdate: ServerUpdateState = {
  currentVersion: '0.0.0', latestVersion: null, available: false, installable: false, phase: 'idle', progress: null, error: null, checkedAt: null
}

const designChangedHandlers = new Set<(change: { designId: string; paths: string[] }) => void>()
const fixtureFrame = (frameId: string) => {
  const frame = fixtureDesign?.canvas.frames.find((entry) => entry.id === frameId)
  if (!frame) throw new Error('Frame not found')
  return frame
}
const designFixture = async (path: 'present' | 'edit', input: object) => {
  const response = await fetch(`/design-fixture/${path}`, { method: 'POST', body: JSON.stringify(input) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result as { html: string; revision: string; source: string; targets: Array<string | null> }
}
type FixtureHistoryEntry =
  | { kind: 'source'; frameId: string; before: string; after: string; beforeTargets: string[]; afterTargets: string[] }
  | { kind: 'record'; frameId: string; before: DesignFrame; after: DesignFrame }
  | { kind: 'create' | 'delete'; frameId: string; frame: DesignFrame; html: string; index: number }
const fixtureHistory: { undo: FixtureHistoryEntry[]; redo: FixtureHistoryEntry[] } = { undo: [], redo: [] }
const historyState = () => ({ undo: fixtureHistory.undo.length, redo: fixtureHistory.redo.length })
const recordHistory = (entry: FixtureHistoryEntry) => {
  fixtureHistory.redo.length = 0
  fixtureHistory.undo.push(entry)
  return historyState()
}
const stepHistory = async (direction: 'undo' | 'redo') => {
  window.designTest.steps.push(direction)
  const [from, to] = direction === 'undo' ? [fixtureHistory.undo, fixtureHistory.redo] : [fixtureHistory.redo, fixtureHistory.undo]
  const entry = from.pop()
  if (!entry || !fixtureDesign) return { applied: false, history: historyState() }
  to.push(entry)
  const frames = fixtureDesign.canvas.frames
  const changed = () => { for (const handler of designChangedHandlers) handler({ designId: fixtureDesign.design.id, paths: ['canvas.json'] }) }
  if (entry.kind === 'source') {
    const source = direction === 'undo' ? entry.before : entry.after
    fixtureDesign.html[entry.frameId] = source
    const { html, revision } = await designFixture('present', { source })
    return { applied: true, frameId: entry.frameId, history: historyState(), html, revision, targets: direction === 'undo' ? entry.beforeTargets : entry.afterTargets }
  }
  if (entry.kind === 'record') {
    Object.assign(fixtureFrame(entry.frameId), direction === 'undo' ? entry.before : entry.after)
    changed()
    return { applied: true, frameId: entry.frameId, history: historyState() }
  }
  if ((entry.kind === 'create') === (direction === 'undo')) {
    fixtureDesign.canvas.frames = frames.filter((frame) => frame.id !== entry.frameId)
    changed()
    return { applied: true, frameId: entry.frameId, history: historyState(), removed: true }
  }
  frames.splice(entry.index, 0, structuredClone(entry.frame))
  fixtureDesign.html[entry.frameId] = entry.html
  changed()
  return { applied: true, frameId: entry.frameId, history: historyState(), ...await designFixture('present', { source: entry.html }).then(({ html, revision }) => ({ html, revision })) }
}
window.designTest = {
  selections: [], frameCalls: [], edits: [], steps: [], transfers: [], pdfExports: [], sources: fixtureDesign?.html ?? {},
  reload: () => { for (const handler of designChangedHandlers) handler({ designId: 'design-1', paths: ['canvas.json'] }) }
}
window.anvil = {
  terminals: {
    create: async (input) => {
      const sessionId = `project-${input.projectId}-${++projectTerminalSequence}`
      window.terminalTest.creates.push({ input, sessionId })
      return { sessionId }
    },
    attach: async (sessionId) => {
      window.terminalTest.attaches.push(sessionId)
      return { data: sessionId.startsWith('auth-')
        ? `Authentication terminal ${sessionId}\r\n`
        : `Project terminal ${sessionId}\r\n$ `, sequence: 0 }
    },
    write: async () => {}, resize: async () => {}, dispose: async (sessionId) => { window.terminalTest.disposes.push(sessionId) },
    onOutput: () => () => {}, onExit: () => () => {}
  },
  platform: query.get('platform') === 'darwin' ? 'darwin' : query.get('platform') === 'win32' ? 'win32' : 'linux',
  app: {
    machineName: async (id?: string) => {
      if (id) return fixtureMachines().find((machine) => machine.id === id)?.local ? 'Studio' : 'Build-PC'
      return desktopServerState.target.mode === 'remote' ? 'Home-PC' : 'Studio'
    },
    onReady: (handler: () => void) => subscribeReadiness((value) => { if (value.ok) handler() }),
    onInitFailed: (handler: (message: string) => void) => subscribeReadiness((value) => { if (!value.ok) handler(value.message) }),
    openRepositoryUrl: async () => {},
    serverUpdates: {
      state: async () => fixtureServerUpdate,
      check: async () => fixtureServerUpdate,
      install: async () => fixtureServerUpdate,
      onChanged: () => () => {}
    }
  },
  browser: {
    state: async (taskId) => ({ taskId, open: query.has('browser'), viewport: 'desktop' }),
    layout: async ({ visible }) => { document.body.dataset.browserVisible = String(visible) },
    capture: async () => document.body.dataset.browserVisible === 'true'
      ? 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="%23f97316"/></svg>'
      : null,
    viewport: async ({ taskId, viewport }) => ({ taskId, open: query.has('browser'), viewport }),
    onChanged: () => noop
  },
  ...(query.has('electron') ? {
    serverConnection: {
      get: async () => structuredClone(desktopServerState),
      set: async (target: ServerTarget) => {
        window.desktopServerTest.calls.push(structuredClone(target))
        if (window.desktopServerTest.failNext) {
          window.desktopServerTest.failNext = false
          throw new Error('Remote server unavailable for testing')
        }
        if (window.desktopServerTest.holdNext) {
          window.desktopServerTest.holdNext = false
          await new Promise<void>((resolve) => { releaseDesktopServer = resolve })
        }
        desktopServerState = target.mode === 'local'
          ? { target: { mode: 'local' }, url: 'http://127.0.0.1:4780' }
          : { target: { mode: 'remote', url: serverAddress(target.url) }, url: serverAddress(target.url) }
        localStorage.setItem('fixture:desktop-server-target', JSON.stringify(desktopServerState.target))
        if (desktopServerState.target.mode === 'remote' && !desktopRemotes.includes(desktopServerState.target.url)) desktopRemotes.push(desktopServerState.target.url)
        localStorage.setItem('fixture:desktop-remotes', JSON.stringify(desktopRemotes))
        desktopServerState = { ...desktopServerState, remotes: [...desktopRemotes] }
        window.desktopServerTest.reconnects += 1
        return structuredClone(desktopServerState)
      },
      onChanged: () => noop
    },
    machines: {
      list: fixtureMachines,
      add: async (url: string) => {
        const normalized = serverAddress(url)
        if (normalized.endsWith('.invalid')) throw new Error(`Could not reach an Anvil server at ${normalized}.`)
        if (!desktopRemotes.includes(normalized)) desktopRemotes.push(normalized)
        localStorage.setItem('fixture:desktop-remotes', JSON.stringify(desktopRemotes))
        for (const listener of machineListeners) listener(fixtureMachines())
        return fixtureMachines()
      },
      remove: async (id: string) => {
        const index = desktopRemotes.findIndex((url) => desktopMachine(url).id === id)
        if (index >= 0) desktopRemotes.splice(index, 1)
        localStorage.setItem('fixture:desktop-remotes', JSON.stringify(desktopRemotes))
        for (const listener of machineListeners) listener(fixtureMachines())
        return fixtureMachines()
      },
      onChanged: (handler: (machines: DesktopMachine[]) => void) => {
        machineListeners.add(handler)
        return () => { machineListeners.delete(handler) }
      }
    }
  } : {}),
  crews: {
    get: async () => {
      if (!window.crewTest.snapshot) throw new Error('No crew in the fixture')
      return structuredClone(window.crewTest.snapshot)
    },
    message: async () => { throw new Error('No crew in the fixture') },
    answer: async (input) => {
      window.crewTest.calls.push(['answer', input])
      const failure = window.crewTest.failAnswer
      if (failure) {
        window.crewTest.failAnswer = undefined
        throw new Error(failure)
      }
    },
    choose: async (input) => { window.crewTest.calls.push(['choose', input]) },
    pick: async (input) => { window.crewTest.calls.push(['pick', input]) },
    resolve: async (input) => { window.crewTest.calls.push(['resolve', input]) },
    fix: async (input) => { window.crewTest.calls.push(['fix', input]) },
    skills: async () => [{ name: 'triage', text: '# Role: triage' }, { name: 'builder', text: '# Role: builder' }],
    onUpdated: (listener) => {
      const receive = (event: Event): void => listener((event as CustomEvent<import('@anvil/protocol/crews').CrewSnapshot>).detail)
      window.addEventListener('fixture:crew-updated', receive)
      return () => window.removeEventListener('fixture:crew-updated', receive)
    }
  },
  analytics: {
    get: async (range) => {
      window.analyticsTest.requests.push(range)
      if (window.analyticsTest.failNext) {
        window.analyticsTest.failNext = false
        throw new Error('Analytics fixture unavailable')
      }
      return { ...window.analyticsTest.response, range }
    }
  },
  projects: {
    files: async ({ projectId }: { projectId: string }) => {
      const fixture = window.fileMentionTest
      fixture.calls.push(projectId)
      const paths = [...(fixture.paths[projectId] ?? [])]
      const error = fixture.error
      await new Promise((resolve) => setTimeout(resolve, fixture.delay[projectId] ?? 0))
      return { projectId, paths: error ? [] : paths, source: 'git', truncated: false, warnings: [], error: error ? { code: 'unavailable', message: error } : null }
    },
    onChanged: (listener: (projects: Project[]) => void) => {
      const receive = (event: Event): void => listener((event as CustomEvent<Project[]>).detail)
      window.addEventListener('fixture:projects-changed', receive)
      return () => window.removeEventListener('fixture:projects-changed', receive)
    },
    list: async () => projects,
    canPickFromDisk: true,
    browse: async (path?: string) => ({ path: path ?? '/fixture', parent: null, directories: [], truncated: false }),
    importFromDisk: async (workspaceId: string, onProgress: (done: number, total: number) => void) => {
      onProgress(1, 1)
      const project: Project = { id: 'imported-project', name: 'local-app', path: `/fixture/workspaces/${workspaceId}/projects/local-app`, createdAt: now,
        monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' }
      projects = [...projects.filter((item) => item.id !== project.id), project]
      return project
    },
    add: async (path: string) => {
      const name = path.split('/').filter(Boolean).at(-1) ?? path
      const project: Project = {
        id: 'added-project', name, path, createdAt: now,
        monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
      }
      projects = [...projects.filter((item) => item.id !== project.id), project]
      return project
    },
    create: async () => { throw new Error('Creating projects is unavailable in this fixture') },
    clone: async (url: string) => {
      const name = new URL(url).pathname.replace(/\/$/, '').split('/').at(-1)!.replace(/\.git$/i, '')
      const project: Project = {
        id: 'cloned-project', name, path: `/fixture/workspaces/default/projects/${name}`, createdAt: now,
        monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github'
      }
      projects = [...projects.filter((item) => item.id !== project.id), project]
      return project
    },
    remove: async (id: string) => {
      projects = projects.filter((project) => project.id !== id)
      tasks = tasks.filter((task) => task.projectId !== id)
      return projects
    },
    reveal: async () => '',
    gitStatus: async (id) => ({ isRepository: true, repoRoot: projects.find((project) => project.id === id)!.path, gitAvailable: true, pathExists: true }),
    gitInit: async (id) => window.anvil.projects.gitStatus(id),
    githubOwner: async (projectId: string) => query.has('githubAvatars') && projectId === projects[0]?.id ? 'anvil-org' : null,
    branches: async (projectId) => ({ currentBranch: projectBranches[projectId] ?? 'main', branches: [
      { name: 'main', checkedOut: (projectBranches[projectId] ?? 'main') === 'main' },
      { name: 'feature/composer', checkedOut: projectBranches[projectId] === 'feature/composer' },
      { name: 'task-running', checkedOut: true }
    ], worktreeBases: [
      { name: 'main', ref: 'refs/heads/main', remote: false },
      { name: 'feature/composer', ref: 'refs/heads/feature/composer', remote: false },
      { name: 'origin/main', ref: 'refs/remotes/origin/main', remote: true }
    ], defaultWorktreeBase: { name: 'origin/main', ref: 'refs/remotes/origin/main', remote: true }, defaultBranch: 'main' }),
    checkout: async ({ projectId, branchName }) => {
      projectBranches[projectId] = branchName
      return window.anvil.projects.branches(projectId)
    },
    createBranch: async ({ projectId, branchName }) => {
      projectBranches[projectId] = branchName
      return window.anvil.projects.branches(projectId)
    },
    update: async (input: IpcRequests['projects:update']) => {
      window.projectSettingsTest.calls.push(input)
      if (query.has('projectsControlled')) await new Promise<void>((resolve, reject) => {
        if (releaseProject) throw new Error('Project writes overlapped')
        releaseProject = (fail) => fail ? reject(new Error('Project write rejected')) : resolve()
      })
      const { id, workspaceId: _workspaceId, ...patch } = input
      return structuredClone(Object.assign(projects.find((project) => project.id === id)!, patch))
    }
  },
  accounts: fixtureAccounts((id) => workspaceRows.find((workspace) => workspace.id === id)?.name ?? id, query.has('accountBusy')),
  agents: {
    onModelsChanged: () => () => {},
    versions: async () => ({ opencode: '1.14.2', codex: '0.157.1', claude: '2.1.319' }),
    commands: async (input: IpcRequests['agents:commands']) => {
      const fixture = window.slashCommandTest
      fixture.calls.push(input)
      if (fixture.delay) await new Promise((resolve) => setTimeout(resolve, fixture.delay))
      if (fixture.error) throw new Error(fixture.error)
      return { agentId: input.agentId, commands: fixture.commands[input.agentId] ?? [] }
    },
    updates: {
      state: async () => [],
      check: async () => [],
      install: async () => [],
      onChanged: () => () => {}
    },
    list: async () => [
      { id: 'codex', label: 'Codex', description: 'Codex agent', command: 'codex', args: [], defaultModel: 'gpt-5', supportsSteering: true, supportsCompaction: true, executionProtocol: 'codex-app-server' as const },
      { id: 'opencode', label: 'OpenCode', description: 'OpenCode agent', command: 'opencode', args: [], defaultModel: 'provider/model', supportsSteering: true, supportsCompaction: true, executionProtocol: 'acp' as const },
      ...(query.has('antigravity') ? [{ id: 'antigravity', label: 'Antigravity', description: 'Antigravity agent', command: 'agy', args: ['acp'], supportsSteering: true }] : []),
      { id: 'legacy-cli', label: 'Legacy CLI', description: 'Legacy CLI agent', command: 'legacy', args: [], defaultModel: 'legacy-model' }
    ],
    models: async (agentId: string): Promise<ProviderModelList> => agentId === 'antigravity' ? query.get('antigravity') === 'signed-out' ? {
      agentId, models: [], error: 'Antigravity is not signed in for this workspace. Connect Antigravity in workspace accounts, then try again.'
    } : {
      agentId, models: ['gemini-3-pro', 'gemini-3-flash', 'claude-sonnet-5'],
      displayByModel: { 'gemini-3-pro': { name: 'Gemini 3 Pro' }, 'gemini-3-flash': { name: 'Gemini 3 Flash' }, 'claude-sonnet-5': { name: 'Claude Sonnet 5' } },
      reasoningByModel: {
        'gemini-3-pro': { options: [{ id: 'low', level: 'low' }, { id: 'high', level: 'high' }], default: 'high' },
        'gemini-3-flash': { options: [] }, 'claude-sonnet-5': { options: [] }
      }
    } : query.has('composerModel') ? {
      agentId, models: [query.get('composerModel')!], reasoningByModel: {
        [query.get('composerModel')!]: { options: ['low', 'medium', 'high'].map((id) => ({ id, level: id as 'low' | 'medium' | 'high' })) }
      }
    } : query.has('reasoningModels') && agentId === 'opencode' ? {
      agentId,
      models: ['openrouter/deepseek/deepseek-v4', 'provider/reasoner', 'provider/plain'],
      reasoningByModel: {
        'openrouter/deepseek/deepseek-v4': { options: [{ id: 'high', level: 'high' }, { id: 'max', level: 'max' }] },
        'provider/reasoner': { options: [{ id: 'low', level: 'low' }, { id: 'medium', level: 'medium' }, { id: 'high', level: 'high' }], default: 'medium' },
        'provider/plain': { options: [] }
      }
    } : {
      agentId, models: agentId === 'codex' ? ['gpt-5', 'gpt-5-mini'] : ['provider/model'],
      reasoningByModel: agentId === 'codex' ? Object.fromEntries(['gpt-5', 'gpt-5-mini'].map((model) => [model, {
        options: [{ id: 'high', level: 'high' }, { id: 'native-max', level: 'max' }], default: 'high'
      }])) : { 'provider/model': { options: [] } }
    }
  },
  designs: {
    list: async () => [...fixtureDesigns.values()].map((entry) => structuredClone(entry.design)),
    create: async () => { throw new Error('Designs are unavailable in this fixture') },
    rename: async () => { throw new Error('Designs are unavailable in this fixture') },
    remove: async () => {},
    exportBundle: async (_workspaceId: string, designId: string) => {
      const { design, canvas, html } = fixtureDesignById(designId)
      window.designTest.transfers.push({ type: 'export', designId })
      const response = await fetch('/design-fixture/export', { method: 'POST', body: JSON.stringify({ name: design.name, canvas, html }) })
      if (!response.ok) throw new Error((await response.json()).error)
      return { filename: decodeURIComponent(response.headers.get('x-filename') ?? 'design.anvil-design'), blob: await response.blob() }
    },
    exportPdf: async (_workspaceId: string, designId: string, scope: { pageId?: string; frameIds?: string[] } = {}) => {
      const { design, canvas } = fixtureDesignById(designId)
      window.designTest.pdfExports.push({ designId, ...scope })
      if (query.get('pdf') === 'timeout') throw new Error('Rendering the PDF timed out')
      if (query.get('pdf') !== 'render') throw new DesignPdfUnavailableError()
      await new Promise<void>((resolve) => { window.designTest.releasePdf = resolve })
      const page = scope.pageId ? canvas.pages.find((entry) => entry.id === scope.pageId)?.name : undefined
      return { filename: `${design.name}${page ? `-${page}` : ''}.pdf`, pages: 1, blob: new Blob(['%PDF-1.7\n'], { type: 'application/pdf' }) }
    },
    importBundle: async (_workspaceId: string, file: Blob) => {
      window.designTest.transfers.push({ type: 'import' })
      if (query.has('importHold')) await new Promise<void>((resolve) => { window.designTest.releaseImport = resolve })
      const taken = [...fixtureDesigns.values()].map((entry) => entry.design.name)
      const response = await fetch('/design-fixture/import', { method: 'POST', headers: { 'X-Taken-Names': encodeURIComponent(JSON.stringify(taken)) }, body: file })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      const imported = result as FixtureDesign
      fixtureDesigns.set(imported.design.id, imported)
      return structuredClone(imported.design)
    },
    open: async (_workspaceId: string, designId: string) => {
      fixtureDesignById(designId)
      return `${location.origin}/design-files/fixture/${designId}/`
    },
    canvas: async (_workspaceId: string, designId: string) => structuredClone(fixtureDesignById(designId).canvas),
    frameHtml: async (_workspaceId: string, designId: string, frameId: string) => {
      const source = fixtureDesigns.get(designId)?.html[frameId]
      if (source === undefined) throw new Error('Designs are unavailable in this fixture')
      const { html, revision } = await designFixture('present', { source })
      return { html, revision }
    },
    editElement: async (input: IpcRequests['designs:editElement']) => {
      window.designTest.edits.push(input)
      const before = fixtureDesign!.html[input.frameId]
      const { html, revision, source, targets } = await designFixture('edit', { source: before, revision: input.revision, operations: input.operations })
      fixtureDesign!.html[input.frameId] = source
      const history = recordHistory({
        kind: 'source', frameId: input.frameId, before, after: source,
        beforeTargets: [...new Set(input.operations.map((operation) => operation.target))],
        afterTargets: [...new Set(targets.filter((target): target is string => target !== null))]
      })
      return { html, revision, targets, history }
    },
    updateFrame: async (_workspaceId: string, _designId: string, frameId: string, patch: DesignFramePatch) => {
      window.designTest.frameCalls.push({ type: 'update', frameId, patch })
      const before = structuredClone(fixtureFrame(frameId))
      const frame = structuredClone(Object.assign(fixtureFrame(frameId), patch))
      return { frame, history: recordHistory({ kind: 'record', frameId, before, after: structuredClone(frame) }) }
    },
    deleteFrame: async (_workspaceId: string, _designId: string, frameId: string) => {
      window.designTest.frameCalls.push({ type: 'delete', frameId })
      const frame = fixtureFrame(frameId)
      const index = fixtureDesign!.canvas.frames.indexOf(frame)
      fixtureDesign!.canvas.frames = fixtureDesign!.canvas.frames.filter((entry) => entry.id !== frameId)
      return recordHistory({ kind: 'delete', frameId, frame: structuredClone(frame), html: fixtureDesign!.html[frameId], index })
    },
    duplicateFrame: async (_workspaceId: string, _designId: string, frameId: string) => {
      window.designTest.frameCalls.push({ type: 'duplicate', frameId })
      const frame = fixtureFrame(frameId)
      const frames = fixtureDesign!.canvas.frames
      const copy = { ...frame, id: `${frame.id}-copy-${frames.length}`, name: `${frame.name} copy`, x: Math.max(...frames.map((entry) => entry.x + entry.width)) + 80, y: 0 }
      delete copy.locked
      fixtureDesign!.html[copy.id] = fixtureDesign!.html[frame.id]
      frames.push(copy)
      return { frame: structuredClone(copy), history: recordHistory({ kind: 'create', frameId: copy.id, frame: structuredClone(copy), html: fixtureDesign!.html[copy.id], index: frames.length - 1 }) }
    },
    undo: async () => stepHistory('undo'),
    redo: async () => stepHistory('redo'),
    history: async () => historyState(),
    addPage: async () => { throw new Error('Designs are unavailable in this fixture') },
    renamePage: async () => { throw new Error('Designs are unavailable in this fixture') },
    deletePage: async () => { throw new Error('Designs are unavailable in this fixture') },
    viewPage: async () => {},
    addReferences: async () => { throw new Error('Designs are unavailable in this fixture') },
    activity: async () => query.get('design') === 'restricted'
      ? { taskId: 'task-design', agentLabel: 'Claude', status: null, streamingFrameId: 'pricing', drafts: [], targets: [], ghost: null }
      : query.get('design') === 'working'
        ? { taskId: 'task-design', agentLabel: 'Claude', status: null, streamingFrameId: null, drafts: [], targets: [{ frameId: 'pricing', selector: 'h1', box: { x: 40, y: 30, width: 200, height: 60 } }], ghost: null }
        : null,
    select: async (_workspaceId: string, _designId: string, selection: DesignSelection[], sent?: boolean) => { if (!sent) window.designTest.selections.push(selection) },
    link: async () => { throw new Error('Designs are unavailable in this fixture') },
    handoff: async () => { throw new Error('Designs are unavailable in this fixture') },
    library: async () => ({ tokens: { tokens: { brand: { type: 'color', value: '#2255cc' }, 'space-4': { type: 'spacing', value: '16px' } }, themes: {} }, components: [] }),
    onFrame: () => () => {},
    onActivity: () => () => {},
    onChanged: (handler) => {
      designChangedHandlers.add(handler)
      return () => { designChangedHandlers.delete(handler) }
    }
  },
  github: {
    credentialStatus: async () => ({ configured: githubTokenConfigured }),
    setToken: async () => {
      if (query.has('tokenFailure')) throw new Error('GitHub rejected the token')
      githubTokenConfigured = true
      return { configured: true }
    },
    removeToken: async () => { githubTokenConfigured = false; return { configured: false } },
    preview: async (taskId: string): Promise<PullRequestPreview> => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (query.has('prPreviewFailure')) throw new Error('Add your GitHub token in Settings.')
      return {
        sourceBranch: tasks.find((task) => task.id === taskId)!.branchName!, targetBranch: 'main',
        sourceCommit: 'source-head', targetCommit: 'local-head', remoteTargetCommit: 'remote-head',
        repository: 'developer/anvil', remote: 'origin', account: 'developer', commitCount: query.has('prEmpty') ? 0 : 3
      }
    },
    draftField: async (input: { taskId: string; field: PullRequestField; title: string; description: string }) => {
      window.dispatchEvent(new CustomEvent('fixture:pr-draft', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('prDraftFailure')) throw new Error('The agent could not draft PR text.')
      return input.field === 'title' ? 'Improve sidebar review' : '## Changes\nImprove sidebar spacing and document review behavior.'
    },
    openPullRequest: async (input: { taskId: string; preview: PullRequestPreview; title: string; description: string }) => {
      window.dispatchEvent(new CustomEvent('fixture:open-pr', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('prFailure')) throw new Error('The branch was pushed, but the PR could not be confirmed. Retry to check for an existing PR.')
      const result = {
        number: 42, url: 'https://github.com/developer/anvil/pull/42', title: input.title, description: input.description,
        author: 'developer', sourceBranch: input.preview.sourceBranch, targetBranch: input.preview.targetBranch, existing: query.has('prExisting')
      }
      update({ ...tasks.find((task) => task.id === input.taskId)!, pullRequest: { number: result.number, url: result.url } })
      return result
    },
    openUrl: async (url: string) => { window.dispatchEvent(new CustomEvent('fixture:pr-url', { detail: url })) }
  },
  wallpapers: {
    importImage: async () => null,
    upload: async (upload, workspaceId) => {
      if (window.wallpaperTest.failUpload) throw new Error('Upload failed')
      window.wallpaperTest.uploads.push({ ...upload, workspaceId })
      const wallpaper = { id: upload.filename, name: upload.filename, width: 1, height: 1 }
      window.wallpaperTest.items.push(wallpaper)
      return wallpaper
    },
    directory: async () => '/test/.anvil-composer-dev/wallpaper',
    list: async () => {
      while (window.wallpaperTest.loading) await new Promise((resolve) => setTimeout(resolve, 20))
      if (window.wallpaperTest.fail) throw new Error('Folder unreadable')
      return [...window.wallpaperTest.items]
    },
    read: async (id: string) => {
      window.wallpaperTest.reads.push(id)
      return window.wallpaperTest.items.some((item) => item.id === id)
        ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' : null
    }
  },
  workspaces: {
    list: async () => structuredClone(workspaceRows),
    snapshot: async () => {
      if (failFirstSnapshot) {
        failFirstSnapshot = false
        throw new Error('Disconnected from Anvil server. Reconnecting…')
      }
      if (query.has('settingsLoading')) await settingsLoaded
      return snapshot()
    },
    create: async (name) => {
      if (query.has('workspaceDelay')) await new Promise((resolve) => setTimeout(resolve, 300))
      if (query.has('workspaceCreateFailure')) throw new Error('Could not create workspace. Try again.')
      const workspace = { id: crypto.randomUUID(), name, createdAt: Date.now() }
      workspaceRows.push(workspace)
      workspaceSettings[workspace.id] = structuredClone(defaultSettings)
      persistWorkspaces()
      return workspace
    },
    rename: async (id, name) => {
      if (query.has('workspaceDelay')) await new Promise((resolve) => setTimeout(resolve, 300))
      if (query.has('workspaceRenameFailure')) throw new Error('Could not rename workspace. Try again.')
      const workspace = workspaceRows.find((row) => row.id === id)!
      workspace.name = name
      persistWorkspaces()
      return workspace
    },
    remove: async (id) => {
      if (workspaceRows.length === 1) throw new Error('Anvil must have at least one workspace')
      const index = workspaceRows.findIndex((row) => row.id === id)
      if (index < 0) throw new Error('Workspace not found')
      workspaceRows.splice(index, 1)
      if (selectedWorkspace === id) {
        selectedWorkspace = workspaceRows[0]!.id
        settings = workspaceSettings[selectedWorkspace]
      }
      persistWorkspaces()
      return snapshot()
    },
    select: async (id) => {
      if (query.has('workspaceDelay')) await new Promise((resolve) => setTimeout(resolve, 300))
      if (query.has('workspaceSelectFailure') && id !== 'default') throw new Error('Could not switch workspace. Try again.')
      if (!workspaceRows.some((row) => row.id === id)) throw new Error('Workspace not found')
      selectedWorkspace = id
      settings = workspaceSettings[id]
      persistWorkspaces()
      return snapshot()
    },
    getPreferences: async (id) => structuredClone(preferencesFor(id)),
    setPreferences: async (id, patch) => {
      workspacePreferences[id] = { ...preferencesFor(id), ...structuredClone(patch) }
      persistWorkspaces()
      return structuredClone(workspacePreferences[id])
    },
    onChanged: subscribe, onSelected: subscribe, onPreferencesChanged: subscribe
  },
  settings: {
    onChanged: () => noop,
    onOpenRequested: (listener: () => void) => {
      window.addEventListener('fixture:open-settings', listener)
      return () => window.removeEventListener('fixture:open-settings', listener)
    },
    get: async (workspaceId = selectedWorkspace) => {
      if (query.has('settingsLoading')) await settingsLoaded
      return workspaceSettings[workspaceId]
    },
    set: async (workspaceId: string, patch: Partial<Settings>) => {
      window.settingsTest.calls.push(patch)
      window.settingsTest.destinations.push(workspaceId)
      if (query.has('settingsControlled')) {
        await new Promise<void>((resolve, reject) => {
          if (releaseSettings) throw new Error('Settings writes overlapped')
          releaseSettings = (fail) => fail ? reject(new Error('Settings write rejected')) : resolve()
        })
      }
      workspaceSettings[workspaceId] = { ...workspaceSettings[workspaceId], ...patch }
      if (selectedWorkspace === workspaceId) settings = workspaceSettings[workspaceId]
      persistWorkspaces()
      return workspaceSettings[workspaceId]
    }
  },
  ports: {
    machine: () => undefined,
    remote: () => false,
    list: async () => [],
    expose: async ({ port }) => ({ port, createdBy: 'user', token: '0'.repeat(64) }),
    stop: async () => {},
    onChanged: () => () => {}
  },
  connections: {
    status: async () => structuredClone(connectionStatus),
    configure: async ({ allowOtherDevices, tailscaleHttps, password }: ConnectionsConfigure) => {
      window.connectionsTest.calls.push({
        allowOtherDevices,
        ...(tailscaleHttps !== undefined ? { tailscaleHttps } : {}),
        passwordProvided: password !== undefined
      })
      if (window.connectionsTest.failNextRequest) {
        window.connectionsTest.failNextRequest = false
        throw new Error('Connection request failed for testing')
      }
      if (password !== undefined) connectionStatus.passwordConfigured = true
      const nextTailscale = tailscaleHttps ?? connectionStatus.tailscaleHttps
      if (allowOtherDevices && !connectionStatus.passwordConfigured) {
        throw new Error('Set a valid server password before enabling LAN access.')
      }
      if (allowOtherDevices === connectionStatus.allowOtherDevices && nextTailscale === connectionStatus.tailscaleHttps) {
        connectionStatus = { ...connectionStatus, pending: false, error: undefined }
        return structuredClone(connectionStatus)
      }
      connectionStatus = { ...connectionStatus, pending: true, error: undefined }
      const response = structuredClone(connectionStatus)
      window.setTimeout(() => {
        if (window.connectionsTest.failNextRebind) {
          window.connectionsTest.failNextRebind = false
          connectionStatus = { ...connectionStatus, allowOtherDevices: false, tailscaleHttps: nextTailscale, pending: false, error: 'Port unavailable for testing' }
        } else {
          connectionStatus = { ...connectionStatus, allowOtherDevices, tailscaleHttps: nextTailscale, pending: false, error: undefined }
        }
        window.dispatchEvent(new CustomEvent('fixture:connections-changed', {
          detail: { workspaceId: selectedWorkspace, status: structuredClone(connectionStatus) }
        }))
      }, 50)
      return response
    },
    onChanged: (listener) => {
      const receive = (event: Event): void => listener((event as CustomEvent).detail)
      window.addEventListener('fixture:connections-changed', receive)
      return () => window.removeEventListener('fixture:connections-changed', receive)
    }
  },
  tasks: {
    mergeConflict: async ({ taskId, conflictId }) => {
      if (!activeConflict || activeConflict.taskId !== taskId || activeConflict.id !== conflictId) throw new Error('The conflict session changed')
      conflictReads += 1
      if (query.has('conflictLoadFailure') && conflictReads === 1) throw new Error('Could not read the conflicted files')
      return conflictSnapshot()
    },
    saveMergeConflict: async (input) => {
      window.mergeConflictTest.saves.push(structuredClone(input))
      const file = activeConflictFiles.find((entry) => entry.path === input.path)
      if (!file || file.support !== 'text' || file.contentsHash !== input.expectedContentsHash) throw new Error('The conflicted file changed after it was loaded')
      if (query.has('conflictSaveFailure') && window.mergeConflictTest.saves.length === 1) {
        file.contents = file.contents.replace('12', '14')
        file.contentsHash = `${file.contentsHash}-external`
        throw new Error('The conflicted file changed after it was loaded. Refresh it before saving.')
      }
      if (/^(?:<{7,}|={7,}\s*$|>{7,})/m.test(input.contents)) {
        file.contents = input.contents
        file.contentsHash = `${file.contentsHash}-saved`
      } else {
        activeConflictFiles = activeConflictFiles.filter((entry) => entry.path !== input.path)
      }
      return conflictSnapshot()
    },
    completeMergeConflict: async (input) => {
      window.mergeConflictTest.completions.push(structuredClone(input))
      if (activeConflictFiles.length) throw new Error('Resolve all merge conflicts before completing the merge')
      activeConflict = null
      return update({ ...tasks.find((task) => task.id === input.taskId)!, deliveryStatus: 'approved', mergeConflict: undefined, reviewedAt: Date.now() })
    },
    fixMergeConflictWithAgent: async (input) => {
      window.mergeConflictTest.fixes.push(structuredClone(input))
      await new Promise((resolve) => setTimeout(resolve, 100))
      const task = tasks.find((entry) => entry.id === input.taskId)!
      if (query.has('conflictAgentIncomplete')) return task
      activeConflictFiles = []
      activeConflict = null
      return update({ ...task, deliveryStatus: 'approved', mergeConflict: undefined, reviewedAt: Date.now() })
    },
    abortMergeConflict: async (input) => {
      window.mergeConflictTest.aborts.push(structuredClone(input))
      activeConflictFiles = []
      activeConflict = null
      return update({ ...tasks.find((task) => task.id === input.taskId)!, deliveryStatus: 'reviewable', mergeConflict: undefined, reviewedAt: undefined })
    },
    compact: async () => {},
    issues: async (taskId: string): Promise<TaskIssueSnapshot | null> => issueSnapshots[taskId] ?? null,
    list: async () => tasks.filter((task) => task.workspaceId === selectedWorkspace),
    startOnMachine: async (machineId: string, workspaceId: string, input: IpcRequests['tasks:start']) => {
      window.desktopServerTest.machineStarts.push({ machineId, workspaceId, prompt: input.prompt })
      const task = await window.anvil.tasks.start(input)
      return { ...task, machineId }
    },
    start: async (input: IpcRequests['tasks:start']) => {
      for (const path of input.fileReferences ?? []) {
        if (!input.projectId || !window.fileMentionTest.paths[input.projectId]?.includes(path)) throw new Error(`Referenced file is missing or unavailable: ${JSON.stringify(path)}. Remove the reference or choose the file again.`)
      }
      window.composerTest.starts.push(input)
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (window.composerTest.failNextStart) {
        window.composerTest.failNextStart = false
        throw new Error('Task could not be started')
      }
      if (query.has('startFailure')) throw new Error('Task could not be started')
      const id = `started-${tasks.length}`
      const project = projects.find((project) => project.id === input.projectId)
      const localBranch = input.projectId ? projectBranches[input.projectId] ?? 'main' : undefined
      const worktreeBase = input.projectId
        ? ((await window.anvil.projects.branches(input.projectId)).worktreeBases ?? [])
          .find((candidate) => candidate.ref === input.startBase)?.name ?? 'origin/main'
        : undefined
      const localCheckout = !project || input.checkoutMode === 'local'
      const task: Task = {
        ...base, ...input, workspaceId: input.workspaceId ?? selectedWorkspace, id, title: input.prompt || 'Image task',
        projectId: input.projectId,
        checkoutMode: localCheckout ? 'local' : 'worktree',
        status: 'running', deliveryStatus: project ? 'working' : 'unavailable', endedAt: undefined, reviewedAt: undefined,
        startedAt: Date.now(), workingStartedAt: Date.now(), filesChanged: 0, additions: 0, deletions: 0,
        branchName: localCheckout ? localBranch : `anvil/${id}`,
        baseBranch: localCheckout ? localBranch : worktreeBase,
        cwd: !project ? `/tmp/anvil-workspaces/${selectedWorkspace}/tasks/${id}` : localCheckout ? project.path : `/tmp/anvil-worktrees/${id}`
      }
      tasks = [task, ...tasks]
      return task
    },
    steer: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:steering', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('steerFailure')) throw new Error('The agent rejected steering')
      const task = tasks.find((task) => task.id === input.taskId)!
      if (task.status === 'running' && input.mode === 'queue') {
        update({ ...task, promptQueue: [...(task.promptQueue ?? []), {
          id: `queued-${Date.now()}`, message: input.message, queuedAt: Date.now(),
          ...(input.model ? { model: input.model } : {}), ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {})
        }] })
        return
      }
      update({
        ...task, status: 'running', deliveryStatus: 'working', endedAt: undefined,
        ...(task.status !== 'running' && input.model ? { model: input.model } : {}),
        ...(task.status !== 'running' && input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {})
      })
    },
    removeQueued: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:queue', { detail: { action: 'remove', ...input } }))
      const { taskId, id } = input
      const task = tasks.find((task) => task.id === taskId)!
      update({ ...task, promptQueue: (task.promptQueue ?? []).filter((item) => item.id !== id) })
    },
    editQueued: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:queue', { detail: { action: 'edit', ...input } }))
      const { taskId, id, message } = input
      const task = tasks.find((task) => task.id === taskId)!
      update({ ...task, promptQueue: (task.promptQueue ?? []).map((item) => item.id === id ? { ...item, message } : item) })
    },
    steerQueued: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:queue', { detail: { action: 'steer', ...input } }))
      const { taskId, id } = input
      const task = tasks.find((task) => task.id === taskId)!
      update({ ...task, promptQueue: (task.promptQueue ?? []).filter((item) => item.id !== id) })
    },
    events: async (taskId: string) => taskHistory(taskId),
    media: async (taskId: string) => taskHistory(taskId).flatMap((event) => event.media?.length ? [{
      eventId: event.id, sequence: event.sequence ?? 0, workerId: event.workerId, ts: event.ts, source: event.media[0].source, media: event.media
    }] : []),
    mediaUrl: async (taskId, media) => `/task-media/fixture/${taskId}/${media.id}`,
    eventsPage: async (input) => {
      window.outputTest.requests.push(input)
      if (window.outputTest.hold) await new Promise<void>((resolve, reject) => {
        releaseOutput = (fail) => fail ? reject(new Error('Output history unavailable')) : resolve()
      })
      if (window.outputTest.failNext) {
        window.outputTest.failNext = false
        throw new Error('Output history unavailable')
      }
      return pageTaskEvents(taskHistory(input.taskId), input)
    },
    usageTurns: async () => [],
    diff: async () => {
      diffRequests += 1
      if (query.has('diffFailure') && diffRequests === 1) throw new Error('Could not load the task diff')
      return query.has('emptyDiff') ? { patch: '', commits: [] } : reviewDiff
    },
    issueDiff: async ({ taskId, issueId }: { taskId: string; issueId: string }) => {
      window.dispatchEvent(new CustomEvent('fixture:issue-diff', { detail: { taskId, issueId } }))
      if (query.has('issueDiffFailure')) throw new Error('Could not load the subtask diff')
      return reviewDiff
    },
    mergePreview: async (taskId: string): Promise<TaskMergePreview> => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (query.has('mergePreviewFailure')) throw new Error('Check out a branch before merging')
      return {
        sourceBranch: tasks.find((task) => task.id === taskId)!.branchName!, targetBranch: 'user-current',
        sourceCommit: 'source-head', targetCommit: 'target-head', commitCount: Number(query.get('mergeCommitCount') ?? 3)
      }
    },
    approve: async (input: { taskId: string; preview: TaskMergePreview }) => {
      window.dispatchEvent(new CustomEvent('fixture:approval', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('mergeFailure')) throw new Error('Merge failed. The task was not merged.')
      if (query.has('mergeConflict')) return beginConflict(input.taskId, 'merge')
      return update({ ...tasks.find((task) => task.id === input.taskId)!, deliveryStatus: 'approved', reviewedAt: Date.now() })
    },
    mergeAndPushPreview: async (taskId: string): Promise<TaskMergeAndPushPreview> => ({
      ...await window.anvil.tasks.mergePreview(taskId),
      remote: 'origin', remoteTargetCommit: 'c'.repeat(40), remoteUrlHash: 'd'.repeat(64)
    }),
    mergeAndPush: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:merge-and-push', { detail: input }))
      if (query.has('mergeConflict')) return beginConflict(input.taskId, 'merge_and_push')
      return update({ ...tasks.find((task) => task.id === input.taskId)!, deliveryStatus: 'approved', reviewedAt: Date.now() })
    },
    pushPreview: async (): Promise<TaskPushPreview> => ({
      targetBranch: 'user-current', targetCommit: 'e'.repeat(40), remote: 'origin',
      remoteTargetCommit: 'c'.repeat(40), remoteUrlHash: 'd'.repeat(64)
    }),
    push: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:push', { detail: input }))
      const task = tasks.find((task) => task.id === input.taskId)!
      const pushed = task.shippedCommit ?? task.headCommit
      return update({ ...task, ...(pushed ? { pushedCommit: pushed } : {}) })
    },
    syncStatus: async (): Promise<BranchSyncStatus> => {
      const behind = Number(query.get('quickBehind') ?? 0)
      return {
        branch: 'user-current', localCommit: 'e'.repeat(40), remoteCommit: 'c'.repeat(40), ahead: 0, behind,
        overlappingPaths: query.has('quickBehindOverlap') ? ['src/App.tsx'] : []
      }
    },
    pull: async (input): Promise<BranchSyncStatus> => {
      window.dispatchEvent(new CustomEvent('fixture:pull', { detail: input }))
      return { branch: input.branch, localCommit: input.remoteCommit, remoteCommit: input.remoteCommit, ahead: 0, behind: 0, overlappingPaths: [] }
    },
    commitLocal: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:quick-commit', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (query.has('quickCommitFailure')) throw new Error('The task files no longer have changes to commit')
      return update({
        ...tasks.find((task) => task.id === input.taskId)!,
        deliveryStatus: 'approved', headCommit: 'quick-commit', reviewedAt: Date.now(),
        ...(input.push ? { pushedCommit: 'quick-commit' } : {})
      })
    },
    draftCommitMessage: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:commit-draft', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('commitDraftFailure')) throw new Error('The agent could not draft a commit message.')
      return 'fix: clamp output rows by measured truncation'
    },
    runChecks: async (taskId: string) => {
      window.dispatchEvent(new CustomEvent('fixture:run-checks', { detail: { taskId } }))
      const task = tasks.find((item) => item.id === taskId)!
      const command = 'npm run typecheck && npm test'
      const startedAt = Date.now()
      update({ ...task, checks: { status: 'running', command, headCommit: task.headCommit, startedAt, output: '> typecheck\n' } })
      await new Promise((resolve) => setTimeout(resolve, Number(query.get('checksDelay') ?? 600)))
      const failed = query.has('checksFailure')
      return update({ ...tasks.find((item) => item.id === taskId)!, checks: {
        status: failed ? 'failed' : 'passed', command, headCommit: task.headCommit, startedAt, finishedAt: Date.now(), exitCode: failed ? 1 : 0,
        output: failed
          ? '> typecheck\nsrc/sidebar.ts(3,3): error TS2353: Object literal may only specify known properties, and \'showBranch\' does not exist in type \'SidebarOptions\'.\n'
          : '> typecheck\n> test\n 42 passed (3.1s)\n'
      } })
    },
    undoShip: async (taskId: string) => {
      window.dispatchEvent(new CustomEvent('fixture:undo-ship', { detail: { taskId } }))
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (query.has('undoShipFailure')) throw deliveryFailure(taskId, 'Could not undo the ship', 'main has moved since this task was shipped. Undo only works while the shipped commit is the latest one on main.')
      return update({
        ...tasks.find((task) => task.id === taskId)!,
        deliveryStatus: 'reviewable', shippedCommit: undefined, shippedHead: undefined, pushedCommit: undefined, reviewedAt: undefined
      })
    },
    ship: async (input) => {
      window.dispatchEvent(new CustomEvent('fixture:ship', { detail: input }))
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (query.has('shipFailure')) throw deliveryFailure(input.taskId, 'Could not ship', 'Commit or stash local changes in the project before merging this task.')
      if (query.has('mergeFailure')) throw deliveryFailure(input.taskId, 'Could not ship', 'Merge failed. The task was not merged.')
      if (query.has('mergePreviewFailure')) throw deliveryFailure(input.taskId, 'Could not ship', 'The ship target branch main does not exist in this project. Choose another branch in the project settings.')
      if (query.has('mergeConflict')) return beginConflict(input.taskId, input.push ? 'merge_and_push' : 'merge')
      return update({
        ...tasks.find((task) => task.id === input.taskId)!,
        deliveryStatus: 'approved', shippedCommit: 'shipped-commit', reviewedAt: Date.now(),
        ...(input.push && !query.has('shipWithoutPush') ? { pushedCommit: 'shipped-commit' } : {})
      })
    },
    onEvent: (listener: (event: TaskEvent) => void) => {
      const receive = (event: Event) => {
        const output = (event as CustomEvent<TaskEvent>).detail
        const history = taskHistory(output.taskId)
        const index = history.findIndex((row) => row.id === output.id)
        output.sequence ??= index === -1 ? (history.at(-1)?.sequence ?? 0) + 1 : history[index].sequence
        if (index === -1) history.push(output)
        else history[index] = output
        listener(output)
      }
      window.addEventListener('fixture:output', receive)
      return () => window.removeEventListener('fixture:output', receive)
    },
    onUpdated: (listener: (task: Task) => void) => { updates.add(listener); return () => updates.delete(listener) },
    onDeleted: () => () => undefined,
    delete: async (taskId: string) => {
      if (query.has('deleteFailure')) throw new Error('Deletion failed for testing')
      tasks = tasks.filter((task) => task.id !== taskId)
    },
    cancel: async (taskId) => {
      update({ ...tasks.find((task) => task.id === taskId)!, status: 'cancelled' })
      return true
    },
    settle: async (taskId: string) => {
      if (query.has('settleFailure')) throw new Error('Settlement failed for testing')
      const task = tasks.find((item) => item.id === taskId)!
      if (!canSettleTask(task)) throw new Error('Task is not eligible to settle')
      return update({ ...task, settledAt: Date.now() })
    }
  },
  taskResultNotices: {
    list: async ({ workspaceId, projectId }) => structuredClone(taskResultNotices.filter((notice) =>
      notice.workspaceId === workspaceId && (projectId === undefined || notice.projectId === projectId)
    )),
    markSeen: async ({ workspaceId, noticeId }) => {
      window.morningBriefTest.calls.push({ operation: 'seen', workspaceId, noticeId })
      if (window.morningBriefTest.delay) await new Promise((resolve) => setTimeout(resolve, window.morningBriefTest.delay))
      if (window.morningBriefTest.failNext) {
        window.morningBriefTest.failNext = false
        throw new Error('Could not update the morning brief')
      }
      const notice = taskResultNotices.find((item) => item.workspaceId === workspaceId && item.id === noticeId)
      if (!notice) throw new Error('Task result notice not found')
      const seen = notice.seenAt === undefined ? { ...notice, seenAt: Date.now() } : notice
      taskResultNotices = taskResultNotices.map((item) => item.id === noticeId ? seen : item)
      persistWorkspaces()
      publishTaskResultNotice({ workspaceId, projectId: seen.projectId, noticeId, notice: seen })
      return structuredClone(seen)
    },
    dismiss: async ({ workspaceId, noticeId }) => {
      window.morningBriefTest.calls.push({ operation: 'dismiss', workspaceId, noticeId })
      if (window.morningBriefTest.delay) await new Promise((resolve) => setTimeout(resolve, window.morningBriefTest.delay))
      if (window.morningBriefTest.failNext) {
        window.morningBriefTest.failNext = false
        throw new Error('Could not update the morning brief')
      }
      const notice = taskResultNotices.find((item) => item.workspaceId === workspaceId && item.id === noticeId)
      if (!notice) throw new Error('Task result notice not found')
      const dismissed = notice.dismissedAt === undefined ? { ...notice, dismissedAt: Date.now() } : notice
      taskResultNotices = taskResultNotices.map((item) => item.id === noticeId ? dismissed : item)
      persistWorkspaces()
      publishTaskResultNotice({ workspaceId, projectId: dismissed.projectId, noticeId, notice: dismissed })
      return structuredClone(dismissed)
    },
    onChanged: (listener) => {
      taskResultNoticeListeners.add(listener)
      return () => taskResultNoticeListeners.delete(listener)
    }
  },
  comments: {
    send: async (taskId) => {
      comments = comments.map((comment) => comment.taskId === taskId ? { ...comment, sentAt: Date.now() } : comment)
      return { task: tasks.find((task) => task.id === taskId)!, comments: comments.filter((comment) => comment.taskId === taskId) }
    },
    list: async (taskId: string) => comments.filter((comment) => comment.taskId === taskId),
    add: async (input: Pick<TaskComment, 'taskId' | 'file' | 'side' | 'lineNumber' | 'body'>) => {
      comments = [...comments, { ...input, id: `comment-${comments.length}`, createdAt: now, sentAt: null }]
      return comments.filter((comment) => comment.taskId === input.taskId)
    },
    remove: async (input: { taskId: string; id: string }) => {
      comments = comments.filter((comment) => comment.id !== input.id)
      return comments.filter((comment) => comment.taskId === input.taskId)
    }
  },
}

const servicesDelay = Number(query.get('servicesDelay') ?? 0)
setTimeout(() => {
  deliverReadiness(query.has('servicesFailure')
    ? { ok: false, message: 'Anvil services failed to start' }
    : { ok: true })
}, servicesDelay)

const outputTaskId = query.get('task') ?? 'output'
const outputTask = tasks.find((task) => task.id === outputTaskId) ?? tasks.find((task) => task.id === 'output')!
const stopInitialView = useStore.subscribe((state) => {
  if (!state.ready) return
  stopInitialView()
  if (query.get('scenario') === 'output') {
    useStore.setState({ activeProjectId: outputTask.projectId, view: { kind: 'task', taskId: outputTask.id } })
  } else if (query.get('scenario') === 'review') {
    useStore.setState({ activeProjectId: projects[0].id, view: { kind: 'task', taskId: 'review' } })
  }
})
const { App } = await import('../../../apps/web/src/App')
// Opt-in hook harness until the Issues panel is added. Existing scenarios use App.
function IssuesRefreshFixture(): React.JSX.Element {
  const [taskId, setTaskId] = useState('output')
  const [enabled, setEnabled] = useState(false)
  const issues = useTaskIssues(taskId, enabled, 'child')
  return <>
    <button onClick={() => setEnabled(!enabled)}>Toggle issues</button>
    <button onClick={() => setTaskId(taskId === 'output' ? 'approved' : 'output')}>Switch task</button>
    <button onClick={() => useStore.setState({ tasks: tasks.filter((task) => task.id !== taskId) })}>Delete task</button>
    <output aria-label="Issue snapshot">{JSON.stringify(issues)}</output>
  </>
}
if (query.has('issuesRefresh')) useStore.setState({ tasks })
function WorkspaceControls(): React.JSX.Element {
  const workspaces = useStore((state) => state.workspaces)
  const active = useStore((state) => state.activeWorkspaceId)
  const [name, setName] = useState('Work')
  return <div style={{ position: 'fixed', right: 12, top: 12, zIndex: 1000, background: '#20242b', padding: 8 }}>
    <label>Test workspace <select aria-label="Test workspace" value={active ?? ''} onChange={(event) => void window.workspaceTest.select(event.target.value)}>
      {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
    </select></label>
    <input aria-label="Test workspace name" value={name} onChange={(event) => setName(event.target.value)} />
    <button onClick={() => void window.workspaceTest.create(name)}>Create test workspace</button>
  </div>
}
createRoot(document.getElementById('root')!).render(query.has('issuesRefresh') ? <IssuesRefreshFixture /> : <><App />{query.has('workspaces') && <WorkspaceControls />}</>)

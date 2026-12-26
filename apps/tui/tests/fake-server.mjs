import { createServer } from 'node:http'

const port = Number(process.argv[2])
const now = Date.now()
const minute = 60_000
const streams = new Set()
const calls = []
let paused = false

const task = (id, title, patch = {}) => ({
  id, workspaceId: 'w1', projectId: 'p1', kind: 'task', checkoutMode: 'worktree', agentId: 'codex', agentLabel: 'Codex',
  model: 'gpt-5.5', reasoningEffort: 'high', prompt: title, title, cwd: '/work/anvil', status: 'succeeded', deliveryStatus: 'reviewable',
  startedAt: now - 60 * minute, endedAt: now - 30 * minute, sessionId: `s-${id}`, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0,
  costUsd: null, filesChanged: 0, additions: 0, deletions: 0, triage: {}, ...patch
})

const tasks = new Map([
  task('run', 'Reconnect the event stream at once', {
    prompt: 'The desktop app shows the reconnect banner on every short network drop.\n\nRetry at once the first time, and only show the banner when the second try fails too.',
    status: 'running', deliveryStatus: 'working', startedAt: now - 11 * minute, endedAt: null, workingTimeMs: 0, workingStartedAt: now - 11 * minute,
    contextUsed: 124_000, contextSize: 200_000, totalTokens: 1_840_000, inputTokens: 1_700_000, cachedTokens: 1_410_000, outputTokens: 140_000, costUsd: 3.42
  }),
  task('review', 'Review sidebar changes', {
    agentId: 'claude', agentLabel: 'Claude Code', model: 'opus', projectId: 'p1', filesChanged: 3, additions: 24, deletions: 9, branchName: 'anvil/sidebar-changes',
    baseBranch: 'main', baseCommit: 'aaa', headCommit: 'bbb', workingTimeMs: 754_000, contextUsed: 51_000, contextSize: 200_000,
    checks: { status: 'passed', command: 'npm test', output: '', exitCode: 0 }
  }),
  task('gate', 'Plan the settings migration', {
    status: 'pending', deliveryStatus: 'preparing', factoryRun: { name: 'Plan first', stage: 'plan', gateKind: 'approval', waitingFor: '## Plan\n\n1. Add a `version` column to `settings`.\n2. Copy the old rows and keep the old table for one release.\n3. Switch the readers.\n\nThe migration takes about 2 seconds on the largest workspace.' }
  }),
  task('question', 'Pick a chart library', {
    projectId: 'p2', status: 'pending', deliveryStatus: 'preparing', factoryRun: { name: 'Research', stage: 'ask', gateKind: 'question', waitingFor: 'Should the charts work without JavaScript?' }
  }),
  task('failed', 'Retry provider setup', { projectId: 'p2', status: 'failed', deliveryStatus: 'agent_failed', error: 'The provider rejected the request: rate limit reached.' }),
  task('big', 'Port the whole test suite', { projectId: 'p2', status: 'running', deliveryStatus: 'working', startedAt: now - 200 * minute, endedAt: null, contextUsed: 150_000, contextSize: 200_000 }),
  task('crew', 'Add an export button', {
    crewPattern: 'builder-verifier', filesChanged: 2, additions: 40, deletions: 3, branchName: 'anvil/export', baseBranch: 'main', baseCommit: 'aaa', headCommit: 'ccc'
  }),
  task('done', 'Polish task cards', { deliveryStatus: 'approved', shippedCommit: 'c1', pushedCommit: 'c1', triage: { seenAt: now } }),
  task('wide', '修复侧边栏 emoji 👩‍💻 对齐', { deliveryStatus: 'no_changes', triage: { seenAt: now } }),
  task('session', 'Plan the 3.1 release', { kind: 'session', checkoutMode: 'local', deliveryStatus: 'no_changes', triage: { seenAt: now } }),
  task('child', 'Write the release notes', { parentTaskId: 'session', status: 'running', deliveryStatus: 'working', startedAt: now - 4 * minute, endedAt: null }),
  task('finished', 'Check the changelog', { parentTaskId: 'session', deliveryStatus: 'approved', triage: { seenAt: now } }),
  task('chat', 'Explain the event stream', { kind: 'session', checkoutMode: 'local', deliveryStatus: 'no_changes', triage: { seenAt: now } }),
  task('old', 'Rename the workspace menu', { deliveryStatus: 'approved', settledAt: now - 20 * minute })
].map((item) => [item.id, item]))

let sequence = 0
const event = (taskId, id, category, text, patch = {}) => ({
  id, taskId, sequence: ++sequence, ts: patch.ts ?? now - 11 * minute + sequence % 60 * 9_000, stream: category === 'system' ? 'system' : 'stdout', kind: 'output', category, text, ...patch
})

const tool = (taskId, id, text, output, patch = {}) => {
  const use = event(taskId, `tool-use:${id}`, 'tool_use', text, { title: patch.title, edits: patch.edits })
  return [use, event(taskId, `tool-result:${id}`, patch.failed ? 'error' : 'tool_result', output, { ts: use.ts + (patch.ms ?? 200) })]
}

const history = new Map()
history.set('run', [
  event('run', 'think-0', 'thinking', 'I should find where the banner is shown first.\nThen look at the retry delay.'),
  ...tool('run', 1, 'Grep\nreconnect', 'src/net/stream.ts:14\nsrc/net/backoff.ts:3\nsrc/ui/Banner.tsx:22'),
  ...tool('run', 2, 'Read\n/work/anvil/src/net/stream.ts', 'export function watchdog(stream) {\n}\n'.repeat(12)),
  ...tool('run', 3, 'Read\n/work/anvil/src/net/backoff.ts', 'export const QUIET_MS = 45_000\n'.repeat(8)),
  ...tool('run', 4, 'Read\n/work/anvil/src/ui/Banner.tsx', '<Banner />\n'.repeat(30)),
  ...tool('run', 5, 'Bash\ngit log --oneline -5 -- src/net', '9a1 one\n8b2 two\n7c3 three\n6d4 four\n5e5 five', { title: 'See recent changes' }),
  event('run', 'msg-1', 'message', 'The first retry waits a full second, so **every drop** shows the banner. I will retry at once instead.'),
  ...tool('run', 6, 'Edit\n/work/anvil/src/net/stream.ts', 'Edited', { edits: [{ path: '/work/anvil/src/net/stream.ts', additions: 3, deletions: 1, hunks: '@@ -12,4 +12,6 @@\n export function watchdog(stream: EventStream) {\n-  stream.on("error", () => reconnect())\n+  let timer = setTimeout(fire, QUIET_MS)\n+  function fire() {\n+    stream.close()\n   reconnect()' }] }),
  ...tool('run', 7, 'Bash\nnpm test -- net/', 'ok', { title: 'Run the network tests', ms: 6_000 }),
  ...tool('run', 8, 'Bash\nnpm run typecheck', 'src/net/stream.ts(14,3): error TS2304: Cannot find name QUIET_MS.\nFound 1 error.', { failed: true, ms: 3_000 }),
  ...tool('run', 9, 'anvil_browser/take_snapshot\nhttp://localhost:5173/tasks', 'one\ntwo\nthree', { ms: 2_000 }),
  event('run', 'think-1', 'thinking', 'The constant lives in backoff.ts, so I need to import it.'),
  ...tool('run', 10, 'Edit\n/work/anvil/src/net/stream.ts', 'Edited', { edits: [{ path: '/work/anvil/src/net/stream.ts', additions: 1, deletions: 0, hunks: '@@ -1,1 +1,2 @@\n import { reconnect } from "./reconnect"\n+import { QUIET_MS } from "./backoff"' }] }),
  ...tool('run', 11, 'Bash\nnpm run typecheck', 'Done', { ms: 4_000 }),
  event('run', 'tool-use:12', 'tool_use', 'Bash\nnpm test -- net/ --reporter=dot')
])
history.set('review', [
  ...tool('review', 1, 'Read\n/work/anvil/src/Sidebar.tsx', 'export {}\n'.repeat(8)),
  ...tool('review', 2, 'Bash\nnpm test', '\u001b[32mPASS\u001b[0m 214 tests\u001b]0;owned\u0007\n\u001b[2Jdone', { ms: 42_000 }),
  event('review', 'msg', 'message', '# Sidebar changes\n\nThe sidebar now groups tasks by **what they need from you**. Three things changed:\n\n- Rows show the project next to the title, and long titles end with an ellipsis instead of wrapping.\n- `SidebarTask` no longer re-renders on each stream event.\n- Failed tasks sort first.\n\n```tsx\nexport function SidebarTask({ task }: Props) {\n  const status = taskStatus(task) // one source\n  return <Row tone={status.tone}>{task.title}</Row>\n}\n```\n\n| Check | Result |\n|---|---|\n| Unit tests | 214 passed |\n| Typecheck | clean |\n\n> The Android list still uses the old order.\n\nSee [the design notes](https://example.com/notes) for the rest.')
])
history.set('gate', [event('gate', 'm', 'message', 'I read the settings code. This is the plan.')])
history.set('question', [...tool('question', 1, 'WebSearch\ncharts without javascript', 'a\nb'), event('question', 'm', 'message', 'I found three options.')])
history.set('failed', [event('failed', 'e', 'error', 'HTTP 429 from provider\nretry-after: 30', { stream: 'stderr' })])
history.set('crew', [
  { ...event('crew', 'tool-use:c1', 'tool_use', 'Edit\n/work/anvil/src/Export.tsx'), workerId: 'b1' },
  { ...event('crew', 'tool-result:c1', 'tool_result', 'Edited'), workerId: 'b1' },
  { ...event('crew', 'tool-use:c2', 'tool_use', 'Bash\nnpm test -- export'), workerId: 'v1' }
])
const crew = {
  crew: { taskId: 'crew', pattern: 'builder-verifier', workflow: { roles: { builder: [{ agentId: 'codex' }], verifier: [{ agentId: 'claude' }] }, maxRounds: 1, maxParallelSessions: 4 }, stage: 'Done', round: 1, status: 'complete', userRequest: 'Add an export button', createdAt: now - 60 * minute, updatedAt: 1 },
  workers: [
    { id: 'b1', taskId: 'crew', role: 'builder', label: 'Builder', agentId: 'codex', model: 'gpt-5.5', status: 'succeeded', assignment: { quotes: [], summary: 'Build the export button' }, inputTokens: 1, outputTokens: 1, cachedTokens: 0, totalTokens: 182_000, costUsd: 0.61, createdAt: 1, startedAt: now - 60 * minute, endedAt: now - 51 * minute },
    { id: 'v1', taskId: 'crew', role: 'verifier', label: 'Verifier', agentId: 'claude', model: 'opus', status: 'succeeded', assignment: { quotes: [] }, inputTokens: 1, outputTokens: 1, cachedTokens: 0, totalTokens: 64_000, costUsd: 0.4, createdAt: 2, startedAt: now - 50 * minute, endedAt: now - 47 * minute }
  ],
  messages: [], results: [{ id: 'r1', taskId: 'crew', workerId: 'v1', round: 1, kind: 'verdict', payload: { verdict: 'fail', summary: 'Two problems', findings: [] }, createdAt: 3 }],
  items: [
    { id: 'i1', taskId: 'crew', workerId: 'b1', kind: 'done', title: 'Added the button', createdAt: 4 },
    { id: 'q1', taskId: 'crew', workerId: 'b1', kind: 'question', title: 'Which format should the export use?', options: ['CSV', 'JSON'], createdAt: 5 }
  ],
  issues: [
    { key: 'k1', severity: 'high', body: 'The export drops rows with quotes in them.', file: 'src/export.ts', line: 42, sources: ['Verifier'], workerIds: ['v1'], refs: [], state: 'open' },
    { key: 'k2', severity: 'low', body: 'The button has no tooltip.', file: 'src/Export.tsx', sources: ['Verifier'], workerIds: ['v1'], refs: [], state: 'open' }
  ]
}
const crewChanged = (patch) => { Object.assign(crew.crew, patch, { updatedAt: crew.crew.updatedAt + 1 }); emit('crew:updated', crew) }

let factoryActive = 'builder'
const factoryDoc = (id, name, description) => ({
  id, revision: '1', name, description, errors: [], defaultModel: { agentId: 'codex', model: 'gpt-5.5' }, workerModels: { reviewer: { agentId: 'claude', model: 'opus' } },
  files: { 'factory.yaml': `name: ${name}\n`, 'workers/lead/worker.md': '---\nname: lead\n---\nPlan and build.\n', 'workers/reviewer/worker.md': '---\nname: reviewer\n---\nCheck it.\n' },
  blueprint: { 'x-anvil-strategy': { profile: 'custom' }, worker: 'lead', start: { to: 'plan' }, stages: {
    plan: { worker: 'lead', prompt: 'Plan it.', gates: { approval: { prompt: 'Approve this plan?', outputs: 'x', 'x-anvil-kind': 'approval' } }, to: 'build' },
    build: { worker: 'lead', prompt: 'Build it.', to: 'verify' },
    verify: { worker: 'reviewer', prompt: 'Check it.', to: [{ stage: 'build', when: 'The checks failed' }, { stage: 'end', when: 'Everything passes' }] }
  } }
})
const factories = new Map([['builder', factoryDoc('builder', 'Builder', 'Plans, builds and verifies a change.')], ['research', factoryDoc('research', 'Research', 'Reads first, then answers.')]])
const factorySaved = (doc) => { factories.set(doc.id, doc); emit('factories:changed', { id: doc.id }); return doc }
history.set('done', [event('done', 'm', 'message', 'Done.')])
history.set('old', [event('old', 'm', 'message', 'Renamed.')])
history.set('wide', [
  ...tool('wide', 1, 'Bash\necho "日本語 👍🏽 é"', '日本語 👍🏽 é\n한국어'),
  event('wide', 'm', 'message', '对齐问题来自 emoji 的宽度。现在每一行都按显示宽度计算,所以 👩‍💻 和 汉字 不会再错位。This line mixes both 日本語 and English so that it wraps at the right place.')
])

const big = []
for (let index = 0; big.length < 5_000; index++) {
  if (index % 40 === 39) big.push(event('big', `say-${index}`, 'message', `Batch ${index} is ported. The next one covers \`suite-${index}\`.`))
  else if (index % 9 === 4) big.push(event('big', `think-${index}`, 'thinking', `Check the fixtures of suite ${index}.`))
  else if (index % 7 === 3) big.push(...tool('big', `b${index}`, `Edit\n/work/anvil/tests/suite-${index}.test.ts`, 'Edited', { edits: [{ path: `/work/anvil/tests/suite-${index}.test.ts`, additions: 2, deletions: 1, hunks: `@@ -1,2 +1,3 @@\n import { it } from "vitest"\n-it("old ${index}")\n+it("new ${index}", () => {\n+  expect(${index}).toBe(${index})` }] }))
  else if (index % 3 === 0) big.push(...tool('big', `b${index}`, `Bash\nnpx vitest run tests/suite-${index}.test.ts`, `line\n`.repeat(20), { ms: 1_500, failed: index % 60 === 0 }))
  else big.push(...tool('big', `b${index}`, `Read\n/work/anvil/tests/suite-${index}.test.ts`, 'source line\n'.repeat(60)))
}
history.set('big', big.slice(0, 5_000))

const patch = `diff --git a/src/Sidebar.tsx b/src/Sidebar.tsx
--- a/src/Sidebar.tsx
+++ b/src/Sidebar.tsx
@@ -10,5 +10,7 @@ export function Sidebar() {
   const tasks = useTasks()
-  const groups = sortByDate(tasks)
+  const groups = groupByNeed(tasks)
+  // Failed tasks first
+  groups.sort((a, b) => a.rank - b.rank)
   return (
     <nav aria-label="Tasks">
       {groups.map((group) => <Group key={group.id} {...group} />)}
diff --git a/src/group.ts b/src/group.ts
new file mode 100644
--- /dev/null
+++ b/src/group.ts
@@ -0,0 +1,4 @@
+export type Need = 'you' | 'running' | 'done'
+export function groupByNeed(tasks: Task[]): Group[] {
+  return []
+}
diff --git a/docs/old.md b/docs/old.md
deleted file mode 100644
--- a/docs/old.md
+++ /dev/null
@@ -1,2 +0,0 @@
-# Old
-Removed text.
`

const agents = [
  { id: 'codex', label: 'Codex', description: '', command: 'codex', args: [], executionProtocol: 'codex-app-server', supportsSteering: true, supportsCompaction: true },
  { id: 'claude', label: 'Claude Code', description: '', command: 'claude', args: [], executionProtocol: 'claude-code', supportsSteering: true, supportsCompaction: true },
  { id: 'antigravity', label: 'Antigravity', description: '', command: 'agy', args: [], executionProtocol: 'antigravity-cli' },
  { id: 'openrouter', label: 'OpenRouter', description: '', args: [], executionProtocol: 'openrouter' }
]
const models = {
  codex: { models: ['gpt-5.5', 'gpt-5.5-mini'], displayByModel: { 'gpt-5.5': { name: 'GPT-5.5' }, 'gpt-5.5-mini': { name: 'GPT-5.5 mini' } }, reasoningByModel: { 'gpt-5.5': { options: [{ id: 'low', level: 'low' }, { id: 'medium', level: 'medium' }, { id: 'high', level: 'high' }], default: 'medium' } } },
  claude: { models: ['opus', 'sonnet'], displayByModel: {}, reasoningByModel: {} }
}

const projects = [{ id: 'p1', name: 'Anvil', path: '/work/anvil', createdAt: 1, shipPushes: true, finishOnPush: false }, { id: 'p2', name: 'Workbench', path: '/work/bench', createdAt: 1, shipPushes: false, finishOnPush: false }]
if (process.env.FAKE_EMPTY) { projects.length = 0; tasks.clear() }
const folders = { '/home/me/': ['Desktop', 'code', 'notes'], '/home/me/code/': ['anvil', 'anvil-site', 'blog'] }
const repositories = new Set(projects.map((project) => project.id))

const accounts = new Map()
const account = (agentId, change = {}) => {
  const state = { workspaceId: 'w1', agentId, workspaceName: 'Default', status: 'signed-out', accounts: [], busy: false, ...change }
  accounts.set(agentId, state)
  emit('accounts:changed', state)
  return state
}
const terminal = { data: '', sequence: 0 }
const print = (data) => { terminal.data += data; emit('terminals:output', { sessionId: 'pty', data, sequence: ++terminal.sequence }) }

let pendingFactory
let selected = 'w1'
const snapshot = () => ({
  workspaces: [{ id: 'w1', name: 'Default', createdAt: 1 }, ...process.env.FAKE_EMPTY ? [] : [{ id: 'w2', name: 'Side', createdAt: 2 }]], workspace: selected === 'w1' ? { id: 'w1', name: 'Default', createdAt: 1 } : { id: 'w2', name: 'Side', createdAt: 2 },
  settings: { autoCompactContext: true, contextCompactionThreshold: 75 },
  preferences: { composer: { agentId: 'codex', modelsByAgent: { codex: 'gpt-5.5' }, reasoningByAgentModel: { '["codex","gpt-5.5"]': 'high' } }, lastProjectId: 'p1' },
  projects: selected === 'w1' ? projects : [],
  tasks: selected === 'w1' ? [...tasks.values()] : [], taskResultNotices: []
})

const emit = (channel, payload) => { for (const stream of streams) stream.write(`data: ${JSON.stringify({ channel, payload })}\n\n`) }
const update = (id, change) => { tasks.set(id, { ...tasks.get(id), ...change }); emit('task:updated', tasks.get(id)); return tasks.get(id) }
const append = (id, item) => {
  const list = history.get(id)
  const index = list.findIndex((other) => other.id === item.id)
  if (index < 0) list.push(item)
  else list[index] = item = { ...item, sequence: list[index].sequence }
  emit('task:event', item)
}

const stream = (id, text, step, every, done) => {
  const message = event(id, `live-${sequence}`, 'message', '', { ts: Date.now() })
  let end = 0
  const timer = setInterval(() => {
    end = Math.min(text.length, end + step)
    append(id, { ...message, text: text.slice(0, end) })
    if (end === text.length) { clearInterval(timer); done?.() }
  }, every)
}

const longText = Array.from({ length: 400 }, (_, index) => index % 12 === 5
  ? `\`\`\`ts\nexport const step${index} = async (input: string) => {\n  return input.length > ${index} // check\n}\n\`\`\``
  : `Paragraph ${index} explains **what changed** in \`module-${index}\` and why the old code was slow, with enough words to wrap more than once on a normal terminal.`).join('\n\n')

const handlers = {
  'workspaces:snapshot': snapshot,
  'agents:list': () => agents,
  'agents:models': ({ agentId }) => models[agentId],
  'agents:commands': () => ({ commands: [{ name: '/review', description: 'Review the current changes', source: 'agent', kind: 'command', insertText: '/review' }, { name: '/tests', description: 'Write tests for the changed code', source: 'project', kind: 'command', insertText: '/tests' }] }),
  'workflows:list': () => ({ selected: 'agent', options: [
    { id: 'agent', kind: 'agent', label: 'Single agent', description: 'Run a task without a crew or factory.' },
    { id: 'builder-verifier', kind: 'crew', label: 'Builder + verifier', description: 'One agent builds, then a fresh agent checks the result.', seat: { agentId: 'claude', model: 'opus' } },
    { id: 'council', kind: 'crew', label: 'Council of models', description: 'Several models plan and vote.' },
    ...[...factories.values()].map((item) => ({ id: `factory:${item.id}`, kind: 'factory', label: item.name, description: item.description }))
  ] }),
  'factories:list': () => ({ root: '/data/factories', active: factoryActive, items: [...factories.values()].map(({ id, name, description, blueprint }) => ({ id, name, description, stages: Object.keys(blueprint.stages).length })) }),
  'factories:get': ({ id }) => { if (!factories.has(id)) throw new Error('Unknown factory'); return factories.get(id) },
  'factories:create': ({ name, source }) => factorySaved({ ...structuredClone(factories.get(source?.id ?? 'builder')), id: name.toLowerCase().replaceAll(' ', '-'), name, revision: '1' }),
  'factories:select': ({ id }) => { factoryActive = id; emit('factories:changed', { id }) },
  'factories:edit': ({ files, changes }) => {
    const doc = structuredClone([...factories.values()].find((item) => item.files['factory.yaml'] === files['factory.yaml']))
    for (const change of changes) {
      if (change.kind === 'description') doc.description = change.description
      if (change.kind === 'strategy') doc.blueprint['x-anvil-strategy'] = change.strategy
      if (change.kind === 'stage-model') doc.blueprint.stages[change.stage]['x-anvil-model'] = change.model
    }
    doc.files['factory.yaml'] += '# edited\n'
    pendingFactory = doc
    return { files: doc.files, name: doc.name, description: doc.description, blueprint: doc.blueprint, errors: [] }
  },
  'factories:save': ({ id, revision, edits }) => {
    const current = factories.get(id)
    if (revision !== current.revision) throw new Error('Files changed on disk. Copy your edits before reloading.')
    if (Object.values(edits).some((text) => text.includes('broken'))) throw new Error('blueprint.start: expected a stage')
    const next = pendingFactory ?? structuredClone(current)
    pendingFactory = undefined
    return factorySaved({ ...next, revision: String(Number(revision) + 1), files: { ...current.files, ...edits } })
  },
  'factories:generate': async ({ prompt }) => { await new Promise((ok) => setTimeout(ok, 400)); const { id, revision, ...rest } = factoryDoc('x', 'Written by an agent', prompt); return rest },
  'factories:install': ({ files }) => factorySaved({ ...factoryDoc('written', 'Written by an agent', 'New'), files }),
  'factories:delete': ({ id }) => { factories.delete(id); emit('factories:changed', { id }) },
  'crews:get': () => crew,
  'crews:answer': ({ answers }) => { const item = crew.items.find((other) => other.id === answers[0].itemId); Object.assign(item, { kind: 'answer', reply: answers[0].reply ?? item.options[answers[0].option] }); crewChanged({}) },
  'crews:resolve': ({ keys, state }) => { for (const issue of crew.issues) if (keys.includes(issue.key)) issue.state = state; crewChanged({}) },
  'crews:fix': ({ keys }) => { for (const issue of crew.issues) if (keys.includes(issue.key)) issue.state = 'sent'; crew.workers[0].status = 'running'; crewChanged({ status: 'running', stage: 'Review fix' }) },
  'crews:choose': ({ pattern }) => crewChanged({ pattern, status: 'running', stage: 'Build' }),
  'tasks:events-page': ({ taskId, limit = 500, before, after }) => {
    const all = history.get(taskId) ?? []
    const kept = before ? all.filter((item) => item.sequence < before.sequence).slice(-limit) : after ? all.filter((item) => item.sequence > after.sequence).slice(0, limit) : all.slice(-limit)
    const cursor = (item) => item ? { taskId, sequence: item.sequence } : null
    return { events: kept, oldestCursor: cursor(kept[0]), newestCursor: cursor(kept.at(-1)), hasOlder: !!kept.length && kept[0].sequence > all[0].sequence, hasNewer: !!kept.length && kept.at(-1).sequence < all.at(-1).sequence }
  },
  'tasks:triage': ({ taskId, activityAt }) => update(taskId, { triage: { seenAt: activityAt } }),
  'tasks:diff': () => ({ patch, commits: [{ sha: 'bbb1234567', subject: 'Group the sidebar by need' }] }),
  'workspaces:select': (id) => { selected = id; emit('workspaces:selected', snapshot()); return snapshot() },
  'workspaces:preferences:set': () => ({}),
  'tasks:cancel': (id) => update(id, { status: 'cancelled', deliveryStatus: 'unavailable', endedAt: Date.now(), workingStartedAt: null }),
  'tasks:settle': (id) => update(id, { settledAt: Date.now() }),
  'tasks:unarchive': (id) => update(id, { settledAt: null }),
  'tasks:compact': (id) => { append(id, event(id, `compact-${sequence}`, 'system', 'Context compacted. Earlier model history was summarized; this log is unchanged.', { ts: Date.now() })); return update(id, { contextUsed: 22_000 }) },
  'tasks:queue:remove': ({ taskId, id }) => update(taskId, { promptQueue: tasks.get(taskId).promptQueue.filter((item) => item.id !== id) }),
  'projects:browse': ({ path = '/home/me' }) => ({ path, parent: null, truncated: false, directories: (folders[path] ?? []).map((name) => ({ name, path: path + name, repository: name.startsWith('anvil') })) }),
  'projects:add': ({ path }) => {
    if (!path.startsWith('/home/me') && !process.env.FAKE_EMPTY) throw new Error(`ENOENT: no such file or directory, realpath '${path}'`)
    const project = { id: `p${projects.length + 1}`, name: path.split('/').filter(Boolean).at(-1), path, createdAt: 1 }
    projects.push(project)
    if (project.name.includes('anvil')) repositories.add(project.id)
    emit('projects:changed', projects)
    return project
  },
  'projects:git-init': (id) => { repositories.add(id); return handlers['projects:git-status'](id) },
  'agents:versions': () => ({ codex: '0.50.0', claude: '2.1.0', antigravity: null }),
  'accounts:status': ({ agentId }) => accounts.get(agentId) ?? account(agentId),
  'accounts:connect': ({ agentId, method, apiKey }) => {
    if (method === 'apiKey') return apiKey === 'bad' ? account(agentId, { status: 'error', message: 'OpenRouter did not accept this key.' }) : account(agentId, { status: 'connected', accounts: ['API key'] })
    if (method === 'chatgpt') return account(agentId, { status: 'pending', sessionId: 's1', authUrl: 'https://auth.example.com/oauth/authorize?client_id=app&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=abc' })
    terminal.data = ''
    setTimeout(() => print('\u001b[2J\u001b[1mOpening browser to sign in…\u001b[0m\r\nIf the browser did not open, visit: '), 100)
    setTimeout(() => print('https://claude.example.com/oauth/authorize?code=true&state=xyz\r\n\r\nPaste code here if prompted > '), 200)
    return account(agentId, { status: 'pending', sessionId: 's1', terminalSessionId: 'pty', authAction: 'sign-in' })
  },
  'accounts:codex-callback': ({ callbackUrl }) => {
    if (!callbackUrl.includes('code=')) return { error: 'The address has no sign-in code.' }
    setTimeout(() => account('codex', { status: 'connected', accounts: ['ChatGPT: someone@example.com (plus)'] }), 100)
    return {}
  },
  'accounts:cancel': ({ agentId }) => account(agentId, { status: 'cancelled' }),
  'accounts:disconnect': ({ agentId }) => account(agentId),
  'terminals:attach': () => ({ ...terminal }),
  'terminals:write': ({ data }) => { print('\r\n'); if (data === 'good\r') account('claude', { status: 'connected', accounts: ['Claude: someone@example.com (max)'] }) },
  'projects:git-status': (id) => ({ isRepository: repositories.has(id), gitAvailable: true, pathExists: true }),
  'projects:branches': () => ({ currentBranch: 'main', defaultBranch: 'main', defaultWorktreeBase: { name: 'main', ref: 'refs/heads/main' } }),
  'tasks:ship': ({ taskId, push }) => update(taskId, { deliveryStatus: 'approved', shippedCommit: 'd', pushedCommit: push ? 'd' : undefined }),
  'tasks:start': (input) => {
    const created = task(`new-${sequence}`, input.prompt.split('\n')[0], { ...input, title: input.prompt.split('\n')[0], agentLabel: agents.find((agent) => agent.id === input.agentId).label, status: 'running', deliveryStatus: 'working', startedAt: Date.now(), endedAt: null, workingStartedAt: Date.now() })
    tasks.set(created.id, created)
    history.set(created.id, [])
    emit('task:updated', created)
    setTimeout(() => stream(created.id, 'I will look at the code first. '.repeat(6), 12, 60), 300)
    return created
  },
  'tasks:steer': ({ taskId, message, mode, gateDecision }) => {
    const current = tasks.get(taskId)
    if (message === 'reject this') throw new Error('The agent \u001b[31mrefused\u001b[0m this message.')
    if (mode === 'queue') return update(taskId, { promptQueue: [...current.promptQueue ?? [], { id: `q${sequence++}`, message }] })
    append(taskId, event(taskId, `you-${sequence}`, 'system', `You:\n${message}`, { kind: 'delivery', ts: Date.now() }))
    if (gateDecision === 'stop') return update(taskId, { status: 'cancelled', factoryRun: null, deliveryStatus: 'unavailable' })
    const next = update(taskId, { status: 'running', deliveryStatus: 'working', endedAt: null, factoryRun: null, workingStartedAt: Date.now() })
    stream(taskId, message === 'long' ? longText : 'Understood. I will handle **that** next, then run the tests again.\n\n- first the parser\n- then the renderer\n', message === 'long' ? 600 : 10, 50)
    return next
  }
}

const server = createServer(async (request, response) => {
  const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)) }
  if (request.headers.host !== `127.0.0.1:${port}`) return json(403, { error: 'Unknown host' })
  if (request.url === '/control') {
    let body = ''
    for await (const chunk of request) body += chunk
    const { action, ms = 2_000, id, change } = JSON.parse(body)
    if (action === 'calls') return json(200, calls)
    if (action === 'update') update(id, change)
    if (action === 'drop') {
      paused = true
      for (const stream of streams) stream.destroy()
      setTimeout(() => { paused = false }, ms)
    }
    return json(200, {})
  }
  if (paused) return request.socket.destroy()
  if (request.url === '/health') return json(200, { ok: true, service: 'anvil', version: 'fake', build: 'fake', ready: true })
  if (request.url === '/events') {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(': connected\n\n')
    streams.add(response)
    const beat = setInterval(() => response.write(': heartbeat\n\n'), 15_000)
    request.on('close', () => { streams.delete(response); clearInterval(beat) })
    return
  }
  let body = ''
  try {
    for await (const chunk of request) body += chunk
  } catch {
    return
  }
  const { channel, input } = JSON.parse(body)
  calls.push({ channel, input })
  try {
    if (!handlers[channel]) throw new Error(`No handler for ${channel}`)
    json(200, await handlers[channel](input) ?? null)
  } catch (error) {
    json(400, { error: error.message })
  }
})
server.listen(port, '127.0.0.1', () => console.log(`Fake Anvil server listening at http://127.0.0.1:${port}`))

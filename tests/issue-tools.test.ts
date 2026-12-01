import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Store } from '../apps/server/src/store'
import { TaskIssues } from '../apps/server/src/tasks/task-issues'
import { callIssueTool, IssueToolServer } from '../apps/server/src/issue-tools/server'
import type { Issue } from '@anvil/protocol/anvil-issue-tracker'
import { CodexAppServerClient } from '../apps/server/src/agents/codex-app-server'
import { testWorkspace } from './workspace-fixture'
import { onTestCleanup } from './test-cleanup'
import { taskBranchFixture, branchGit } from './task-branch-fixture'
import { OpenCodeAcpClient } from '../apps/server/src/agents/opencode-acp'

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'anvil-issue-tools-'))
  onTestCleanup(() => rmSync(directory, { recursive: true, force: true }))
  const store = new Store(join(directory, 'config.json'), { migrationsFolder: resolve('apps/server/src/db/migrations') })
  onTestCleanup(() => store.close())
  const issues = new TaskIssues(store)
  const addTask = (id: string) => {
    store.addProject({ id: 'project', name: 'Project', path: directory, createdAt: 1,
      monthlyTokenLimit: null, monthlyCostLimitUsd: null, finishOnPush: false, shipPushes: false, gitPlatform: 'github' })
    store.addTask({ id, projectId: 'project', agentId: 'codex', agentLabel: 'Codex', title: id,
      prompt: 'Implement a change', cwd: directory, status: 'running', deliveryStatus: 'working', startedAt: 1,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null,
      filesChanged: 0, additions: 0, deletions: 0 })
    issues.initialize(id, directory)
  }
  addTask('task-a')
  const call = (taskId: string, name: string, input: unknown = {}) => callIssueTool(store, taskId, store.getTask(taskId)!.workspaceId, name, input)
  return { store, issues, addTask, call }
}
const input = { title: 'Change', description: 'Implement the change', checklist: ['Verify change'], validation: 'Run focused test' }

test('MCP branch naming validates arguments and keeps connection task/workspace ownership', async () => {
  const f = await taskBranchFixture()
  const server = new IssueToolServer(f.store, undefined, f.branches)
  onTestCleanup(() => server.close())
  const connection = await server.open(f.task.id)
  const client = new Client({ name: 'branch-test', version: '1' })
  onTestCleanup(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  const tool = (await client.listTools()).tools.find((entry) => entry.name === 'anvil_set_task_branch')!
  expect(tool.inputSchema).toMatchObject({ required: ['branchName'], additionalProperties: false })
  const call = (args: Record<string, unknown>) => client.callTool({ name: tool.name, arguments: args })
  for (const args of [{}, { branchName: 1 }, { branchName: null }, { branchName: [] }, { branchName: '' },
    { branchName: 'feat/name', taskId: 'foreign' }, { branchName: 'feat/name', workspaceId: 'foreign' },
    { branchName: 'bad name' }, { branchName: 'main' }]) expect((await call(args)).isError).toBe(true)
  expect(branchGit(f.task.cwd, 'branch', '--show-current')).toBe(f.task.branchName)
  const workspace = f.store.createWorkspace('Other')
  f.store.selectWorkspace(workspace.id)
  expect((await call({ branchName: 'feat/owned' })).isError).not.toBe(true)
  expect(f.store.getTask(f.task.id)).toMatchObject({ workspaceId: f.task.workspaceId, branchName: 'feat/owned' })
  const plan = await client.callTool({ name: 'anvil_get_plan' })
  expect(plan.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"canNameBranch":false') })])
  connection.close()
  expect((await fetch(connection.url, { method: 'POST', headers: connection.headers })).status).toBe(403)
})

test('an in-flight MCP rename cannot inherit a later turn on reused credentials', async () => {
  const f = await taskBranchFixture()
  const server = new IssueToolServer(f.store, undefined, f.branches)
  onTestCleanup(() => server.close())
  const connection = await server.open(f.task.id)
  const client = new Client({ name: 'branch-expiry', version: '1' })
  onTestCleanup(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  let release!: () => void
  let enter!: () => void
  const ready = new Promise<void>((resolve) => { enter = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  const lock = f.manager.withRepoLock(f.repo, async () => { enter(); await held })
  await ready
  const rename = vi.spyOn(f.manager, 'renameTaskBranch')
  const result = client.callTool({ name: 'anvil_set_task_branch', arguments: { branchName: 'feat/expired' } })
  await vi.waitFor(() => expect(rename).toHaveBeenCalled())
  connection.close()
  const next = await server.open(f.task.id)
  onTestCleanup(() => next.close())
  expect(next.headers).toEqual(connection.headers)
  release()
  await lock
  expect(await result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Agent turn has ended' }] })
  expect(branchGit(f.task.cwd, 'branch', '--show-current')).toBe(f.task.branchName)
  expect((await client.callTool({ name: 'anvil_set_task_branch', arguments: { branchName: 'feat/current' } })).isError).not.toBe(true)
})

test('MCP shutdown drains a rename that has reached Git before Store can close', async () => {
  const f = await taskBranchFixture()
  let entered!: () => void
  let release!: () => void
  const ready = new Promise<void>((resolve) => { entered = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  const rename = f.manager.renameTaskBranch.bind(f.manager)
  vi.spyOn(f.manager, 'renameTaskBranch').mockImplementation(async (project, id, branch, proposed, check, save) => {
    // Pause after mutation, before persistence, as a slow Git subprocess would.
    const accepted = await rename(project, id, branch, proposed, check)
    entered()
    await held
    save!(accepted)
    return accepted
  })
  const server = new IssueToolServer(f.store, undefined, f.branches)
  onTestCleanup(() => server.close())
  const connection = await server.open(f.task.id)
  const client = new Client({ name: 'branch-shutdown', version: '1' })
  onTestCleanup(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  const call = client.callTool({ name: 'anvil_set_task_branch', arguments: { branchName: 'feat/shutdown' } }).catch(() => undefined)
  await ready
  let closed = false
  const closing = server.close().then(() => { closed = true })
  await call
  expect(closed).toBe(false)
  expect(f.store.getTask(f.task.id)?.branchName).toBe(f.task.branchName)
  release()
  await closing
  expect(f.store.getTask(f.task.id)?.branchName).toBe('feat/shutdown')
  expect(branchGit(f.task.cwd, 'branch', '--show-current')).toBe('feat/shutdown')
})

for (const protocol of ['codex', 'acp'] as const) {
  for (const resumed of [false, true]) {
    test(`${protocol} forwards branch naming discovery and calls in a ${resumed ? 'resumed' : 'fresh'} session`, async () => {
      const f = await taskBranchFixture()
      const server = new IssueToolServer(f.store, undefined, f.branches)
      onTestCleanup(() => server.close())
      const connection = await server.open(f.task.id)
      onTestCleanup(() => connection.close())
      const executor = protocol === 'codex'
        ? new CodexAppServerClient({ workspace: testWorkspace(), command: process.execPath,
          args: [resolve('tests/fixtures/codex-app-server.cjs'), 'mcp-review', join(f.root, 'codex.jsonl')], requestTimeoutMs: 5000 })
        : new OpenCodeAcpClient({ command: process.execPath,
          args: [resolve('tests/fixtures/opencode-acp.cjs'), 'mcp-branch', join(f.root, 'acp.jsonl')], startupTimeoutMs: 5000 })
      onTestCleanup(() => executor.close())
      const result = await executor.execute({ workspace: testWorkspace(), taskId: f.task.id, cwd: f.task.cwd,
        prompt: 'Implement the issue', model: protocol === 'codex' ? 'test-model' : 'provider/model', mcpServers: [{ name: 'anvil_issue_tracker', url: connection.url, headers: connection.headers, required: true }],
        resumeSessionId: resumed ? protocol === 'codex' ? 'thread-test' : 'session-test' : undefined
      }, () => {})
      expect(result.status, result.error).toBe('succeeded')
      expect(f.store.getTask(f.task.id)?.branchName).toBe('feat/protocol-selected-name')
      expect(branchGit(f.task.cwd, 'branch', '--show-current')).toBe('feat/protocol-selected-name')
    })
  }
}

test('tools preserve ownership and dependency scheduling', () => {
  const { store, issues, addTask, call } = fixture()
  const first = call('task-a', 'anvil_create_issue', input) as Issue
  addTask('task-b')
  const other = call('task-b', 'anvil_create_issue', input) as Issue
  expect(() => call('task-a', 'anvil_update_issue', { id: other.id, patch: { title: 'Hijack' } })).toThrow(/another task/)
  expect(() => call('task-a', 'anvil_delete_issue', { id: other.id })).toThrow(/another task/)
  expect(() => call('task-a', 'anvil_create_issue', { ...input, dependencies: [other.id] })).toThrow(/another task/)
  expect(() => call('task-a', 'anvil_create_issue', { ...input, parentId: other.parentId })).toThrow(/Unsupported/)
  expect(() => call('task-a', 'anvil_update_issue', { id: first.id, patch: { parentId: other.parentId } })).toThrow(/Unsupported/)
  const second = call('task-a', 'anvil_create_issue', { ...input, dependencies: [first.id] }) as Issue
  call('task-a', 'anvil_update_issue', { id: second.id, patch: { title: 'Dependent change' } })
  issues.finishPlanning('task-a')
  issues.claim('task-a')
  const added = call('task-a', 'anvil_create_issue', input) as Issue
  expect(store.getTaskExecution('task-a')?.issueIds).toContain(added.id)
  expect(call('task-a', 'anvil_update_issue', { id: first.id, patch: { title: 'Changed during work' } })).toMatchObject({ title: 'Changed during work' })
  expect(call('task-a', 'anvil_delete_issue', { id: added.id })).toMatchObject({ id: added.id })
  expect(store.getTaskExecution('task-a')?.issueIds).not.toContain(added.id)
  expect(() => call('task-a', 'anvil_block_issue', { id: second.id })).toThrow(/current issue/)
  call('task-a', 'anvil_block_issue', { id: first.id })
  call('task-a', 'anvil_requeue_issue', { id: first.id })
  call('task-a', 'anvil_start_issue', { id: first.id })
  expect(store.issueTracker('project').get(first.id).status).toBe('working')
  expect(() => call('task-a', 'anvil_submit_review', { id: first.id })).toThrow(/Unknown/)
  expect(() => call('task-a', 'anvil_approve_issue', { id: first.id })).toThrow(/Unknown/)
  expect(call('task-a', 'anvil_get_plan')).toMatchObject({ task: { id: 'task-a' }, issues: [expect.objectContaining({ id: first.id }), expect.objectContaining({ id: second.id })] })
})

test('task data tools summarize tasks and page and search output', () => {
  const { store, issues, addTask, call } = fixture()
  const issue = call('task-a', 'anvil_create_issue', input) as Issue
  issues.finishPlanning('task-a')
  issues.claim('task-a', 'base-commit')
  store.appendEvent({ id: 'one', taskId: 'task-a', ts: 1, stream: 'stdout', kind: 'output', category: 'message', text: 'Starting work' })
  store.appendEvent({ id: 'two', taskId: 'task-a', ts: 2, stream: 'stderr', kind: 'output', category: 'error', text: 'Build failed with E_TEST' })
  store.appendEvent({ id: 'three', taskId: 'task-a', ts: 3, stream: 'stdout', kind: 'output', category: 'tool_result', text: 'Recovered from E_TEST' })

  expect(call('task-a', 'anvil_get_task', { taskId: 'task-a' })).toMatchObject({
    task: { id: 'task-a', prompt: 'Implement a change', status: 'running' },
    execution: { phase: 'working', currentIssueId: issue.id },
    issueSummary: { total: 1, byStatus: { working: 1 }, issues: [{ id: issue.id, status: 'working', baseCommit: 'base-commit' }] },
    commitReferences: {}
  })
  const first = call('task-a', 'anvil_get_task_events', { taskId: 'task-a', limit: 2 }) as { events: { sequence: number; text: string }[]; nextCursor: number }
  expect(first.events.map((event) => event.text)).toEqual(['Starting work', 'Build failed with E_TEST'])
  expect(call('task-a', 'anvil_get_task_events', { taskId: 'task-a', cursor: first.nextCursor, kinds: ['tool_result'] }))
    .toMatchObject({ events: [{ text: 'Recovered from E_TEST' }], nextCursor: null })
  expect(call('task-a', 'anvil_search_task_output', { taskId: 'task-a', query: 'e_test' }))
    .toMatchObject({ events: [{ text: 'Build failed with E_TEST' }, { text: 'Recovered from E_TEST' }], nextCursor: null })

  addTask('task-b')
  expect(call('task-a', 'anvil_get_task', { taskId: 'task-b' })).toMatchObject({ task: { id: 'task-b' } })
  expect(() => call('task-a', 'anvil_get_task_events', { taskId: 'task-a', cursor: -1 })).toThrow(/Cursor/)
  expect(() => call('task-a', 'anvil_search_task_output', { taskId: 'task-a', query: '' })).toThrow(/Query/)
})

test('issues can be changed during work and deleted without leaving stale schedule IDs', () => {
  const { store, issues, call } = fixture()
  const first = call('task-a', 'anvil_create_issue', input) as Issue
  issues.finishPlanning('task-a')
  issues.claim('task-a', 'base')
  const later = call('task-a', 'anvil_create_issue', { ...input, title: 'Later' }) as Issue
  expect(issues.list('task-a').map((issue) => issue.id)).toEqual([first.id, later.id])
  expect(call('task-a', 'anvil_update_issue', { id: first.id, patch: { checklist: ['New check'], expectedFiles: ['src/new.ts'] } }))
    .toMatchObject({ status: 'working', checklist: ['New check'] })
  expect(store.getTask('task-a')?.expectedFiles).toEqual(['src/new.ts'])
  expect(call('task-a', 'anvil_delete_issue', { id: first.id })).toMatchObject({ id: first.id })
  expect(store.getTaskExecution('task-a')).toMatchObject({ phase: 'working', currentIssueId: null, issueIds: [later.id] })
  expect(issues.claim('task-a')?.id).toBe(later.id)
  expect(call('task-a', 'anvil_delete_issue', { id: later.id })).toMatchObject({ id: later.id })
  expect(store.getTaskExecution('task-a')).toMatchObject({ phase: 'complete', currentIssueId: null, issueIds: [] })
  expect(store.getTask('task-a')?.expectedFiles).toEqual([])
})

test('finishing the current issue completes it, recovery advances once, and a blocked issue pauses', () => {
  const { store, issues, call } = fixture()
  const first = call('task-a', 'anvil_create_issue', input) as Issue
  const second = call('task-a', 'anvil_create_issue', { ...input, dependencies: [first.id] }) as Issue
  issues.finishPlanning('task-a')
  issues.claim('task-a', 'base')
  issues.finishIssue('task-a', 'head')
  expect(issues.list('task-a')[0]).toMatchObject({ status: 'complete', baseCommit: 'base', headCommit: 'head' })
  expect(store.getTaskExecution('task-a')).toMatchObject({ phase: 'working', currentIssueId: null })
  const recovered = new TaskIssues(store)
  recovered.resume('task-a')
  recovered.finishRecovery('task-a')
  expect(recovered.claim('task-a', 'head')?.id).toBe(second.id)
  expect(() => recovered.claim('task-a', 'head')).toThrow(/not ready/)
  call('task-a', 'anvil_block_issue', { id: second.id })
  expect(() => recovered.finishIssue('task-a', 'head')).toThrow(`Issue ${second.id} is blocked.`)
  expect(recovered.list('task-a')[1].status).toBe('blocked')
})

test('MCP discovery and calls stay in the captured workspace and expire with the turn', async () => {
  const { store, addTask } = fixture()
  const changed: string[] = []
  const server = new IssueToolServer(store, (taskId) => changed.push(taskId))
  onTestCleanup(() => server.close())
  const connection = await server.open('task-a')
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  onTestCleanup(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: connection.headers } }))
  const tools = await client.listTools()
  expect(tools.tools.map((tool) => tool.name)).toContain('anvil_get_plan')
  expect(tools.tools.some((tool) => /approve|claim|submit/.test(tool.name))).toBe(false)
  expect(tools.tools.some((tool) => tool.name === 'anvil_delete_issue')).toBe(true)
  const work = store.createWorkspace('Work')
  store.selectWorkspace(work.id)
  addTask('task-b')
  const result = await client.callTool({ name: 'anvil_create_issue', arguments: input })
  expect(result.isError).not.toBe(true)
  expect(changed).toEqual(['task-a'])
  expect(store.issueTracker('project', 'default').list()).toHaveLength(1)
  expect(store.issueTracker('project', work.id).list()).toHaveLength(0)
  const otherConnection = await server.open('task-b')
  expect(otherConnection.headers).not.toEqual(connection.headers)
  const otherClient = new Client({ name: 'other-task', version: '1.0.0' })
  onTestCleanup(() => otherClient.close())
  await otherClient.connect(new StreamableHTTPClientTransport(new URL(otherConnection.url), { requestInit: { headers: otherConnection.headers } }))
  const otherIssueResult = await otherClient.callTool({ name: 'anvil_create_issue', arguments: input })
  const otherIssue = JSON.parse((otherIssueResult.content as { text: string }[])[0].text) as Issue
  const foreign = await client.callTool({ name: 'anvil_block_issue', arguments: { id: otherIssue.id } })
  expect(foreign.isError).toBe(true)
  expect((foreign.content as { text: string }[])[0].text).toMatch(/not found|another task/i)

  expect((await fetch(connection.url, { method: 'POST' })).status).toBe(403)
  expect((await fetch(connection.url, { method: 'POST', headers: { ...connection.headers, Origin: 'https://example.com' } })).status).toBe(403)
  for (const method of ['GET', 'HEAD', 'DELETE', 'OPTIONS']) {
    const response = await fetch(connection.url, { method, headers: connection.headers })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
  }
  for (const suffix of ['/', '?query=1']) {
    expect((await fetch(`${connection.url}${suffix}`, { method: 'POST', headers: connection.headers })).status).toBe(403)
  }
  const malformed = await fetch(connection.url, {
    method: 'POST', headers: { ...connection.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{'
  })
  expect(malformed.status).toBe(400)
  connection.close()
  expect((await fetch(connection.url, { method: 'POST', headers: connection.headers })).status).toBe(403)
  const resumed = await server.open('task-a')
  connection.close() // A stale cleanup must not disable the resumed turn.
  expect(resumed.headers).toEqual(connection.headers)
  const resumedClient = new Client({ name: 'resumed-agent', version: '1.0.0' })
  onTestCleanup(() => resumedClient.close())
  await resumedClient.connect(new StreamableHTTPClientTransport(new URL(resumed.url), { requestInit: { headers: resumed.headers } }))
  const plan = await resumedClient.callTool({ name: 'anvil_get_plan', arguments: {} })
  expect(plan.isError).not.toBe(true)
  expect(JSON.parse((plan.content as { text: string }[])[0].text).task.id).toBe('task-a')
  store.deleteTaskCascade('task-a')
  const deleted = await resumedClient.callTool({ name: 'anvil_get_plan', arguments: {} })
  expect(deleted.isError).toBe(true)
})

// The provider is fake; discovery, HTTP authorization, mutations and finalization are real.
for (const mode of ['fresh', 'resumed', 'planning-reuse', 'blocked-recovery', 'prose-only']) {
  test(`Codex app-server MCP review: ${mode}`, async () => {
    const { store, issues, call } = fixture()
    const task = store.getTask('task-a')!
    const issue = call('task-a', 'anvil_create_issue', input) as Issue
    const server = new IssueToolServer(store)
    onTestCleanup(() => server.close())
    const executor = new CodexAppServerClient({
      workspace: testWorkspace(), command: process.execPath,
      args: [resolve('tests/fixtures/codex-app-server.cjs'), mode === 'prose-only' ? 'success' : 'mcp-review', join(task.cwd, 'codex.jsonl')],
      requestTimeoutMs: 5000
    })
    onTestCleanup(() => executor.close())
    const execute = async (resumeSessionId?: string) => {
      const connection = await server.open(task.id)
      try {
        return await executor.execute({ workspace: testWorkspace(), taskId: task.id,
          cwd: task.cwd, prompt: 'Implement the issue', model: 'test-model',
          resumeSessionId, mcpServers: [{ name: 'anvil_issue_tracker', url: connection.url, headers: connection.headers, required: true }] }, () => {})
      } finally {
        connection.close()
        expect((await fetch(connection.url, { method: 'POST', headers: connection.headers })).status).toBe(403)
      }
    }
    let sessionId = mode === 'resumed' ? 'thread-test' : undefined
    if (mode === 'planning-reuse') {
      const planning = await execute()
      expect(planning.status, planning.error).toBe('succeeded')
      sessionId = planning.sessionId
      expect(store.issueTracker('project').get(issue.id).status).toBe('queued')
    }
    issues.finishPlanning(task.id)
    issues.claim(task.id)
    if (mode === 'blocked-recovery') call(task.id, 'anvil_block_issue', { id: issue.id })
    const result = await execute(sessionId)
    expect(result.status, result.error).toBe('succeeded')
    expect(store.issueTracker('project').get(issue.id).status).toBe('working')
    issues.finishIssue(task.id)
    expect(store.issueTracker('project').get(issue.id).status).toBe('complete')
    expect(store.getTaskExecution(task.id)).toMatchObject({ phase: 'complete', currentIssueId: null })
  })
}

// Explicit opt-in: uses an authenticated Codex profile and performs a live model turn.
test.skipIf(!process.env.ANVIL_LIVE_CODEX_HOME)('live Codex app-server commits through MCP and Anvil completes the issue', async () => {
  const { store, issues, call } = fixture()
  const task = store.getTask('task-a')!
  const repo = join(task.cwd, 'smoke-repo')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  git('init')
  git('config', 'user.name', 'Anvil smoke')
  git('config', 'user.email', 'smoke@example.invalid')
  git('commit', '--allow-empty', '-m', 'chore: initialize smoke repository')
  const base = git('rev-parse', 'HEAD')
  const issue = call(task.id, 'anvil_create_issue', { title: 'Smoke review',
    description: 'Create smoke.txt containing ok, validate with node and commit.',
    checklist: ['smoke.txt contains ok and validation passed', 'Change committed'],
    validation: 'Run node to assert smoke.txt contains ok' }) as Issue
  issues.finishPlanning(task.id)
  issues.claim(task.id)
  const server = new IssueToolServer(store)
  onTestCleanup(() => server.close())
  const connection = await server.open(task.id)
  onTestCleanup(() => connection.close())
  const isolated = testWorkspace('live-smoke')
  const codexHome = process.env.ANVIL_LIVE_CODEX_HOME!
  const workspace = { ...isolated, codexHome, environment: { ...isolated.environment, CODEX_HOME: codexHome } }
  const executor = new CodexAppServerClient({ workspace, requestTimeoutMs: 30000 })
  onTestCleanup(async () => {
    try { await executor.close() } catch (error) {
      console.error('Live Codex cleanup failed:', error)
      throw error
    }
  })
  const account = await executor.readAccount()
  expect(account.account, 'Authenticated file-backed Codex profile required').toBeTruthy()
  const result = await executor.execute({ workspace, taskId: task.id, cwd: repo,
    mcpServers: [{ name: 'anvil_issue_tracker', url: connection.url, headers: connection.headers, required: true }],
    prompt: 'Use the supplied anvil_issue_tracker MCP tools. Read anvil_get_plan for the current issue. Implement it in this disposable repository: write smoke.txt containing ok, run a node assertion to validate it, git add and git commit with a chore: subject. Do not block the issue. End your turn after committing.'
  }, (event) => { if (event.type === 'output') process.stdout.write(event.event.text) })
  expect(result.status, result.error).toBe('succeeded')
  const head = git('rev-parse', 'HEAD')
  expect(head).not.toBe(base)
  expect(git('status', '--porcelain')).toBe('')
  expect(store.issueTracker('project').get(issue.id).status).toBe('working')
  issues.finishIssue(task.id, head)
  expect(store.issueTracker('project').get(issue.id)).toMatchObject({ status: 'complete', headCommit: head })
  expect(store.getTaskExecution(task.id)?.phase).toBe('complete')
  console.log('Live Codex smoke verified: committed', head, 'and completed the issue')
}, 180000)

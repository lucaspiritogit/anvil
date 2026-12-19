import type { Project, Task } from '@anvil/protocol/types'
import { cleanupDue, worktreeInventory } from '../apps/server/src/handlers/worktree-manager'
import { integrateCommits, previewSquashGroup, rebaseWorktree, shipOrder } from '../apps/server/src/tasks/dependencies'
import { overlappingFiles } from '@anvil/protocol/task-dependencies'
import { expect, test, vi } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitDeliveryManager, type PreparedCheckout } from '../apps/server/src/git'
import { setGitIdentityFallback } from '../apps/server/src/git/command'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

test('worktree inventory protects running, dirty and unowned checkouts and retains orphan branches', async () => {
  const { directory, repo, manager, worktrees } = await fixture()
  const checkout = await manager.prepareBranch(repo, 'registered')
  const project = { path: repo, id: 'p', worktreeProfile: { cleanup: 'merged', retainDays: 1 } } as Project
  const task = { projectId: 'p', workspaceId: 'w', checkoutMode: 'worktree', status: 'running', branchName: checkout.branchName, deliveryStatus: 'approved', reviewedAt: 100 } as Task
  expect(cleanupDue(project, task, 86400100)).toBe(false)
  let current: Task | undefined = task
  const dependencies = {
    store: { getWorkspaceDirectory: () => directory, getTask: (id: string) => id === 'registered' ? current : undefined },
    agentProcesses: { isTaskActive: () => false }
  } as unknown as Parameters<typeof worktreeInventory>[0]
  const inspect = () => worktreeInventory(dependencies, project, 'w')
  const remove = () => worktreeInventory(dependencies, project, 'w', { taskId: 'registered', branch: checkout.branchName })
  expect((await inspect())[0].reason).toBe('In use')
  task.status = 'succeeded'
  expect(cleanupDue(project, task, 86400099)).toBe(false)
  expect(cleanupDue(project, task, 86400100)).toBe(true)
  expect((await inspect())[0].bytes).toBeGreaterThan(0)
  await writeFile(join(checkout.cwd, 'local.txt'), 'keep')
  await expect(remove()).rejects.toThrow('Uncommitted')
  await rm(join(checkout.cwd, 'local.txt'))
  current = undefined
  git(repo, 'worktree', 'add', '-b', 'manual', join(worktrees, 'manual'))
  expect((await inspect()).find(row => row.taskId === 'manual')?.reason).toBe('Ownership unverified')
  await remove()
  expect(existsSync(checkout.cwd)).toBe(false)
  expect(git(repo, 'branch', '--list', checkout.branchName)).toBe(checkout.branchName)
})

async function fixture(initialCommit = true) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'anvil-git-delivery-')))
  onTestCleanup(() => rm(directory, { recursive: true, force: true }))
  const repo = join(directory, 'project')
  const worktrees = join(directory, 'worktrees')
  await mkdir(join(repo, 'app'), { recursive: true })
  git(repo, 'init', '-b', 'main')
  git(repo, 'config', 'user.name', 'Anvil test')
  git(repo, 'config', 'user.email', 'anvil-test@example.invalid')
  // Fixture contents must not depend on the developer's global checkout settings.
  git(repo, 'config', 'core.autocrlf', 'false')
  if (initialCommit) {
    await writeFile(join(repo, 'app', 'source.ts'), 'base\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'Base')
  }
  const manager = new GitDeliveryManager(worktrees)
  const finish = (id: string, task: PreparedCheckout) => manager.finalizeBranch(repo, id, task.branchName, task.baseBranch, task.baseCommit, 'Task changes')
  return { directory, repo, worktrees, manager, finish }
}

test('concurrent first tasks initialize Git once and leave existing project files untracked', async () => {
  const { directory, manager } = await fixture()
  const project = join(directory, 'new project')
  await mkdir(project)
  await writeFile(join(project, '.env'), 'SECRET=test\n')
  const config = join(directory, 'no-identity')
  await writeFile(config, '[user]\n  useConfigOnly = true\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', config)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  for (const variable of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(variable, undefined)
  onTestCleanup(() => {
    vi.unstubAllEnvs()
  })
  const tasks = await Promise.all(['first', 'second'].map((id) => manager.prepareBranch(project, id)))
  expect(tasks.filter((task) => task.initializedRepository)).toHaveLength(1)
  expect(tasks[0].baseCommit).toBe(tasks[1].baseCommit)
  expect(tasks[0].cwd).not.toBe(tasks[1].cwd)
  expect(git(project, 'show', '-s', '--format=%an', 'HEAD')).toBe('Anvil')
  expect(git(project, 'rev-list', '--count', 'HEAD')).toBe('1')
  expect(git(project, 'ls-tree', '-r', 'HEAD')).toBe('')
  expect(await readFile(join(project, '.env'), 'utf8')).toBe('SECRET=test\n')
  for (const task of tasks) {
    expect(git(task.cwd, 'branch', '--show-current')).toBe(task.branchName)
    expect(existsSync(join(task.cwd, '.env'))).toBe(false)
  }
})

test('does not initialize cancelled tasks or overwrite broken Git metadata', async () => {
  const { directory, manager } = await fixture()
  const project = join(directory, 'new')
  await mkdir(project)
  await expect(manager.prepareBranch(project, 'cancelled', () => { throw new Error('Stopped') })).rejects.toThrow('Stopped')
  expect(existsSync(join(project, '.git'))).toBe(false)
  await mkdir(join(project, '.git'))
  await expect(manager.prepareBranch(project, 'broken')).rejects.toThrow(/invalid Git metadata/)
  expect(existsSync(join(project, '.git', 'HEAD'))).toBe(false)
})

for (const staged of [false, true]) {
  test(`initializes an empty repository without copying or committing ${staged ? 'staged' : 'untracked'} project files`, async () => {
    const { repo, manager, finish } = await fixture(false)
    await writeFile(join(repo, '.env'), 'SECRET=test\n')
    if (staged) git(repo, 'add', '.')
    const status = git(repo, 'status', '--porcelain=v1')
    const index = staged ? await readFile(join(repo, '.git', 'index')) : undefined
    const task = await manager.prepareBranch(repo, 'empty')
    expect(task.branchName).toBe('anvil-tmp/empty')
    expect(task.initializedRepository).toBe(true)
    expect(git(repo, 'ls-tree', '-r', 'HEAD')).toBe('')
    expect(existsSync(join(task.cwd, '.env'))).toBe(false)
    expect(git(repo, 'status', '--porcelain=v1')).toBe(status)
    if (index) expect(await readFile(join(repo, '.git', 'index'))).toStrictEqual(index)
    expect((await finish('empty', task)).hasChanges).toBe(false)
    expect(git(repo, 'branch', '--show-current')).toBe('main')
  })
}

test('parallel tasks use independent branches and worktrees through nested and symlinked project paths', async () => {
  const { repo, directory, manager, finish } = await fixture()
  const alias = join(directory, 'alias')
  await symlink(repo, alias, 'junction')
  await writeFile(join(repo, 'app', 'source.ts'), 'staged project work\n')
  git(repo, 'add', '.')
  await writeFile(join(repo, 'app', 'source.ts'), 'unstaged project work\n')
  await writeFile(join(repo, 'local.txt'), 'untracked project work\n')
  const index = await readFile(join(repo, '.git', 'index'))
  const [one, two] = await Promise.all([
    manager.prepareBranch(repo, 'one'),
    manager.prepareBranch(join(alias, 'app'), 'two')
  ])
  expect(one.cwd).not.toBe(two.cwd)
  expect(one.baseCommit).toBe(two.baseCommit)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
  expect(git(one.cwd, 'branch', '--show-current')).toBe(one.branchName)
  expect(git(two.cwd, 'branch', '--show-current')).toBe(two.branchName)
  expect(await readFile(join(two.cwd, 'source.ts'), 'utf8')).toBe('base\n')
  await writeFile(join(one.cwd, 'app', 'source.ts'), 'task one\n')
  await writeFile(join(two.cwd, 'source.ts'), 'task two\n')
  expect((await manager.getMergePreview(repo, one.branchName)).targetBranch).toBe('main')
  const [first, second] = await Promise.all([finish('one', one), finish('two', two)])
  expect((await manager.getDiff(repo, one.baseCommit, first.headCommit)).patch).toContain('+task one')
  expect((await manager.getDiff(repo, two.baseCommit, second.headCommit)).patch).toContain('+task two')
  expect(git(repo, 'show', `${first.headCommit}:app/source.ts`)).toBe('task one')
  expect(git(repo, 'show', `${second.headCommit}:app/source.ts`)).toBe('task two')
  expect(await readFile(join(repo, '.git', 'index'))).toStrictEqual(index)
  expect(await readFile(join(repo, 'app', 'source.ts'), 'utf8')).toBe('unstaged project work\n')
  expect(await readFile(join(repo, 'local.txt'), 'utf8')).toBe('untracked project work\n')
  expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(3)
})

test('working tree reviews include only reported task paths', async () => {
  const { repo, manager } = await fixture()
  await writeFile(join(repo, 'app', 'unrelated.ts'), 'base unrelated\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'Add unrelated file')
  await writeFile(join(repo, 'app', 'source.ts'), 'quick change\n')
  await writeFile(join(repo, 'app', 'unrelated.ts'), 'other quick change\n')
  await writeFile(join(repo, 'quick-new.ts'), 'new quick file\n')

  const diff = await manager.getWorkingTreeDiff(repo, [join(repo, 'app', 'source.ts'), 'quick-new.ts', '../outside.ts'])

  expect(diff.patch).toContain('app/source.ts')
  expect(diff.patch).toContain('quick-new.ts')
  expect(diff.patch).not.toContain('app/unrelated.ts')
  expect(diff).toMatchObject({ filesChanged: 2, additions: 2, deletions: 1, commits: [] })
})

test('detects working tree files changed since a task snapshot', async () => {
  const { repo, manager } = await fixture()
  await mkdir(join(repo, 'app'), { recursive: true })
  await writeFile(join(repo, 'app', 'tracked.ts'), 'base\n')
  await writeFile(join(repo, 'app', 'dirty.ts'), 'base\n')
  git(repo, 'add', 'app')
  git(repo, 'commit', '-m', 'Add app files')
  await writeFile(join(repo, 'app', 'dirty.ts'), 'user change\n')
  await writeFile(join(repo, 'untouched.txt'), 'user file\n')

  await manager.captureWorkingTree('quick', join(repo, 'app'))
  await writeFile(join(repo, 'app', 'tracked.ts'), 'agent change\n')
  await writeFile(join(repo, 'app', 'created.ts'), 'agent file\n')

  expect((await manager.takeWorkingTreeChanges('quick', join(repo, 'app'))).sort()).toEqual(['created.ts', 'tracked.ts'])
  expect(await manager.takeWorkingTreeChanges('quick', join(repo, 'app'))).toEqual([])
})

test('discovers local and remote worktree bases and resolves the origin default without switching checkout', async () => {
  const { repo, manager } = await fixture()
  const remoteBase = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'update-ref', 'refs/remotes/origin/stable', remoteBase)
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/stable')
  await writeFile(join(repo, 'later.txt'), 'later\n')
  git(repo, 'add', 'later.txt')
  git(repo, 'commit', '-m', 'Later main change')
  const projectHead = git(repo, 'rev-parse', 'HEAD')

  const metadata = await manager.branches(repo)
  expect(metadata.currentBranch).toBe('main')
  expect(metadata.worktreeBases).toEqual(expect.arrayContaining([
    { name: 'main', ref: 'refs/heads/main', remote: false },
    { name: 'origin/stable', ref: 'refs/remotes/origin/stable', remote: true }
  ]))
  expect(metadata.defaultWorktreeBase).toEqual({ name: 'origin/stable', ref: 'refs/remotes/origin/stable', remote: true })

  const base = await manager.resolveWorktreeBase(repo, 'origin/stable')
  expect(base).toEqual({ branch: 'origin/stable', commit: remoteBase })
  const prepared = await manager.prepareBranch(repo, 'remote-base', () => {}, base)
  expect(git(prepared.cwd, 'rev-parse', 'HEAD')).toBe(remoteBase)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(projectHead)
  await expect(manager.resolveWorktreeBase(repo, 'origin/missing')).rejects.toThrow(/no longer available/)
})

test('restart preserves unfinished work and follow-ups retain the cumulative diff', async () => {
  const { repo, manager, worktrees } = await fixture()
  const task = await manager.prepareBranch(repo, 'resume')
  await writeFile(join(task.cwd, 'app', 'source.ts'), 'interrupted change\n')
  const restarted = new GitDeliveryManager(worktrees)
  const resumed = await restarted.checkoutBranch(repo, 'resume', task.branchName, task.baseBranch)
  expect(resumed.cwd).toBe(task.cwd)
  expect(await readFile(join(resumed.cwd, 'app', 'source.ts'), 'utf8')).toBe('interrupted change\n')
  const first = await restarted.finalizeBranch(repo, 'resume', task.branchName, task.baseBranch, task.baseCommit, 'First')
  expect(first.finisherCommitted).toBe(true)
  const followup = await restarted.checkoutBranch(repo, 'resume', task.branchName, task.baseBranch)
  await writeFile(join(followup.cwd, 'followup.txt'), 'review change\n')
  const second = await restarted.finalizeBranch(repo, 'resume', task.branchName, task.baseBranch, task.baseCommit, 'Second')
  const commits = (await restarted.getDiff(repo, task.baseCommit, second.headCommit)).commits.reverse()
  expect(commits).toHaveLength(2)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
})

test('per-issue diff uses the recorded range and falls back to the task diff for legacy issues', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'ranges')
  await writeFile(join(task.cwd, 'one.txt'), 'one\n')
  git(task.cwd, 'add', 'one.txt')
  git(task.cwd, 'commit', '-m', 'feat: one')
  const firstHead = git(task.cwd, 'rev-parse', 'HEAD')
  await writeFile(join(task.cwd, 'two.txt'), 'two\n')
  git(task.cwd, 'add', 'two.txt')
  git(task.cwd, 'commit', '-m', 'feat: two')
  const taskHead = git(task.cwd, 'rev-parse', 'HEAD')

  const perIssue = await manager.getIssueDiff(repo, {
    baseCommit: task.baseCommit, headCommit: firstHead,
    taskBaseCommit: task.baseCommit, taskHeadCommit: taskHead
  })
  expect(perIssue?.patch).toContain('one.txt')
  expect(perIssue?.patch).not.toContain('two.txt')
  expect(perIssue?.commits.map(({ subject }) => subject)).toEqual(['feat: one'])

  const legacy = await manager.getIssueDiff(repo, { taskBaseCommit: task.baseCommit, taskHeadCommit: taskHead })
  expect(legacy?.patch).toContain('one.txt')
  expect(legacy?.patch).toContain('two.txt')
  expect(legacy?.commits).toHaveLength(2)

  expect(await manager.getIssueDiff(repo, {})).toBeNull()
  expect(await manager.getIssueDiff(repo, { baseCommit: task.baseCommit })).toBeNull()
  await manager.releaseWorktree('ranges')
})

test('project branch selection changes the next task base without affecting running tasks', async () => {
  const { repo, manager, finish } = await fixture()
  git(repo, 'switch', '-c', 'feature')
  await writeFile(join(repo, 'app', 'source.ts'), 'feature base\n')
  git(repo, 'commit', '-am', 'Feature base')
  const featureCommit = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', 'main')
  const one = await manager.prepareBranch(repo, 'one')
  const branches = await manager.branches(repo)
  expect(branches.currentBranch).toBe('main')
  expect(branches.branches).toContainEqual({ name: one.branchName, checkedOut: true })
  expect((await manager.switchProjectBranch(repo, 'feature')).currentBranch).toBe('feature')
  expect(git(one.cwd, 'rev-parse', 'HEAD')).toBe(one.baseCommit)
  const two = await manager.prepareBranch(repo, 'two')
  expect(two.baseBranch).toBe('feature')
  expect(two.baseCommit).toBe(featureCommit)
  await expect(manager.switchProjectBranch(repo, one.branchName)).rejects.toThrow()
  await expect(manager.switchProjectBranch(repo, '--detach')).rejects.toThrow()
  await expect(manager.switchProjectBranch(repo, 'missing')).rejects.toThrow()
  await writeFile(join(repo, 'app', 'source.ts'), 'local changes\n')
  await expect(manager.switchProjectBranch(repo, 'main')).rejects.toThrow()
  expect(await readFile(join(repo, 'app', 'source.ts'), 'utf8')).toBe('local changes\n')
  await finish('one', one)
  await finish('two', two)
  expect(git(repo, 'branch', '--show-current')).toBe('feature')
})

test('failed delivery preserves files until task deletion', async () => {
  const { repo, manager, finish } = await fixture()
  const task = await manager.prepareBranch(repo, 'dirty')
  await writeFile(join(task.cwd, 'unfinished.txt'), 'keep me\n')
  git(task.cwd, 'switch', '-c', 'unexpected')
  await expect(finish('dirty', task)).rejects.toThrow(/switched away/)
  expect(await readFile(join(task.cwd, 'unfinished.txt'), 'utf8')).toBe('keep me\n')
  await expect(manager.checkoutBranch(repo, 'dirty', task.branchName, task.baseBranch)).rejects.toThrow(/switched away/)
  await expect(manager.prepareBranch(repo, '../escape')).rejects.toThrow(/Invalid task ID/)
  await manager.releaseWorktree('dirty')
  expect(existsSync(task.cwd)).toBe(false)
})

test('release removes the managed task worktree and preserves its local branch', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'release')
  git(repo, 'branch', 'unrelated')

  await manager.releaseWorktree(repo, 'release', task.branchName)

  expect(existsSync(task.cwd)).toBe(false)
  expect(git(repo, 'branch', '--list', task.branchName)).toBe(task.branchName)
  expect(git(repo, 'branch', '--list', 'unrelated')).toBe('unrelated')
  expect(git(repo, 'branch', '--show-current')).toBe('main')
})

test('release is idempotent after the task worktree is gone and preserves the branch', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'partial-release')
  git(repo, 'worktree', 'remove', '--force', task.cwd)

  await manager.releaseWorktree(repo, 'partial-release', task.branchName)
  await manager.releaseWorktree(repo, 'partial-release', task.branchName)

  expect(existsSync(task.cwd)).toBe(false)
  expect(git(repo, 'branch', '--list', task.branchName)).toBe(task.branchName)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
})

test('renaming preserves committed and dirty work, nested checkout location, and later delivery after restart', async () => {
  const { repo, manager, worktrees } = await fixture()
  const task = await manager.prepareBranch(join(repo, 'app'), 'rename')
  const worktree = join(worktrees, 'rename')
  await writeFile(join(task.cwd, 'committed.txt'), 'task commit\n')
  git(task.cwd, 'add', '.')
  git(task.cwd, 'commit', '-m', 'feat: task work')
  await writeFile(join(task.cwd, 'source.ts'), 'staged task work\n')
  git(task.cwd, 'add', '.')
  await writeFile(join(task.cwd, 'source.ts'), 'unstaged task work\n')
  await writeFile(join(task.cwd, 'untracked.txt'), 'keep task file\n')
  await writeFile(join(repo, 'app', 'source.ts'), 'staged project work\n')
  git(repo, 'add', '.')
  await writeFile(join(repo, 'app', 'source.ts'), 'unstaged project work\n')
  await writeFile(join(repo, 'local.txt'), 'keep project file\n')
  const snapshot = (cwd: string) => ({
    head: git(cwd, 'rev-parse', 'HEAD'),
    status: git(cwd, 'status', '--porcelain=v1', '--untracked-files=all'),
    staged: git(cwd, 'diff', '--cached'),
    unstaged: git(cwd, 'diff'),
    index: git(cwd, 'ls-files', '--stage')
  })
  const taskBefore = snapshot(task.cwd)
  const projectBefore = snapshot(repo)
  const baseCommit = task.baseCommit
  const renamed = await manager.renameTaskBranch(join(repo, 'app'), 'rename', task.branchName, 'feat/agent-selected')
  expect(renamed).toBe('feat/agent-selected')
  expect(snapshot(task.cwd)).toEqual(taskBefore)
  expect(snapshot(repo)).toEqual(projectBefore)
  expect(git(task.cwd, 'branch', '--show-current')).toBe(renamed)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
  expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(`worktree ${worktree.replaceAll('\\', '/')}\nHEAD ${taskBefore.head}\nbranch refs/heads/${renamed}`)
  expect(await readFile(join(task.cwd, 'untracked.txt'), 'utf8')).toBe('keep task file\n')
  expect(await readFile(join(repo, 'local.txt'), 'utf8')).toBe('keep project file\n')
  expect(() => git(repo, 'show-ref', '--verify', `refs/heads/${task.branchName}`)).toThrow()
  const restarted = new GitDeliveryManager(worktrees)
  expect(await restarted.renameTaskBranch(repo, 'rename', task.branchName, renamed)).toBe(renamed)
  expect(await restarted.renameTaskBranch(repo, 'rename', renamed, renamed)).toBe(renamed)
  expect((await restarted.checkoutBranch(join(repo, 'app'), 'rename', renamed, task.baseBranch)).cwd).toBe(task.cwd)
  const result = await restarted.finalizeBranch(repo, 'rename', renamed, task.baseBranch, baseCommit, 'Task changes')
  expect(result.hasChanges).toBe(true)
  expect(result.finisherCommitted).toBe(true)
  expect(git(task.cwd, 'status', '--porcelain=v1')).toBe('')
  const diff = await restarted.getDiff(repo, baseCommit, result.headCommit)
  expect(diff.patch).toContain('committed.txt')
  expect(diff.patch).toContain('untracked.txt')
  expect(snapshot(repo)).toEqual(projectBefore)
})

test('renaming rejects invalid or nonliteral short names and existing refs without changing work', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'invalid-rename')
  const other = await manager.prepareBranch(repo, 'other')
  git(repo, 'branch', 'existing')
  await writeFile(join(task.cwd, 'dirty.txt'), 'keep me\n')
  const refs = git(repo, 'show-ref')
  const invalidNames = ['', '-bad', '--force', 'HEAD', 'a b', 'a..b', 'a.lock', 'a~b', 'a\nb', 'a:b', '@{-1}', 'refs/heads/full-name']
  for (const name of [...invalidNames, 'main', 'existing', other.branchName, 'existing/child']) {
    await expect(manager.renameTaskBranch(repo, 'invalid-rename', task.branchName, name)).rejects.toThrow()
    expect(git(repo, 'show-ref')).toBe(refs)
    expect(git(task.cwd, 'branch', '--show-current')).toBe(task.branchName)
    expect(await readFile(join(task.cwd, 'dirty.txt'), 'utf8')).toBe('keep me\n')
  }
  // Git accepts checkout-history shorthand, but this API requires literal input.
  git(task.cwd, 'switch', '-c', 'history')
  git(task.cwd, 'switch', task.branchName)
  await expect(manager.renameTaskBranch(repo, 'invalid-rename', task.branchName, '@{-1}')).rejects.toThrow(/literal short branch name/)
})

test('renaming rejects stale, detached, missing, and foreign task worktrees', async () => {
  const { repo, manager, worktrees } = await fixture()
  const foreign = await fixture()
  const task = await manager.prepareBranch(repo, 'stale')
  await writeFile(join(task.cwd, 'dirty.txt'), 'keep me\n')
  await expect(manager.renameTaskBranch(foreign.repo, 'stale', task.branchName, 'renamed')).rejects.toThrow(/does not belong/)
  await expect(manager.renameTaskBranch(repo, 'missing', task.branchName, 'renamed')).rejects.toThrow()
  await expect(manager.renameTaskBranch(repo, '../escape', task.branchName, 'renamed')).rejects.toThrow(/Invalid task ID/)
  git(task.cwd, 'switch', '-c', 'unexpected')
  await expect(manager.renameTaskBranch(repo, 'stale', task.branchName, 'renamed')).rejects.toThrow(/switched away/)
  git(task.cwd, 'switch', '--detach')
  await expect(manager.renameTaskBranch(repo, 'stale', task.branchName, 'renamed')).rejects.toThrow(/switched away/)
  await symlink(repo, join(worktrees, 'project-alias'), 'junction')
  await expect(manager.renameTaskBranch(repo, 'project-alias', 'main', 'renamed')).rejects.toThrow(/not a managed linked worktree/)
  git(task.cwd, 'switch', task.branchName)
  await symlink(task.cwd, join(worktrees, 'task-alias'), 'junction')
  await expect(manager.renameTaskBranch(repo, 'task-alias', task.branchName, 'renamed')).rejects.toThrow(/not a managed linked worktree/)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
  expect(git(task.cwd, 'rev-parse', 'HEAD')).toBe(task.baseCommit)
  expect(await readFile(join(task.cwd, 'dirty.txt'), 'utf8')).toBe('keep me\n')
  expect(() => git(repo, 'show-ref', '--verify', 'refs/heads/renamed')).toThrow()
})

test('concurrent renames serialize through repository aliases and reject stale requests', async () => {
  const { repo, manager, directory } = await fixture()
  const task = await manager.prepareBranch(repo, 'concurrent-rename')
  const alias = join(directory, 'alias')
  await symlink(repo, alias, 'junction')
  const results = await Promise.allSettled([
    manager.renameTaskBranch(repo, 'concurrent-rename', task.branchName, 'first-name'),
    manager.renameTaskBranch(join(alias, 'app'), 'concurrent-rename', task.branchName, 'second-name')
  ])
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  const rejected = results.find((result) => result.status === 'rejected')
  expect(rejected?.reason.message).toMatch(/switched away/)
  const accepted = git(task.cwd, 'branch', '--show-current')
  expect(await manager.renameTaskBranch(repo, 'concurrent-rename', accepted, accepted)).toBe(accepted)
  expect(await manager.renameTaskBranch(repo, 'concurrent-rename', task.branchName, accepted)).toBe(accepted)
  git(repo, 'branch', task.branchName)
  await expect(manager.renameTaskBranch(repo, 'concurrent-rename', task.branchName, accepted)).rejects.toThrow(/switched away/)
})

test('renaming checks cancellation under the lock and immediately before mutation', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'cancel-rename')
  await writeFile(join(task.cwd, 'dirty.txt'), 'keep me\n')
  let release!: () => void
  let entered!: () => void
  const locked = new Promise<void>((resolve) => { entered = resolve })
  const gate = new Promise<void>((resolve) => { release = resolve })
  const holder = manager.withRepoLock(repo, async () => {
    entered()
    await gate
  })
  await locked
  let cancelled = false
  const pending = manager.renameTaskBranch(repo, 'cancel-rename', task.branchName, 'cancelled', () => {
    if (cancelled) throw new Error('Cancelled')
  })
  const rejection = expect(pending).rejects.toThrow('Cancelled')
  cancelled = true
  release()
  await holder
  await rejection
  let checks = 0
  await expect(manager.renameTaskBranch(repo, 'cancel-rename', task.branchName, 'cancelled', () => {
    if (++checks === 2) throw new Error('Cancelled before mutation')
  })).rejects.toThrow('Cancelled before mutation')
  expect(checks).toBe(2)
  expect(git(task.cwd, 'branch', '--show-current')).toBe(task.branchName)
  expect(git(task.cwd, 'rev-parse', 'HEAD')).toBe(task.baseCommit)
  expect(await readFile(join(task.cwd, 'dirty.txt'), 'utf8')).toBe('keep me\n')
  expect(() => git(repo, 'show-ref', '--verify', 'refs/heads/cancelled')).toThrow()
})

test('skips an empty fallback commit when staging clears a reverted edit', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'reverted')
  const file = join(task.cwd, 'app', 'source.ts')
  await writeFile(file, 'temporary edit\n')
  git(task.cwd, 'add', '--all')
  await writeFile(file, 'base\n')
  const commands: string[] = []
  const result = await manager.finalizeBranch(repo, 'reverted', task.branchName, task.baseBranch, task.baseCommit, 'Task', {
    onFinisherCommand: command => commands.push(command)
  })
  expect(commands).toEqual(['$ git add --all'])
  expect(result).toMatchObject({ headCommit: task.baseCommit, finisherCommitted: false, hasChanges: false })
})

test('delivers the agent commit if it lands between staging and the fallback commit', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'late-commit')
  await writeFile(join(task.cwd, 'change.txt'), 'change\n')
  const result = await manager.finalizeBranch(repo, 'late-commit', task.branchName, task.baseBranch, task.baseCommit, 'Task', {
    onFinisherCommand: command => {
      if (command.startsWith('$ git commit')) git(task.cwd, 'commit', '-m', 'Agent commit')
    }
  })
  expect(result).toMatchObject({ headCommit: git(task.cwd, 'rev-parse', 'HEAD'), finisherCommitted: false, hasChanges: true, filesChanged: 1 })
  expect(git(task.cwd, 'log', '-1', '--format=%s')).toBe('Agent commit')
})

test('reports a rejected fallback commit when the staged work was not delivered', async () => {
  const { repo, manager, finish } = await fixture()
  const task = await manager.prepareBranch(repo, 'rejected')
  await writeFile(join(task.cwd, 'change.txt'), 'change\n')
  await writeFile(join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "Review required" >&2\nexit 1\n', { mode: 0o755 })
  await expect(finish('rejected', task)).rejects.toThrow('Review required')
  expect(git(task.cwd, 'diff', '--cached', '--name-only')).toBe('change.txt')
})

test('cancellation between staging and committing preserves the uncommitted task files', async () => {
  const { repo, manager } = await fixture()
  const task = await manager.prepareBranch(repo, 'cancel-finisher')
  await writeFile(join(task.cwd, 'unfinished.txt'), 'keep me\n')
  let cancelled = false
  await expect(manager.finalizeBranch(repo, 'cancel-finisher', task.branchName, task.baseBranch, task.baseCommit, 'Task', {
    onFinisherCommand: (command) => { if (command.includes('commit')) cancelled = true },
    check: () => { if (cancelled) throw new Error('Cancelled') }
  })).rejects.toThrow('Cancelled')
  expect(git(task.cwd, 'rev-parse', 'HEAD')).toBe(task.baseCommit)
  expect(git(task.cwd, 'diff', '--cached', '--name-only')).toBe('unfinished.txt')
})

test('rejects a successful commit whose hook leaves additional uncommitted files', async () => {
  const { repo, manager, finish } = await fixture()
  const task = await manager.prepareBranch(repo, 'dirty-hook')
  await writeFile(join(task.cwd, 'source.txt'), 'change\n')
  await writeFile(join(repo, '.git', 'hooks', 'post-commit'), '#!/bin/sh\nprintf "generated\\n" > generated.txt\n', { mode: 0o755 })
  await expect(finish('dirty-hook', task)).rejects.toThrow(/still has uncommitted changes/)
  expect(git(task.cwd, 'rev-parse', 'HEAD')).not.toBe(task.baseCommit)
  expect(await readFile(join(task.cwd, 'generated.txt'), 'utf8')).toBe('generated\n')
})

test('ignored task files survive finalization and restart', async () => {
  const { repo, manager, finish, worktrees } = await fixture()
  const task = await manager.prepareBranch(repo, 'ignored')
  await writeFile(join(task.cwd, '.gitignore'), 'local.env\n')
  await writeFile(join(task.cwd, 'local.env'), 'KEEP=task-local\n')
  const first = await finish('ignored', task)
  expect(await readFile(join(task.cwd, 'local.env'), 'utf8')).toBe('KEEP=task-local\n')
  const restarted = new GitDeliveryManager(worktrees)
  expect((await restarted.checkoutBranch(repo, 'ignored', task.branchName, task.baseBranch)).cwd).toBe(task.cwd)
  expect((await restarted.getDiff(repo, task.baseCommit, first.headCommit)).commits).toHaveLength(1)
  expect(await readFile(join(task.cwd, 'local.env'), 'utf8')).toBe('KEEP=task-local\n')
  await restarted.releaseWorktree('ignored')
  expect(existsSync(task.cwd)).toBe(false)
})

test('commits the remaining task paths when the agent already committed or deleted some of them', async () => {
  const { repo, manager } = await fixture()
  await writeFile(join(repo, 'app', 'gone.ts'), 'gone\n')
  await writeFile(join(repo, 'app', 'staged-delete.ts'), 'delete me\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'Add files')
  git(repo, 'rm', '-q', 'app/gone.ts')
  git(repo, 'commit', '-m', 'Agent removed a file')
  git(repo, 'rm', '-q', 'app/staged-delete.ts')
  await writeFile(join(repo, 'app', 'source.ts'), 'still changed\n')

  const commit = await manager.commitPaths(repo, ['app/gone.ts', 'app/staged-delete.ts', 'app/source.ts', 'app/never.ts'], 'Ship remaining')

  expect(git(repo, 'show', '--format=', '--name-only', commit).split('\n').sort()).toEqual(['app/source.ts', 'app/staged-delete.ts'])
  expect(git(repo, 'status', '--porcelain=v1')).toBe('')
  await expect(manager.commitPaths(repo, ['app/gone.ts', 'app/source.ts'], 'Nothing left'))
    .rejects.toThrow('The task files have no uncommitted changes. They may already be committed.')
})

test('commits with the fallback identity when Git has no author configured', async () => {
  const { directory, repo, manager } = await fixture()
  const globalConfig = join(directory, 'empty-gitconfig')
  await writeFile(globalConfig, '')
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  for (const variable of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(variable, undefined)
  onTestCleanup(() => { vi.unstubAllEnvs(); setGitIdentityFallback(undefined) })
  git(repo, 'config', '--unset', 'user.name')
  git(repo, 'config', '--unset', 'user.email')
  git(repo, 'config', 'user.useConfigOnly', 'true')
  await writeFile(join(repo, 'app', 'source.ts'), 'needs an author\n')

  await expect(manager.commitPaths(repo, ['app/source.ts'], 'No identity'))
    .rejects.toThrow('Git has no author name and email for this commit.')

  const fallback = vi.fn(async () => ({ name: 'Octo Cat', email: '1+octocat@users.noreply.github.com' }))
  setGitIdentityFallback(fallback)
  const commit = await manager.commitPaths(repo, ['app/source.ts'], 'With identity')

  expect(git(repo, 'show', '-s', '--format=%an <%ae>|%cn <%ce>', commit))
    .toBe('Octo Cat <1+octocat@users.noreply.github.com>|Octo Cat <1+octocat@users.noreply.github.com>')
  expect(fallback).toHaveBeenCalledWith(repo)
})

test('commits only the paths attributed to a Quick task', async () => {
  const { repo, manager } = await fixture()
  await writeFile(join(repo, 'app', 'source.ts'), 'quick change\n')
  await writeFile(join(repo, 'unrelated.ts'), 'unrelated change\n')
  git(repo, 'add', 'unrelated.ts')

  const commit = await manager.commitPaths(repo, ['app/source.ts'], 'Agent generated title')

  expect(git(repo, 'show', '-s', '--format=%s', commit)).toBe('Agent generated title')
  expect(git(repo, 'show', '--format=', '--name-only', commit)).toBe('app/source.ts')
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('unrelated.ts')
})

test('combines prerequisite tips without moving the target and detects conflicting groups', async () => {
  const { manager, repo, finish } = await fixture()
  const initial = git(repo, 'rev-parse', 'HEAD')
  const edit = async (name: string, file: string) => {
    const prepared = await manager.prepareBranch(repo, name)
    await writeFile(join(prepared.cwd, file), name + '\n')
    return (await finish(name, prepared)).headCommit
  }
  const first = await edit('first', 'app/source.ts')
  const second = await edit('second', 'app/other.ts')
  const merged = await integrateCommits(repo, [initial, first, second])
  expect(git(repo, 'show', merged + ':app/source.ts')).toBe('first')
  expect(git(repo, 'show', merged + ':app/other.ts')).toBe('second')
  const preview = await previewSquashGroup(repo, [initial, first, second])
  expect(git(repo, 'rev-parse', preview + '^{tree}')).toBe(git(repo, 'rev-parse', merged + '^{tree}'))
  const conflict = await edit('third', 'app/source.ts')
  await expect(integrateCommits(repo, [first, second, conflict])).rejects.toThrow('Integration conflict in app/source.ts')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(initial)
  expect(git(repo, 'status', '--porcelain')).toBe('')
})

test('rebases the dependent checkout without replaying prerequisite commits', async () => {
  const { manager, repo, finish } = await fixture()
  const base = await manager.prepareBranch(repo, 'first')
  await writeFile(join(base.cwd, 'contract.txt'), 'old')
  const original = (await finish('first', base)).headCommit
  const worker = await manager.prepareBranch(repo, 'second', () => {}, { branch: base.branchName, commit: original })
  await writeFile(join(worker.cwd, 'view.txt'), 'view')
  const task = { ...worker, headCommit: (await finish('second', worker)).headCommit }
  await writeFile(join(base.cwd, 'contract.txt'), 'new')
  const next = (await finish('first', base)).headCommit
  const result = await rebaseWorktree(worker.cwd, task, next, () => {})
  expect(result.filesChanged).toBe(1)
  expect(git(worker.cwd, 'rev-parse', 'HEAD^')).toBe(next)
  expect(await readFile(join(worker.cwd, 'contract.txt'), 'utf8')).toBe('new')
  expect(await readFile(join(worker.cwd, 'view.txt'), 'utf8')).toBe('view')
})

test('orders the ship queue by prerequisite, rejects stale heads and warns on independent file overlaps', () => {
  const one = { id: 'one', parentTaskId: 'session', projectId: 'project', title: 'One', status: 'succeeded', deliveryStatus: 'reviewable',
    headCommit: 'v1', expectedFiles: ['contract.ts'] } as Task
  const two = { ...one, id: 'two', title: 'Two', factoryRun: { id: 'builder', name: 'Builder', stage: 'end', revision: '1', dependsOn: ['one'], dependencyHeads: { one: 'v1' } } }
  const three = { ...one, id: 'three' }
  const find = (id: string) => [one, two, three].find(task => task.id === id)
  expect(overlappingFiles(one, [one, two, three])).toEqual([{ task: three, files: ['contract.ts'] }])
  expect(shipOrder([two, one], find)).toEqual([one, two])
  expect(() => shipOrder([two], find)).toThrow('Ship One before Two')
  one.headCommit = 'v2'
  expect(() => shipOrder([two, one], find)).toThrow('Rebase Two')
})

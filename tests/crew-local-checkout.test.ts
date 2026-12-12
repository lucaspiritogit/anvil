import { expect, test } from 'vitest'
import { onTestCleanup } from './test-cleanup'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitDeliveryManager } from '../apps/server/src/git'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'anvil-crew-local-')))
  onTestCleanup(() => rm(directory, { recursive: true, force: true }))
  const repo = join(directory, 'project')
  await mkdir(join(repo, 'app'), { recursive: true })
  git(repo, 'init', '-b', 'main')
  git(repo, 'config', 'user.name', 'Anvil test')
  git(repo, 'config', 'user.email', 'anvil-test@example.invalid')
  git(repo, 'config', 'core.autocrlf', 'false')
  await writeFile(join(repo, '.gitignore'), 'ignored.log\n')
  await writeFile(join(repo, 'app', 'source.ts'), 'base\n')
  await writeFile(join(repo, 'app', 'other.ts'), 'one\ntwo\nthree\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'Base')
  const manager = new GitDeliveryManager(join(directory, 'worktrees'))
  return { directory, repo, manager }
}

test('snapshots a local checkout as commits without touching its branch, index or files', async () => {
  const { repo, manager } = await fixture()
  const head = git(repo, 'rev-parse', 'HEAD')
  expect(await manager.snapshotCheckout(repo, 'task')).toBe(head)

  await writeFile(join(repo, 'app', 'source.ts'), 'edited\n')
  await writeFile(join(repo, 'app', 'new.ts'), 'new\n')
  await writeFile(join(repo, 'ignored.log'), 'noise\n')
  await writeFile(join(repo, 'app', 'staged.ts'), 'staged\n')
  git(repo, 'add', 'app/staged.ts')
  const status = git(repo, 'status', '--porcelain=v1')
  const index = await readFile(join(repo, '.git', 'index'))

  const first = await manager.snapshotCheckout(repo, 'task')
  expect(first).not.toBe(head)
  expect(git(repo, 'rev-parse', `${first}^`)).toBe(head)
  expect(git(repo, 'show', `${first}:app/source.ts`)).toBe('edited')
  expect(git(repo, 'show', `${first}:app/new.ts`)).toBe('new')
  expect(git(repo, 'show', `${first}:app/staged.ts`)).toBe('staged')
  expect(git(repo, 'ls-tree', '-r', '--name-only', first)).not.toContain('ignored.log')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(repo, 'branch', '--show-current')).toBe('main')
  expect(git(repo, 'status', '--porcelain=v1')).toBe(status)
  expect((await readFile(join(repo, '.git', 'index'))).equals(index)).toBe(true)
  expect(await manager.snapshotCheckout(repo, 'task')).toBe(first)

  await writeFile(join(repo, 'app', 'new.ts'), 'newer\n')
  const second = await manager.snapshotCheckout(repo, 'task')
  expect(git(repo, 'rev-parse', `${second}^`)).toBe(first)
  expect((await manager.changedPaths(join(repo, 'app'), first, second))).toEqual(['new.ts'])
  expect((await manager.changedPaths(repo, head, second)).sort()).toEqual(['app/new.ts', 'app/source.ts', 'app/staged.ts'])

  await manager.dropCheckoutSnapshots(repo, 'task')
  expect(git(repo, 'for-each-ref', 'refs/anvil')).toBe('')
})

test('applies a crew worker\'s commit to the local checkout as uncommitted changes and can swap it for another', async () => {
  const { repo, manager } = await fixture()
  await writeFile(join(repo, 'app', 'source.ts'), 'user edit\n')
  const base = await manager.snapshotCheckout(repo, 'task')
  const head = git(repo, 'rev-parse', 'HEAD')

  const candidates: string[] = []
  for (const name of ['a', 'b']) {
    const checkout = await manager.addWorkerWorktree(repo, 'task', name, base)
    expect(await readFile(join(checkout.cwd, 'app', 'source.ts'), 'utf8')).toBe('user edit\n')
    await writeFile(join(checkout.cwd, 'app', `${name}.ts`), `${name}\n`)
    await writeFile(join(checkout.cwd, 'app', 'other.ts'), `one\ntwo ${name}\nthree\n`)
    if (name === 'a') await rm(join(checkout.cwd, 'app', 'source.ts'))
    candidates.push((await manager.commitWorkerWorktree(repo, 'task', name, base, `Candidate ${name}`)).headCommit)
    await manager.removeCrewCheckout(repo, 'task', name)
  }

  await manager.applyToCheckout(repo, base, candidates[0])
  expect(existsSync(join(repo, 'app', 'source.ts'))).toBe(false)
  expect(await readFile(join(repo, 'app', 'a.ts'), 'utf8')).toBe('a\n')
  expect(await readFile(join(repo, 'app', 'other.ts'), 'utf8')).toBe('one\ntwo a\nthree\n')
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('')
  expect(git(repo, 'rev-parse', `${await manager.snapshotCheckout(repo, 'task')}^{tree}`)).toBe(git(repo, 'rev-parse', `${candidates[0]}^{tree}`))

  await manager.applyToCheckout(repo, candidates[0], candidates[1])
  expect(await readFile(join(repo, 'app', 'source.ts'), 'utf8')).toBe('user edit\n')
  expect(existsSync(join(repo, 'app', 'a.ts'))).toBe(false)
  expect(await readFile(join(repo, 'app', 'b.ts'), 'utf8')).toBe('b\n')
  expect(await readFile(join(repo, 'app', 'other.ts'), 'utf8')).toBe('one\ntwo b\nthree\n')

  await writeFile(join(repo, 'app', 'other.ts'), 'rewritten by the user\n')
  await expect(manager.applyToCheckout(repo, candidates[1], candidates[0])).rejects.toThrow('The local checkout changed while the crew worked')
  expect(await readFile(join(repo, 'app', 'b.ts'), 'utf8')).toBe('b\n')
})

test('merges lane branches in a separate merge checkout so a local checkout only receives the result', async () => {
  const { repo, manager } = await fixture()
  const base = await manager.snapshotCheckout(repo, 'task')
  for (const [name, file] of [['api', 'source.ts'], ['ui', 'other.ts'], ['clash', 'source.ts']]) {
    const lane = await manager.addWorkerWorktree(repo, 'task', name, base)
    await writeFile(join(lane.cwd, 'app', file), `${name}\n`)
    await manager.commitWorkerWorktree(repo, 'task', name, base, `Lane ${name}`)
    await manager.removeCrewCheckout(repo, 'task', name)
  }
  await writeFile(join(repo, 'notes.md'), 'written by the user meanwhile\n')
  const mergeBase = await manager.snapshotCheckout(repo, 'task')
  const merge = await manager.addWorkerWorktree(repo, 'task', 'merge', mergeBase)

  expect(await manager.mergeIntoTaskWorktree(repo, 'task', 'anvil-tmp/task-api', 'Merge api', 'merge')).toMatchObject({ status: 'merged' })
  expect(await manager.mergeIntoTaskWorktree(repo, 'task', 'anvil-tmp/task-ui', 'Merge ui', 'merge')).toMatchObject({ status: 'merged' })
  expect(await manager.mergeIntoTaskWorktree(repo, 'task', 'anvil-tmp/task-clash', 'Merge clash', 'merge')).toEqual({ status: 'conflicted', files: ['app/source.ts'] })
  expect(await readFile(join(repo, 'app', 'source.ts'), 'utf8')).toBe('base\n')
  await writeFile(join(merge.cwd, 'app', 'source.ts'), 'api and clash\n')
  git(merge.cwd, 'add', '.')
  expect((await manager.concludeTaskMerge(repo, 'task', 'merge')).unresolved).toEqual([])

  const merged = await manager.commitWorkerWorktree(repo, 'task', 'merge', mergeBase, 'Merged')
  await manager.applyToCheckout(repo, mergeBase, merged.headCommit)
  await manager.removeCrewCheckout(repo, 'task', 'merge', true)
  expect(await readFile(join(repo, 'app', 'source.ts'), 'utf8')).toBe('api and clash\n')
  expect(await readFile(join(repo, 'app', 'other.ts'), 'utf8')).toBe('ui\n')
  expect(await readFile(join(repo, 'notes.md'), 'utf8')).toBe('written by the user meanwhile\n')
  expect(git(repo, 'log', '--format=%s')).toBe('Base')
  expect(git(repo, 'branch', '--show-current')).toBe('main')
})

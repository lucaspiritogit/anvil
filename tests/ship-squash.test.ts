import { expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestCleanup } from './test-cleanup'
import { GitDeliveryManager } from '../apps/server/src/git'

function repository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-ship-squash-')))
  onTestCleanup(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-b', 'main', repo])
  git('config', 'user.name', 'Anvil test')
  git('config', 'user.email', 'anvil-test@example.invalid')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(repo, 'base.txt'), 'base\n')
  git('add', '.')
  git('commit', '-m', 'Base')
  git('checkout', '-b', 'task')
  writeFileSync(join(repo, 'one.txt'), 'one\n')
  git('add', '.')
  git('commit', '-m', 'wip: one')
  writeFileSync(join(repo, 'two.txt'), 'two\n')
  git('add', '.')
  git('commit', '-m', 'wip: two')
  git('checkout', 'main')
  return { repo, git, delivery: new GitDeliveryManager(join(root, 'worktrees')) }
}

async function ship(delivery: GitDeliveryManager, repo: string, message: string) {
  const preview = await delivery.getMergePreview(repo, 'task')
  const result = await delivery.merge(repo, 'task', preview)
  if (result.status !== 'merged') throw new Error('Expected a clean merge')
  const shipped = await delivery.squashMergedCommit(repo, {
    targetBranch: preview.targetBranch, targetCommit: preview.targetCommit, mergedCommit: result.commit
  }, message)
  return { preview, mergedCommit: result.commit, shipped }
}

test('squashes a fast-forward task branch into one commit on the target branch', async () => {
  const { repo, git, delivery } = repository()
  const { preview, shipped } = await ship(delivery, repo, 'feat: add one and two\n\nBoth files ship together.')

  expect(git('rev-parse', 'main')).toBe(shipped)
  expect(git('rev-list', '--parents', '-n', '1', shipped).split(' ')).toEqual([shipped, preview.targetCommit])
  expect(git('log', '-1', '--format=%B', shipped)).toBe('feat: add one and two\n\nBoth files ship together.')
  expect(git('rev-parse', `${shipped}^{tree}`)).toBe(git('rev-parse', 'task^{tree}'))
  expect(git('status', '--porcelain')).toBe('')
})

test('squashes a real merge when the target branch moved ahead of the task base', async () => {
  const { repo, git, delivery } = repository()
  writeFileSync(join(repo, 'main.txt'), 'main\n')
  git('add', '.')
  git('commit', '-m', 'Main moved')
  const { preview, mergedCommit, shipped } = await ship(delivery, repo, 'feat: ship task')

  expect(mergedCommit).not.toBe(shipped)
  expect(git('rev-list', '--parents', '-n', '1', shipped).split(' ')).toEqual([shipped, preview.targetCommit])
  expect(git('ls-tree', '--name-only', shipped).split('\n').sort()).toEqual(['base.txt', 'main.txt', 'one.txt', 'two.txt'])
  expect(git('rev-list', '--count', `${preview.targetCommit}..main`)).toBe('1')
  expect(git('status', '--porcelain')).toBe('')
})

test('does not add an empty commit when the target already has the task changes', async () => {
  const { repo, git, delivery } = repository()
  git('checkout', 'task', '--', 'one.txt', 'two.txt')
  git('commit', '-m', 'feat: already squashed')
  const head = git('rev-parse', 'main')
  const { shipped } = await ship(delivery, repo, 'feat: ship task')

  expect(shipped).toBe(head)
  expect(git('rev-parse', 'main')).toBe(head)
  expect(git('status', '--porcelain')).toBe('')
})

test('refuses to squash when the target branch moved after the merge', async () => {
  const { repo, git, delivery } = repository()
  const preview = await delivery.getMergePreview(repo, 'task')
  const result = await delivery.merge(repo, 'task', preview)
  if (result.status !== 'merged') throw new Error('Expected a clean merge')
  writeFileSync(join(repo, 'late.txt'), 'late\n')
  git('add', '.')
  git('commit', '-m', 'Late commit')

  await expect(delivery.squashMergedCommit(repo, {
    targetBranch: preview.targetBranch, targetCommit: preview.targetCommit, mergedCommit: result.commit
  }, 'feat: ship task')).rejects.toThrow(/moved after the merge/)
})

test('undo moves the target branch back to before a squashed ship', async () => {
  const { repo, git, delivery } = repository()
  const { preview, shipped } = await ship(delivery, repo, 'feat: ship task')

  const undone = await delivery.undoShippedCommit(repo, shipped, undefined)

  expect(undone).toEqual({ branch: 'main', restoredCommit: preview.targetCommit })
  expect(git('rev-parse', 'main')).toBe(preview.targetCommit)
  expect(git('status', '--porcelain')).toBe('')
  expect(git('rev-parse', 'task')).not.toBe(preview.targetCommit)
})

test('undo refuses once the branch has moved past the shipped commit', async () => {
  const { repo, git, delivery } = repository()
  const { shipped } = await ship(delivery, repo, 'feat: ship task')
  writeFileSync(join(repo, 'later.txt'), 'later\n')
  git('add', '.')
  git('commit', '-m', 'Later work')

  await expect(delivery.undoShippedCommit(repo, shipped, undefined)).rejects.toThrow(/has moved since this task was shipped/)
})

test('undo of a local commit unstages only the task files and keeps other staged work', async () => {
  const { repo, git, delivery } = repository()
  const before = git('rev-parse', 'main')
  writeFileSync(join(repo, 'base.txt'), 'base changed by task\n')
  writeFileSync(join(repo, 'new.txt'), 'new from task\n')
  writeFileSync(join(repo, 'mine.txt'), 'my staged work\n')
  git('add', 'mine.txt')
  const shipped = await delivery.commitPaths(repo, ['base.txt', 'new.txt'], 'feat: local ship')

  await delivery.undoShippedCommit(repo, shipped, ['base.txt', 'new.txt'])

  expect(git('rev-parse', 'main')).toBe(before)
  expect(git('diff', '--cached', '--name-only')).toBe('mine.txt')
  expect(git('diff', '--name-only')).toBe('base.txt')
  expect(git('ls-files', '--others', '--exclude-standard')).toBe('new.txt')
})

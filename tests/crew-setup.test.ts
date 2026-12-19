import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
  describeSetup, detectSetupCommand, installDependencies, linkDependencies, lockfileFingerprint, removeDependencyLinks, runSetupCommand, setupCommandFor, setupNote
} from '../apps/server/src/tasks/setup'
import { sharedToolCaches } from '../apps/server/src/agents/workspace-execution'
import { computeSignals, repositoryParts } from '../apps/server/src/orchestration/triage'
import { anonymizeText, shuffled } from '../apps/server/src/orchestration/anonymize'
import { bordaTally, parseLanePlan } from '../apps/server/src/orchestration/results'
import { rankScores } from '../apps/server/src/orchestration/patterns/best-of-n'
import { dedupeFindings } from '../apps/server/src/orchestration/review'
import { onTestCleanup } from './test-cleanup'

test('approved worktree commands report progress and stop at the first failure', async () => {
  const records: string[] = []
  await installDependencies({ autoSetup: false, worktreeProfile: {
    cleanup: 'manual', retainDays: 0, commands: ['node -v', 'node -e "process.exit(3)"', 'node -v']
  } }, directory(), text => records.push(text))
  expect(records).toHaveLength(4)
  expect(records[1]).toContain('1/3 completed')
  expect(records[3]).toContain('2/3 failed')
})

function directory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'anvil-setup-')))
  onTestCleanup(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('detects the install command from the lockfile, and the project can override or turn it off', () => {
  const dir = directory()
  expect(detectSetupCommand(dir)).toBeUndefined()
  writeFileSync(join(dir, 'package-lock.json'), '{}')
  expect(detectSetupCommand(dir)).toBe('npm ci')
  writeFileSync(join(dir, 'yarn.lock'), '')
  expect(detectSetupCommand(dir)).toBe('yarn install --frozen-lockfile')
  writeFileSync(join(dir, '.yarnrc.yml'), '')
  expect(detectSetupCommand(dir)).toBe('yarn install --immutable')
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
  expect(detectSetupCommand(dir)).toBe('pnpm install --frozen-lockfile')
  expect(setupCommandFor({}, dir)).toBe('pnpm install --frozen-lockfile')
  expect(setupCommandFor({ setupCommand: ' make deps ' }, dir)).toBe('make deps')
  expect(setupCommandFor({ setupCommand: 'make deps', autoSetup: false }, dir)).toBeUndefined()
})

test('fingerprints lockfiles so checkouts can share an install only when they match', async () => {
  const a = directory()
  const b = directory()
  expect(await lockfileFingerprint(a)).toBeUndefined()
  writeFileSync(join(a, 'package-lock.json'), '{"v":1}')
  writeFileSync(join(b, 'package-lock.json'), '{"v":1}')
  expect(await lockfileFingerprint(a)).toBe(await lockfileFingerprint(b))
  writeFileSync(join(b, 'package-lock.json'), '{"v":2}')
  expect(await lockfileFingerprint(a)).not.toBe(await lockfileFingerprint(b))
})

test('links dependency folders into another checkout and removes only the links', async () => {
  const from = directory()
  const to = directory()
  mkdirSync(join(from, 'node_modules', 'left-pad'), { recursive: true })
  writeFileSync(join(from, 'node_modules', 'left-pad', 'index.js'), '')
  mkdirSync(join(from, 'apps', 'web', 'node_modules'), { recursive: true })
  mkdirSync(join(to, 'apps', 'web'), { recursive: true })
  mkdirSync(join(from, 'packages', 'gone', 'node_modules'), { recursive: true })
  const links = await linkDependencies(from, to)
  expect(links.sort()).toStrictEqual([join(to, 'apps', 'web', 'node_modules'), join(to, 'node_modules')].sort())
  expect(existsSync(join(to, 'node_modules', 'left-pad', 'index.js'))).toBe(true)
  await removeDependencyLinks(to)
  expect(existsSync(join(to, 'node_modules'))).toBe(false)
  expect(existsSync(join(to, 'apps', 'web', 'node_modules'))).toBe(false)
  expect(readdirSync(join(from, 'node_modules', 'left-pad'))).toStrictEqual(['index.js'])
})

test('runs the setup command and reports failures with their output', async () => {
  const dir = directory()
  const ok = await runSetupCommand('node -e "console.log(42)"', dir)
  expect(ok).toMatchObject({ ok: true, exitCode: 0 })
  expect(ok.output).toContain('42')
  expect(describeSetup(ok)).toMatch(/^Installed dependencies with `node -e/)
  const failed = await runSetupCommand('node -e "console.error(\'boom\'); process.exit(3)"', dir)
  expect(failed).toMatchObject({ ok: false, exitCode: 3 })
  expect(describeSetup(failed)).toContain('exited with code 3')
  expect(describeSetup(failed)).toContain('boom')
  const slow = await runSetupCommand('node -e "setTimeout(() => {}, 10000)"', dir, { timeoutMs: 300 })
  expect(slow).toMatchObject({ ok: false, timedOut: true })
  expect(setupNote(ok)).toContain('already ran')
  expect(setupNote(failed)).toContain('failed')
  expect(setupNote(undefined)).toContain('did not install')
  expect(setupNote(undefined, 'C:/task')).toContain('linked to the install in C:/task')
})

test('points agents at the user\'s browser and npm caches instead of the private workspace home', () => {
  expect(sharedToolCaches({ LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'win32', 'C:\\Users\\me')).toStrictEqual({
    PLAYWRIGHT_BROWSERS_PATH: join('C:\\Users\\me\\AppData\\Local', 'ms-playwright'),
    npm_config_cache: join('C:\\Users\\me\\AppData\\Local', 'npm-cache')
  })
  expect(sharedToolCaches({}, 'darwin', '/Users/me').PLAYWRIGHT_BROWSERS_PATH).toBe(join('/Users/me', 'Library', 'Caches', 'ms-playwright'))
  expect(sharedToolCaches({}, 'linux', '/home/me').PLAYWRIGHT_BROWSERS_PATH).toBe(join('/home/me', '.cache', 'ms-playwright'))
  expect(sharedToolCaches({ PLAYWRIGHT_BROWSERS_PATH: '/opt/pw', npm_config_cache: '/opt/npm' }, 'linux', '/home/me')).toStrictEqual({ PLAYWRIGHT_BROWSERS_PATH: '/opt/pw', npm_config_cache: '/opt/npm' })
})

test('triage signals: workspace packages, named parts, references and design words', () => {
  const dir = directory()
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'packages/protocol'] }))
  for (const path of ['apps/web', 'apps/server', 'packages/protocol', 'node_modules/x']) mkdirSync(join(dir, path), { recursive: true })
  expect(repositoryParts(dir)).toStrictEqual(['apps/server', 'apps/web', 'packages/protocol'])
  const signals = computeSignals({ root: dir, request: 'Restyle the web layout and update @apps/web/src/App.tsx', checkCommand: 'npm test', images: 1 })
  expect(signals).toMatchObject({ hasCheckCommand: true, mentionedParts: ['apps/web'], fileReferences: 1, images: 1, designRequest: true, requestWords: 7 })
  const plain = directory()
  mkdirSync(join(plain, 'src'))
  mkdirSync(join(plain, 'dist'))
  expect(repositoryParts(plain)).toStrictEqual(['src'])
  expect(computeSignals({ request: 'Fix the server crash', images: 0 })).toMatchObject({ hasCheckCommand: false, designRequest: false, parts: [] })
})

test('anonymizes proposals so jurors cannot tell who wrote them', () => {
  const text = 'As an AI language model, I suggest X.\nClaude Sonnet 4.5 thinks Codex is wrong; gpt-5.6-sol agrees. Use the Redis client.'
  const anonymous = anonymizeText(text, [{ id: 'codex', label: 'Codex' }], ['gpt-5.6-sol'])
  expect(anonymous).not.toMatch(/Claude|Sonnet|Codex|gpt|AI language model/i)
  expect(anonymous).toContain('Use the Redis client.')
  expect(shuffled([1, 2, 3], () => 0)).toStrictEqual([2, 3, 1])
})

test('lane plans normalise paths and reject overlaps; votes tally with Borda points', () => {
  const plan = parseLanePlan({ lanes: [{ name: 'api', paths: ['./server/', 'server'], quotes: [] }, { name: 'ui', paths: ['web\\src'], quotes: [] }] }, ['request'])
  expect(plan.lanes.map((lane) => lane.paths)).toStrictEqual([['server'], ['web/src']])
  expect(() => parseLanePlan({ lanes: [{ name: 'a', paths: ['web'], quotes: [] }, { name: 'b', paths: ['web/src'], quotes: [] }] }, [])).toThrow(/overlap/)
  expect(() => parseLanePlan({ lanes: [{ name: 'a', paths: ['x'], quotes: [] }, { name: 'A', paths: ['y'], quotes: [] }] }, [])).toThrow(/Two lanes/)
  expect(bordaTally(['A', 'B', 'C'], [{ ranking: ['B', 'A', 'C'], rationale: '' }, { ranking: ['A', 'B', 'C'], rationale: '' }]))
    .toStrictEqual([{ label: 'A', points: 3 }, { label: 'B', points: 3 }, { label: 'C', points: 0 }])
})

test('scores rank passing checks first, then evals, then the smaller diff', () => {
  const base = { additions: 0, deletions: 0, filesChanged: 1, changed: true }
  const ranked = rankScores([
    { ...base, workerId: 'broken', checkPassed: false, additions: 1 },
    { ...base, workerId: 'big', checkPassed: true, additions: 90 },
    { ...base, workerId: 'small', checkPassed: true, additions: 5 },
    { ...base, workerId: 'small-no-eval', checkPassed: true, evalPassed: false, additions: 1 },
    { ...base, workerId: 'empty', changed: false }
  ])
  expect(ranked.map((score) => score.workerId)).toStrictEqual(['small', 'big', 'small-no-eval', 'broken'])
})

test('merges the same finding from several lenses and keeps the worst severity', () => {
  const merged = dedupeFindings([
    { lens: 'security', summary: '', findings: [{ severity: 'medium', file: 'a.ts', line: 3, body: 'Token logged' }] },
    { lens: 'edge-cases', summary: '', findings: [{ severity: 'high', file: 'a.ts', line: 3, body: 'Crashes on null' }, { severity: 'low', body: 'Rename x' }] }
  ])
  expect(merged).toHaveLength(2)
  expect(merged[0]).toMatchObject({ severity: 'high', lenses: ['security', 'edge-cases'] })
  expect(merged[0].body).toBe('Token logged\nCrashes on null')
})

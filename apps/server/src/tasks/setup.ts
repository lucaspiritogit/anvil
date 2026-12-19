import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { Project } from '@anvil/protocol/types'
import { killTree } from './task-checks'

export const SETUP_TIMEOUT_MS = 20 * 60 * 1000
const OUTPUT_LIMIT = 16 * 1024

/** Lockfiles in the order they are checked; the first one present decides the install command. */
const LOCKFILE_COMMANDS: { file: string; command: (dir: string) => string }[] = [
  { file: 'pnpm-lock.yaml', command: () => 'pnpm install --frozen-lockfile' },
  { file: 'bun.lock', command: () => 'bun install --frozen-lockfile' },
  { file: 'bun.lockb', command: () => 'bun install --frozen-lockfile' },
  { file: 'yarn.lock', command: (dir) => existsSync(join(dir, '.yarnrc.yml')) ? 'yarn install --immutable' : 'yarn install --frozen-lockfile' },
  { file: 'package-lock.json', command: () => 'npm ci' },
  { file: 'uv.lock', command: () => 'uv sync --frozen' },
  { file: 'poetry.lock', command: () => 'poetry install --no-interaction' },
  { file: 'Pipfile.lock', command: () => 'pipenv sync --dev' },
  { file: 'Gemfile.lock', command: () => 'bundle install' },
  { file: 'composer.lock', command: () => 'composer install --no-interaction' }
]

const DEPENDENCY_DIRECTORIES = new Set(['node_modules', '.venv', 'vendor'])
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules', '.venv', 'vendor', 'out', 'dist', 'build', '.next', 'target'])

export function detectSetupCommand(dir: string): string | undefined {
  const match = LOCKFILE_COMMANDS.find((entry) => existsSync(join(dir, entry.file)))
  return match?.command(dir)
}

/** The command Anvil runs in a new worktree, or undefined when setup is off or nothing needs installing. */
export function setupCommandFor(project: Pick<Project, 'setupCommand' | 'autoSetup'>, dir: string): string | undefined {
  if (project.autoSetup === false) return undefined
  return project.setupCommand?.trim() || detectSetupCommand(dir)
}

/** Identifies the dependency set a checkout needs, so read-only checkouts can share an install. */
export async function lockfileFingerprint(dir: string): Promise<string | undefined> {
  const hash = createHash('sha256')
  let found = false
  for (const { file } of LOCKFILE_COMMANDS) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    found = true
    hash.update(file).update('\0').update(await readFile(path))
  }
  return found ? hash.digest('hex') : undefined
}

export interface SetupResult {
  ok: boolean
  command: string
  output: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
}

export function runSetupCommand(command: string, cwd: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SetupResult> {
  const startedAt = Date.now()
  const timeoutMs = options.timeoutMs ?? SETUP_TIMEOUT_MS
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0', npm_config_fund: 'false', npm_config_audit: 'false' },
      windowsHide: true,
      detached: process.platform !== 'win32'
    })
    let output = ''
    let timedOut = false
    const append = (chunk: Buffer): void => {
      output += chunk.toString('utf8')
      if (output.length > OUTPUT_LIMIT * 2) output = output.slice(-OUTPUT_LIMIT)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)
    timer.unref()
    const abort = (): void => killTree(child)
    options.signal?.addEventListener('abort', abort, { once: true })
    let settled = false
    const finish = (exitCode: number | null, failure?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      const text = (output + (failure ? `\n${failure}` : '') + (timedOut ? `\nStopped after ${Math.round(timeoutMs / 60000)} minutes.` : '')).slice(-OUTPUT_LIMIT)
      resolve({ ok: exitCode === 0 && !timedOut && !failure, command, output: text.trim(), exitCode, durationMs: Date.now() - startedAt, timedOut })
    }
    child.once('error', (error) => finish(null, error.message))
    child.once('close', (code) => finish(code))
  })
}

async function dependencyDirectories(root: string, depth = 3): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string, level: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (DEPENDENCY_DIRECTORIES.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink())) {
        found.push(relative(root, path))
        continue
      }
      if (!entry.isDirectory()) continue
      if (level < depth && !SKIPPED_DIRECTORIES.has(entry.name) && !entry.name.startsWith('.')) await walk(path, level + 1)
    }
  }
  await walk(root, 0)
  return found
}

/**
 * Points a read-only checkout at another checkout's installed dependencies.
 * Returns the links made, so they can be removed without touching their targets.
 */
export async function linkDependencies(from: string, to: string): Promise<string[]> {
  const links: string[] = []
  for (const path of await dependencyDirectories(from)) {
    const link = join(to, path)
    if (existsSync(link) || !existsSync(dirname(link))) continue
    await symlink(join(from, path), link, process.platform === 'win32' ? 'junction' : 'dir')
    links.push(link)
  }
  return links
}

/** Finds and removes every dependency link in a checkout, e.g. before Anvil deletes it. */
export async function removeDependencyLinks(root: string): Promise<void> {
  await unlinkDependencies((await dependencyDirectories(root)).map((path) => join(root, path)))
}

/** Removes the links themselves; never follows them into the shared install. */
export async function unlinkDependencies(links: string[]): Promise<void> {
  for (const link of links) {
    try {
      const stats = await lstat(link)
      if (stats.isSymbolicLink()) await rm(link, { force: true })
    } catch {}
  }
}

export function describeSetup(result: SetupResult): string {
  const seconds = Math.max(1, Math.round(result.durationMs / 1000))
  if (result.ok) return `Installed dependencies with \`${result.command}\` in ${seconds}s.`
  const reason = result.timedOut ? 'timed out' : result.exitCode === null ? 'could not start' : `exited with code ${result.exitCode}`
  return `Dependency setup \`${result.command}\` ${reason} after ${seconds}s.\n${result.output.split('\n').slice(-25).join('\n')}`
}

/** Runs the project's setup in a new worktree and records what happened on the task. */
export async function installDependencies(
  project: Pick<Project, 'setupCommand' | 'autoSetup' | 'worktreeProfile'>,
  cwd: string,
  record: (text: string, failed: boolean) => void,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<SetupResult | undefined> {
  const command = setupCommandFor(project, cwd)
  let result: SetupResult | undefined
  if (command) {
    record(`Installing dependencies: ${command}`, false)
    result = await runSetupCommand(command, cwd, options)
    record(describeSetup(result), !result.ok)
    if (!result.ok) return result
  }
  const steps = project.worktreeProfile?.commands ?? []
  for (const [index, step] of steps.entries()) {
    if (options.signal?.aborted) break
    const label = `Worktree setup ${index + 1}/${steps.length}`
    record(`${label} · ${step}`, false)
    const outcome = await runSetupCommand(step, cwd, options)
    if (!outcome.ok) {
      record(`${label} failed. Remaining steps skipped.\n${outcome.output.slice(-2000)}`, true)
      break
    }
    record(`${label} completed in ${Math.max(1, Math.round(outcome.durationMs / 1000))}s.`, false)
  }
  return result
}

/** One line for an agent's prompt, so it knows whether it has to install anything itself. */
export function setupNote(result: SetupResult | undefined, linkedFrom?: string): string {
  if (linkedFrom) return `Dependencies: linked to the install in ${linkedFrom}. Do not delete or reinstall them here; they are shared.`
  if (!result) return 'Dependencies: Anvil did not install anything for this checkout. Install what you need before running builds or tests.'
  if (result.ok) return `Dependencies: Anvil already ran \`${result.command}\` in this checkout. Do not reinstall unless you change the lockfile.`
  return `Dependencies: Anvil's \`${result.command}\` failed in this checkout. Fix or rerun the install before running builds or tests, and say so in your report if you cannot.`
}

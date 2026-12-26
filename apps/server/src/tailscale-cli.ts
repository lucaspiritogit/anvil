import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { closeProcessTree } from './process-tree'

export interface TailscaleStatus {
  BackendState?: string
  Self?: { DNSName?: unknown }
  Peer?: Record<string, unknown> | null
}

export function tailscaleHostname(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.replace(/\.$/, '') : ''
  return name.length <= 253 && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/i.test(name) ? name : undefined
}

export function parseCommandJson(output: string, command: string): Record<string, unknown> | null {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    // The macOS CLI can print a startup failure to stdout and still exit zero.
    const details = output.trim().slice(0, 2048) || 'Tailscale returned an empty response.'
    throw new Error(`Could not read Tailscale ${command}. ${details}`)
  }
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Could not read Tailscale ${command}: expected a JSON object.`)
  }
  return value as Record<string, unknown>
}

export async function findTailscale(): Promise<string | undefined> {
  const executable = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'
  const candidates = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((directory) => join(directory, executable))
  if (process.platform === 'darwin') {
    // The macOS CLI shim can be a shell script that does not forward signals.
    candidates.unshift('/Applications/Tailscale.app/Contents/MacOS/Tailscale', join(homedir(), 'Applications/Tailscale.app/Contents/MacOS/Tailscale'))
  }
  if (process.platform === 'darwin') candidates.push('/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale')
  if (process.platform === 'win32' && process.env.ProgramFiles) candidates.push(join(process.env.ProgramFiles, 'Tailscale', executable))
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch { /* Try the next installed location. */ }
  }
  return undefined
}

export function startCommand(binary: string, args: string[]) {
  return spawn(binary, args, {
    // The macOS app chooses GUI mode when launched without terminal variables.
    // Force CLI mode for both status requests and the long-running Serve command.
    env: process.platform === 'darwin' ? { ...process.env, TAILSCALE_BE_CLI: '1' } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  })
}

export function stopCommand(child: ChildProcess, closed: Promise<void>): Promise<void> {
  return closeProcessTree(child.pid, closed, (force) => {
    if (!child.pid) return
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('error', () => { child.kill('SIGKILL') })
      return
    }
    try {
      // Signal the group even when a wrapper exited and its children hold the pipes.
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  })
}

export async function runCommand(binary: string, args: string[]): Promise<string> {
  const child = startCommand(binary, args)
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let output = ''
  let errors = ''
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Tailscale did not respond within 10 seconds.')), 10_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
        if (output.length > 1024 * 1024) reject(new Error('Tailscale returned too much output.'))
      })
      child.stderr.on('data', (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-8192) })
      child.once('error', reject)
      child.once('close', (code) => {
        if (code === 0) resolve(output)
        else reject(new Error(errors.trim() || output.trim().slice(0, 2048) || `Tailscale exited with code ${code}.`))
      })
    })
  } catch (error) {
    await stopCommand(child, closed)
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

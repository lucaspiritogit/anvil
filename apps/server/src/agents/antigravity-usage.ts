import { spawn } from 'node:child_process'
import type { AntigravityRateLimitGroup, AntigravityRateLimitWindow, AntigravityRateLimits } from '@anvil/protocol/types'
import { antigravityWorkspaceEnvironment } from './antigravity-cli'
import { resolveCommand } from './resolve'
import type { WorkspaceExecutionContext } from './workspace-execution'

const USAGE_TIMEOUT_MS = 20_000
const MAX_OUTPUT_BYTES = 256_000

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Antigravity usage response')
  return value as Record<string, unknown>
}

function parseWindow(bucket: Record<string, unknown>): AntigravityRateLimitWindow | null {
  const remaining = bucket.remaining_fraction
  if (remaining === undefined || remaining === null) return null
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) throw new Error('Invalid Antigravity usage percentage')
  let resetsAt: number | null = null
  const reset = bucket.reset_time
  if (reset !== undefined && reset !== null && reset !== '') {
    if (typeof reset === 'number' && Number.isFinite(reset)) {
      resetsAt = reset > 0 ? reset : null
    } else if (typeof reset === 'string') {
      const parsed = Date.parse(reset)
      if (!Number.isFinite(parsed)) throw new Error('Invalid Antigravity usage reset time')
      resetsAt = parsed > 0 ? parsed / 1000 : null
    } else {
      throw new Error('Invalid Antigravity usage reset time')
    }
  }
  const usedPercent = Math.max(0, Math.min(100, (1 - remaining) * 100))
  return { usedPercent, resetsAt }
}

function isFiveHourBucket(bucket: Record<string, unknown>): boolean {
  if (bucket.window === '5h') return true
  if (typeof bucket.id === 'string' && /-5h$/i.test(bucket.id)) return true
  return typeof bucket.name === 'string' && /five\s*hour|5\s*h/i.test(bucket.name)
}

function isWeeklyBucket(bucket: Record<string, unknown>): boolean {
  if (bucket.window === 'weekly') return true
  if (typeof bucket.id === 'string' && /-weekly$/i.test(bucket.id)) return true
  return typeof bucket.name === 'string' && /weekly/i.test(bucket.name)
}

function groupFamily(group: Record<string, unknown>, buckets: Record<string, unknown>[]): 'google' | 'claude' | null {
  const name = typeof group.name === 'string' ? group.name : ''
  if (/gemini|google/i.test(name) || buckets.some((bucket) => typeof bucket.id === 'string' && /^gemini-/i.test(bucket.id))) {
    return 'google'
  }
  if (/claude/i.test(name) || buckets.some((bucket) => typeof bucket.id === 'string' && /^3p-/i.test(bucket.id))) {
    return 'claude'
  }
  return null
}

function parseGroup(buckets: Record<string, unknown>[]): AntigravityRateLimitGroup {
  const fiveHourBucket = buckets.find(isFiveHourBucket)
  const weeklyBucket = buckets.find(isWeeklyBucket)
  return {
    fiveHour: fiveHourBucket ? parseWindow(fiveHourBucket) : null,
    weekly: weeklyBucket ? parseWindow(weeklyBucket) : null
  }
}

export function parseAntigravityRateLimits(value: unknown): AntigravityRateLimits {
  const usage = record(value)
  if (typeof usage.status === 'string' && usage.status !== 'SUCCESS') {
    throw new Error('Antigravity usage command did not succeed')
  }
  const command = Array.isArray(usage.groups) ? { name: 'usage', data: usage } : record(usage.command)
  if (command.name !== 'usage') throw new Error('Invalid Antigravity usage response')
  const data = record(command.data)
  if (data.groups === undefined || data.groups === null) return { google: null, claude: null }
  if (!Array.isArray(data.groups)) throw new Error('Invalid Antigravity usage response')
  let google: AntigravityRateLimitGroup | null = null
  let claude: AntigravityRateLimitGroup | null = null
  for (const item of data.groups) {
    const group = record(item)
    const buckets = Array.isArray(group.buckets) ? group.buckets.map(record) : []
    const family = groupFamily(group, buckets)
    if (family === 'google' && !google) google = parseGroup(buckets)
    if (family === 'claude' && !claude) claude = parseGroup(buckets)
  }
  return { google, claude }
}

export function readNativeAntigravityRateLimits(workspace: WorkspaceExecutionContext): Promise<AntigravityRateLimits> {
  const resolved = resolveCommand('agy')
  if (!resolved || resolved.viaShell) return Promise.reject(new Error('Antigravity unavailable'))
  return new Promise((resolve, reject) => {
    const child = spawn(resolved.command, [...resolved.prefixArgs, 'usage', '--json'], {
      cwd: workspace.home,
      env: { ...antigravityWorkspaceEnvironment(workspace), NO_COLOR: '1', FORCE_COLOR: '0', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let settled = false
    let stdout = ''
    let bytes = 0
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(() => reject(new Error('Antigravity usage timed out')))
    }, USAGE_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill()
        finish(() => reject(new Error('Antigravity usage response too large')))
        return
      }
      stdout += chunk.toString('utf8')
    })
    child.on('error', () => {
      finish(() => reject(new Error('Antigravity usage unavailable')))
    })
    child.on('close', (code) => {
      finish(() => {
        if (code !== 0) {
          reject(new Error('Antigravity usage unavailable'))
          return
        }
        try {
          resolve(parseAntigravityRateLimits(JSON.parse(stdout.trim())))
        } catch (error) {
          reject(error instanceof Error ? error : new Error('Invalid Antigravity usage response'))
        }
      })
    })
  })
}

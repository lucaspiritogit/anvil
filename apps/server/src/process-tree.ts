import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function processTable() {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,pgid=,stat='], { timeout: 1_000, maxBuffer: 4 * 1024 * 1024 })
  return stdout.trim().split('\n').map((line) => line.trim().split(/\s+/))
    .map(([pid, parent, group, state]) => ({
      pid: Number(pid), parent: Number(parent), group: Number(group), zombie: state.startsWith('Z')
    }))
}

/** Capture descendants before terminating their parent, which may orphan them. */
async function descendants(pid: number): Promise<number[]> {
  const rows = await processTable()
  const owned = new Set([pid])
  let changed = true
  while (changed) {
    changed = false
    for (const { pid: child, parent } of rows) {
      if (child > 1 && owned.has(parent) && !owned.has(child)) {
        owned.add(child)
        changed = true
      }
    }
  }
  return [...owned].reverse()
}

interface SignalFailure {
  target: number
  error: NodeJS.ErrnoException
}

function forceKill(pids: number[]): SignalFailure[] {
  const errors: SignalFailure[] = []
  for (const pid of pids) {
    if (pid <= 1 || pid === process.pid) continue
    // Terminal jobs and detached agent tools can have separate process groups.
    for (const target of [-pid, pid]) {
      try { process.kill(target, 'SIGKILL') } catch (error) {
        const failure = error as NodeJS.ErrnoException
        if (failure.code !== 'ESRCH') errors.push({ target, error: failure })
      }
    }
  }
  return errors
}

async function checkSignalFailures(failures: SignalFailure[]): Promise<void> {
  if (!failures.length) return
  const rows = await processTable().catch(() => undefined)
  const remaining = failures.filter(({ target }) =>
    !rows || rows.some(({ pid, group, zombie }) => !zombie && (target === pid || target === -group))
  )
  if (!remaining.length) return
  const details = remaining.map(({ target, error }) =>
    `${target < 0 ? 'group' : 'pid'} ${Math.abs(target)} (${error.code ?? error.message})`
  )
  throw new AggregateError(remaining.map(({ error }) => error), `Could not kill process tree: ${details.join(', ')}`)
}

/** Give owned processes a grace period, then kill remaining jobs and bound pipe closure. */
export async function closeProcessTree(pid: number | undefined, closed: Promise<void>, terminate: (force: boolean) => void): Promise<void> {
  let pids: number[] = []
  if (pid && process.platform !== 'win32') {
    try { pids = await descendants(pid) } catch (error) {
      console.warn('Could not enumerate process descendants:', error)
      pids = [pid]
    }
  }
  let failures: SignalFailure[] = []
  let forced = false
  const force = (): void => {
    if (forced) return
    forced = true
    // The native process/PTY owner can still close handles if enumeration failed.
    failures = forceKill(pids)
    terminate(true)
  }
  let escalation: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    terminate(false)
    await Promise.race([
      closed,
      new Promise<never>((_, reject) => {
        escalation = setTimeout(() => {
          try { force() } catch (error) { reject(error) }
        }, 1_000)
        deadline = setTimeout(() => reject(new Error(`Process ${pid ?? 'unknown'} did not close after termination`)), 3_000)
      })
    ])
  } finally {
    clearTimeout(escalation)
    clearTimeout(deadline)
    // Jobs may ignore SIGTERM even when the parent has already closed its pipes.
    force()
    await checkSignalFailures(failures)
  }
}

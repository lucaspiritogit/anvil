import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { PortForwardGrant } from '@anvil/protocol/ports'
import { closeAgentServer } from './agents/agent-server-process'
import { probePort, type PortForwardManager } from './port-forwards'

const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g
const OUTPUT_LIMIT = 4_000
const PROBE_INTERVAL_MS = 150

export interface PreviewStart {
  taskId: string
  port: number
  command: string
  cwd: string
  environment: Readonly<NodeJS.ProcessEnv>
  label?: string
  isCurrent?(): boolean
}

export interface PreviewExit {
  taskId: string
  port: number
  label?: string
  output: string
}

export interface PreviewOptions {
  ports: PortForwardManager
  onExit?(exit: PreviewExit): void
  startTimeoutMs?: number
}

interface Preview {
  taskId: string
  port: number
  label?: string
  child: ChildProcess
  closed: Promise<void>
  exited: Promise<never>
  output: string
  stopping?: Promise<void>
}

async function listening(port: number): Promise<boolean> {
  return await probePort(port, '127.0.0.1') || await probePort(port, '::1')
}

function outputTail(output: string): string {
  const text = output.replace(ANSI, '').trim()
  return text ? `\nLast output:\n${text}` : ''
}

export class PreviewManager {
  private readonly previews = new Map<number, Preview>()
  private readonly starting = new Map<number, { taskId: string; cancelled: boolean }>()
  private closed = false

  constructor(private readonly options: PreviewOptions) {}

  async start(input: PreviewStart): Promise<PortForwardGrant> {
    const { port, taskId } = input
    if (this.closed) throw new Error('Anvil server is closing.')
    this.options.ports.requireForwardable(port)
    if (!existsSync(input.cwd)) throw new Error('The task checkout is no longer available.')
    if (this.starting.has(port)) throw new Error(`A preview is already starting on port ${port}.`)
    const current = this.previews.get(port)
    if (current && current.taskId !== taskId) throw new Error(`Another task is previewing on port ${port}. Choose a free port.`)
    const attempt = { taskId, cancelled: false }
    this.starting.set(port, attempt)
    const check = (): void => {
      if (attempt.cancelled || input.isCurrent?.() === false) throw new Error('The preview was stopped before it was ready.')
    }
    let preview: Preview | undefined
    try {
      if (current) await this.terminate(current)
      check()
      if (await listening(port)) throw new Error(`Port ${port} is already in use on the server. Choose a free port.`)
      check()
      preview = this.launch(input)
      await this.ready(preview, check)
      const started = preview
      const grant = await this.options.ports.expose(port, {
        taskId, createdBy: 'agent', ...(input.label ? { label: input.label } : {}), stopPreview: () => this.terminate(started)
      })
      check()
      if (started.stopping) throw new Error(`The preview command exited.${outputTail(started.output)}`)
      return grant
    } catch (error) {
      if (preview) await this.terminate(preview).catch((failure: unknown) => console.warn(`Could not stop the preview on port ${port}:`, failure))
      if (this.options.ports.list().some((forward) => forward.port === port && forward.preview)) await this.options.ports.stop(port)
      check()
      throw error
    } finally {
      this.starting.delete(port)
    }
  }

  async stopTask(taskId: string): Promise<void> {
    await this.stopWhere((owner) => owner === taskId)
  }

  async close(): Promise<void> {
    this.closed = true
    await this.stopWhere(() => true)
  }

  private async stopWhere(matches: (taskId: string) => boolean): Promise<void> {
    for (const attempt of this.starting.values()) if (matches(attempt.taskId)) attempt.cancelled = true
    await Promise.all([...this.previews.values()].filter((preview) => matches(preview.taskId)).map((preview) => this.terminate(preview)))
  }

  private launch(input: PreviewStart): Preview {
    const child = spawn(input.command, {
      cwd: input.cwd,
      env: { ...input.environment, PWD: input.cwd, PORT: String(input.port), BROWSER: 'none', NO_COLOR: '1', FORCE_COLOR: '0' },
      shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe']
    })
    let markClosed!: () => void
    let markExited!: (error: Error) => void
    const closed = new Promise<void>((resolve) => { markClosed = resolve })
    const exited = new Promise<never>((_, reject) => { markExited = reject })
    void exited.catch(() => {})
    const preview: Preview = { taskId: input.taskId, port: input.port, ...(input.label ? { label: input.label } : {}), child, closed, exited, output: '' }
    this.previews.set(input.port, preview)
    for (const stream of [child.stdout!, child.stderr!]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => { preview.output = (preview.output + chunk).slice(-OUTPUT_LIMIT) })
      stream.on('error', () => {})
    }
    child.once('close', markClosed)
    child.once('error', (error) => {
      if (!child.pid) markClosed()
      markExited(new Error(`Could not start the preview: ${error.message}`))
    })
    child.once('exit', (code, signal) => {
      markExited(new Error(`The preview command exited (${signal ?? code}) before listening on port ${input.port}. Run the server in the foreground.${outputTail(preview.output)}`))
      if (preview.stopping) return
      const ready = !this.starting.has(input.port)
      void this.terminate(preview).then(async () => {
        if (!ready) return
        await this.options.ports.stop(input.port)
        this.options.onExit?.({ taskId: input.taskId, port: input.port, ...(input.label ? { label: input.label } : {}), output: outputTail(preview.output) })
      }).catch((error: unknown) => console.warn(`Could not clean up the preview on port ${input.port}:`, error))
    })
    return preview
  }

  private async ready(preview: Preview, check: () => void): Promise<void> {
    const timeoutMs = this.options.startTimeoutMs ?? 45_000
    const deadline = Date.now() + timeoutMs
    while (!await Promise.race([preview.exited, listening(preview.port)])) {
      check()
      if (Date.now() >= deadline) {
        throw new Error(`The preview did not listen on port ${preview.port} within ${Math.round(timeoutMs / 1000)}s.${outputTail(preview.output)}`)
      }
      await Promise.race([preview.exited, new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS))])
    }
    check()
  }

  private terminate(preview: Preview): Promise<void> {
    preview.stopping ??= closeAgentServer(preview.child, preview.closed).finally(() => {
      if (this.previews.get(preview.port) === preview) this.previews.delete(preview.port)
    })
    return preview.stopping
  }
}

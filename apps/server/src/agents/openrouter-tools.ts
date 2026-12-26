import { spawn } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, relative, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { textEdit, type TaskEventEdit } from '@anvil/protocol/task-event-edits'
import type { TaskInput } from './agent-executor'
import { closeAgentServer, killAgentServer } from './agent-server-process'
import { decodeToolImage } from './tool-output'

const MAX_RESULT_CHARS = 30_000
const MAX_FILE_BYTES = 10 * 1024 * 1024
const DEFAULT_READ_LINES = 2_000
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000
const MAX_COMMAND_TIMEOUT_MS = 600_000
const MCP_TIMEOUT_MS = 600_000
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

type Arguments = Record<string, unknown>

export interface ToolImage {
  mimeType: string
  bytes: Uint8Array
}

export interface ToolResult {
  text: string
  failed?: boolean
  structuredContent?: unknown
  images?: ToolImage[]
  edit?: { path: string; change: TaskEventEdit }
}

export interface AgentTool {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  run(args: Arguments, signal: AbortSignal): Promise<ToolResult>
}

function truncate(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text
  const half = MAX_RESULT_CHARS / 2
  return `${text.slice(0, half)}\n[${text.length - MAX_RESULT_CHARS} characters omitted]\n${text.slice(-half)}`
}

function required(args: Arguments, name: string, allowEmpty = false): string {
  const value = args[name]
  if (typeof value !== 'string' || (!allowEmpty && !value)) throw new Error(`"${name}" must be a string`)
  return value
}

function positive(args: Arguments, name: string, fallback: number): number {
  const value = args[name]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) throw new Error(`"${name}" must be a positive number`)
  return Math.floor(value)
}

const text = (description: string) => ({ type: 'string', description })
const count = (description: string) => ({ type: 'integer', minimum: 1, description })
const schema = (properties: Record<string, unknown>, names: string[]) => ({ type: 'object', properties, required: names, additionalProperties: false })

async function runProcess(
  command: string, args: string[], input: Pick<TaskInput, 'cwd' | 'workspace'>, signal: AbortSignal, timeoutMs: number, shell = false
): Promise<{ output: string; code: number | null; timedOut: boolean }> {
  signal.throwIfAborted()
  const child = spawn(command, args, {
    cwd: input.cwd, shell, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...input.workspace.environment, PWD: input.cwd, NO_COLOR: '1', FORCE_COLOR: '0', GIT_TERMINAL_PROMPT: '0' }
  })
  let head = ''
  let tail = ''
  let omitted = 0
  const collect = (chunk: string): void => {
    const room = MAX_RESULT_CHARS / 2 - head.length
    head += chunk.slice(0, Math.max(0, room))
    tail += chunk.slice(Math.max(0, room))
    const excess = tail.length - MAX_RESULT_CHARS / 2
    if (excess > 0) {
      omitted += excess
      tail = tail.slice(excess)
    }
  }
  child.stdout.setEncoding('utf8').on('data', collect)
  child.stderr.setEncoding('utf8').on('data', collect)
  const closed = new Promise<void>((done) => { child.once('close', () => done()) })
  let timedOut = false
  let stopping: Promise<void> | undefined
  const stop = (): void => { stopping ??= closeAgentServer(child, closed) }
  const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
  signal.addEventListener('abort', stop, { once: true })
  try {
    await new Promise<void>((done, fail) => {
      child.once('error', fail)
      child.once('exit', () => { if (!stopping) killAgentServer(child, true) })
      child.once('close', () => done())
    })
    await stopping
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
  signal.throwIfAborted()
  return { output: omitted ? `${head}\n[${omitted} characters omitted]\n${tail}` : head + tail, code: child.exitCode, timedOut }
}

async function readBounded(path: string): Promise<Buffer> {
  const info = await stat(path)
  if (info.isDirectory()) throw new Error('This path is a directory')
  if (!info.isFile()) throw new Error('This path is not a regular file')
  if (info.size > MAX_FILE_BYTES) throw new Error('This file is larger than 10 MB')
  return readFile(path)
}

export function localTools(input: Pick<TaskInput, 'cwd' | 'workspace' | 'readOnly'>): AgentTool[] {
  const locate = (args: Arguments): string => resolve(input.cwd, required(args, 'path'))
  const git = async (args: string[], signal: AbortSignal): Promise<ToolResult> => {
    const { output, code, timedOut } = await runProcess('git', ['-c', 'core.fsmonitor=false', ...args], input, signal, DEFAULT_COMMAND_TIMEOUT_MS)
    if (timedOut) return { text: `${output}\nTimed out.`, failed: true }
    return code === 0 ? { text: output || 'No matches.' } : code === 1 && !output.trim() ? { text: 'No matches.' } : { text: output, failed: true }
  }
  const inRepository = async (signal: AbortSignal): Promise<boolean> =>
    (await runProcess('git', ['rev-parse', '--is-inside-work-tree'], input, signal, 10_000)).output.trim() === 'true'
  const reading: AgentTool[] = [
    {
      name: 'read_file', label: 'Read',
      description: 'Read a text file with line numbers, or view a PNG, JPEG, WebP or GIF image.',
      parameters: schema({ path: text('File path, absolute or relative to the working directory'), offset: count('First line to read, from 1'), limit: count('Number of lines to read, 2000 by default') }, ['path']),
      async run(args) {
        const path = locate(args)
        const bytes = await readBounded(path)
        const mimeType = IMAGE_TYPES[extname(path).toLowerCase()]
        if (mimeType) return { text: 'Image attached.', images: [{ mimeType, bytes }] }
        if (bytes.subarray(0, 8_000).includes(0)) throw new Error('This is a binary file')
        const lines = bytes.toString('utf8').split('\n')
        if (lines.at(-1) === '') lines.pop()
        const start = positive(args, 'offset', 1) - 1
        const end = Math.min(lines.length, start + positive(args, 'limit', DEFAULT_READ_LINES))
        if (!lines.length) return { text: 'The file is empty.' }
        if (start >= lines.length) throw new Error(`The file has only ${lines.length} lines`)
        let used = 0
        let last = start
        const shown: string[] = []
        while (last < end) {
          const line = `${last + 1}\t${lines[last].replace(/\r$/, '')}`
          if (shown.length && used + line.length > MAX_RESULT_CHARS) break
          shown.push(truncate(line))
          used += line.length + 1
          last++
        }
        return { text: `${shown.join('\n')}${last < lines.length ? `\n[Lines ${last + 1}-${lines.length} not shown. Use offset to continue.]` : ''}` }
      }
    },
    {
      name: 'list_files', label: 'List files',
      description: 'List project files under a directory, recursively. Skips files ignored by Git.',
      parameters: schema({ path: text('Directory to list, the working directory by default') }, []),
      async run(args, signal) {
        const path = typeof args.path === 'string' && args.path ? args.path : '.'
        if (await inRepository(signal)) return git(['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', path], signal)
        return git(['grep', '--no-index', '-l', '-e', '', '--', path], signal)
      }
    },
    {
      name: 'search_files', label: 'Search',
      description: 'Search file contents with an extended regular expression. Returns path:line:text matches.',
      parameters: schema({ pattern: text('Extended regular expression'), path: text('File or directory to search, the working directory by default'), ignore_case: { type: 'boolean' } }, ['pattern']),
      async run(args, signal) {
        const path = typeof args.path === 'string' && args.path ? args.path : '.'
        const scope = await inRepository(signal) ? '--untracked' : '--no-index'
        return git(['grep', scope, '-nIE', ...(args.ignore_case === true ? ['-i'] : []), '-e', required(args, 'pattern'), '--', path], signal)
      }
    }
  ]
  if (input.readOnly) return reading
  const save = async (path: string, before: string, after: string, message: string): Promise<ToolResult> => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, after)
    return { text: message, edit: { path, change: textEdit(path, before, after) } }
  }
  return [
    ...reading,
    {
      name: 'edit_file', label: 'Edit',
      description: 'Replace exact text in a file. old_text must match exactly once, without line numbers, unless replace_all is true.',
      parameters: schema({ path: text('File path'), old_text: text('Exact text to replace'), new_text: text('Replacement text'), replace_all: { type: 'boolean' } }, ['path', 'old_text', 'new_text']),
      async run(args) {
        const path = locate(args)
        const oldText = required(args, 'old_text')
        const newText = required(args, 'new_text', true)
        const before = (await readBounded(path)).toString('utf8')
        const parts = before.split(oldText)
        if (parts.length === 1) throw new Error('old_text was not found in the file. Read the file and copy the text exactly.')
        if (parts.length > 2 && args.replace_all !== true) throw new Error(`old_text matches ${parts.length - 1} places. Add surrounding text or set replace_all.`)
        return save(path, before, parts.join(newText), `Edited ${relative(input.cwd, path) || path}.`)
      }
    },
    {
      name: 'write_file', label: 'Write',
      description: 'Create a file or replace its whole contents. Prefer edit_file for small changes.',
      parameters: schema({ path: text('File path'), content: text('Complete file contents') }, ['path', 'content']),
      async run(args) {
        const path = locate(args)
        const content = required(args, 'content', true)
        const before = await readBounded(path).then((bytes) => bytes.toString('utf8'), (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return ''
          throw error
        })
        return save(path, before, content, `Wrote ${relative(input.cwd, path) || path}.`)
      }
    },
    {
      name: 'run_command', label: 'Shell',
      description: 'Run a shell command in the working directory and return its output. Each call starts a new shell. Processes left in the background are stopped when the command ends.',
      parameters: schema({ command: text('Shell command'), description: text('Short summary of what the command does'), timeout_ms: count('Timeout in milliseconds, 120000 by default and 600000 at most') }, ['command']),
      async run(args, signal) {
        const timeoutMs = Math.min(positive(args, 'timeout_ms', DEFAULT_COMMAND_TIMEOUT_MS), MAX_COMMAND_TIMEOUT_MS)
        const { output, code, timedOut } = await runProcess(required(args, 'command'), [], input, signal, timeoutMs, true)
        const ending = timedOut ? `Timed out after ${timeoutMs} ms.` : code !== 0 ? `Exit code ${code ?? 'unknown'}.` : ''
        return { text: [output.trimEnd(), ending].filter(Boolean).join('\n') || 'The command finished without output.', failed: timedOut || code !== 0 }
      }
    }
  ]
}

function mcpResult(value: unknown): ToolResult {
  const result = value as { content?: unknown; structuredContent?: unknown; isError?: unknown }
  const images: ToolImage[] = []
  const parts = (Array.isArray(result.content) ? result.content : []).flatMap((part: Record<string, unknown>) => {
    if (part.type === 'image' && typeof part.data === 'string') {
      const bytes = decodeToolImage(part.data)
      if (!bytes.length) return ['[Image too large to attach]']
      images.push({ mimeType: typeof part.mimeType === 'string' ? part.mimeType : 'image/png', bytes })
      return []
    }
    return [typeof part.text === 'string' ? part.text : JSON.stringify(part)]
  })
  if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent))
  return { structuredContent: result.structuredContent, text: truncate(parts.join('\n')) || (images.length ? 'Image attached.' : 'Done.'), failed: result.isError === true, ...(images.length ? { images } : {}) }
}

export async function openMcpTools(
  servers: TaskInput['mcpServers'], signal: AbortSignal, warn: (message: string) => void
): Promise<{ tools: AgentTool[]; close(): Promise<void> }> {
  const clients: Client[] = []
  const tools: AgentTool[] = []
  const close = async (): Promise<void> => { await Promise.allSettled(clients.map((client) => client.close())) }
  try {
    for (const server of servers ?? []) {
      const client = new Client({ name: 'anvil-openrouter', version: '1.0.0' })
      clients.push(client)
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }), { signal })
        let cursor: string | undefined
        do {
          const page = await client.listTools({ cursor }, { signal })
          for (const tool of page.tools) {
            tools.push({
              name: `${server.name}__${tool.name}`.replace(/[^\w-]/g, '_').slice(0, 64), label: `${server.name}/${tool.name}`,
              description: tool.description ?? '', parameters: tool.inputSchema,
              run: async (args, callSignal) => mcpResult(await client.callTool({ name: tool.name, arguments: args }, undefined, {
                signal: callSignal, timeout: MCP_TIMEOUT_MS
              }))
            })
          }
          cursor = page.nextCursor
        } while (cursor)
      } catch (failure) {
        signal.throwIfAborted()
        const message = `Could not connect the ${server.name} tools: ${failure instanceof Error ? failure.message : String(failure)}`
        if (server.required) throw new Error(message)
        warn(message)
      }
    }
    return { tools, close }
  } catch (failure) {
    await close()
    throw failure
  }
}

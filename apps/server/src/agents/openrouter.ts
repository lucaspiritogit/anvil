import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProviderModelList } from '@anvil/protocol/types'
import type { WorkspaceExecutionContext } from './workspace-execution'

const BASE_URL = 'https://openrouter.ai/api/v1'
const REQUEST_TIMEOUT_MS = 30_000
const STREAM_IDLE_TIMEOUT_MS = 180_000
const MODELS_TTL_MS = 60 * 60_000

type JsonObject = Record<string, unknown>

export interface OpenRouterModel {
  id: string
  name: string
  contextLength: number | null
  imageInput: boolean
  efforts: string[]
  defaultEffort?: string
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly statusCode?: number, readonly responseHeaders: Record<string, string> = {}) { super(message) }
}

let modelCache: { expiresAt: number; models: OpenRouterModel[] } | undefined

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

export function openRouterDirectory(workspace: WorkspaceExecutionContext): string {
  const directory = join(workspace.directory, 'openrouter')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return directory
}

const keyPath = (workspace: WorkspaceExecutionContext): string => join(openRouterDirectory(workspace), 'api-key')

export async function replaceFile(path: string, contents: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}`
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export function openRouterConnected(workspace: WorkspaceExecutionContext): boolean {
  return existsSync(keyPath(workspace))
}

export async function readOpenRouterKey(workspace: WorkspaceExecutionContext): Promise<string> {
  try {
    return await readFile(keyPath(workspace), 'utf8')
  } catch {
    throw new Error('OpenRouter is not signed in for this workspace. Add an API key under Settings → Providers, then try again.')
  }
}

export async function connectOpenRouter(workspace: WorkspaceExecutionContext, apiKey: string): Promise<{ error?: string }> {
  let status: number
  try {
    const response = await fetch(`${BASE_URL}/key`, {
      headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    await response.body?.cancel()
    status = response.status
  } catch {
    return { error: 'Could not reach OpenRouter to check the API key. Retry when ready.' }
  }
  if (status === 401 || status === 403) return { error: 'OpenRouter rejected this API key. Check the key and retry.' }
  if (status !== 200) return { error: `OpenRouter could not check the API key (HTTP ${status}). Retry when ready.` }
  await replaceFile(keyPath(workspace), apiKey)
  return {}
}

export async function disconnectOpenRouter(workspace: WorkspaceExecutionContext): Promise<void> {
  await rm(keyPath(workspace), { force: true })
}

function parseModel(value: unknown): OpenRouterModel[] {
  const model = object(value)
  if (typeof model.id !== 'string' || !Array.isArray(model.supported_parameters) || !model.supported_parameters.includes('tools')) return []
  if (Array.isArray(model.endpoints) && !model.endpoints.includes('/api/v1/chat/completions')) return []
  const modalities = object(model.architecture).input_modalities
  const reasoning = model.reasoning ? object(model.reasoning) : undefined
  const supported = Array.isArray(reasoning?.supported_efforts)
    ? reasoning.supported_efforts.filter((effort): effort is string => typeof effort === 'string').reverse()
    : reasoning ? ['low', 'medium', 'high'] : []
  const efforts = supported.filter((effort) => effort !== 'none' || reasoning?.mandatory !== true)
  return [{
    id: model.id,
    name: typeof model.name === 'string' ? model.name.replace(/^[^:]+: /, '') : model.id,
    contextLength: typeof model.context_length === 'number' && model.context_length > 0 ? model.context_length : null,
    imageInput: Array.isArray(modalities) && modalities.includes('image'),
    efforts,
    ...(typeof reasoning?.default_effort === 'string' && efforts.includes(reasoning.default_effort) ? { defaultEffort: reasoning.default_effort } : {})
  }]
}

export async function openRouterModels(signal?: AbortSignal, refresh = false): Promise<OpenRouterModel[]> {
  if (!refresh && modelCache && modelCache.expiresAt > Date.now()) return modelCache.models
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const response = await fetch(`${BASE_URL}/models?supported_parameters=tools`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) throw new OpenRouterError(`Could not load OpenRouter models (HTTP ${response.status}).`, response.status)
  const { data } = object(await response.json())
  const models = Array.isArray(data) ? data.flatMap(parseModel) : []
  if (!models.length) throw new Error('OpenRouter returned no models that support tools.')
  modelCache = { expiresAt: Date.now() + MODELS_TTL_MS, models }
  return models
}

export async function listOpenRouterModels(workspace: WorkspaceExecutionContext, signal?: AbortSignal): Promise<Omit<ProviderModelList, 'agentId'>> {
  await readOpenRouterKey(workspace)
  const models = await openRouterModels(signal, true)
  return {
    models: models.map((model) => model.id),
    displayByModel: Object.fromEntries(models.map((model) => [model.id, { name: model.name, resolvedModel: model.id }])),
    reasoningByModel: Object.fromEntries(models.map((model) => [model.id, {
      options: model.efforts.map((id) => ({ id, level: id === 'minimal' ? 'fast' : id })),
      ...(model.defaultEffort ? { default: model.defaultEffort } : {})
    }])),
    capabilitiesByModel: Object.fromEntries(models.map((model) => [model.id, { imageInput: model.imageInput }]))
  }
}

function responseError(value: unknown, status: number | undefined, headers: Record<string, string> = {}): OpenRouterError {
  const error = object(object(value).error)
  const code = typeof error.code === 'number' ? error.code : status
  const raw = object(error.metadata).raw
  const detail = typeof raw === 'string' && raw.trim() ? ` ${raw.trim().slice(0, 500)}` : ''
  const message = typeof error.message === 'string' && error.message ? error.message : 'The request failed'
  return new OpenRouterError(`OpenRouter: ${message}${detail}${code ? ` (${code})` : ''}`, code, headers)
}

export async function* streamChat(apiKey: string, body: JsonObject, signal: AbortSignal, onAccepted?: () => void): AsyncGenerator<JsonObject> {
  const idle = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const touch = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), STREAM_IDLE_TIMEOUT_MS)
  }
  touch()
  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal: AbortSignal.any([signal, idle.signal])
    })
    if (!response.ok || !response.body) {
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => { headers[name] = value })
      throw responseError(await response.json().catch(() => undefined), response.status, headers)
    }
    onAccepted?.()
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      touch()
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        if (!data) continue
        const event = object(JSON.parse(data))
        if (event.error) throw responseError(event, undefined)
        yield event
      }
    }
    throw new OpenRouterError('OpenRouter stream disconnected before completion.')
  } catch (failure) {
    if (signal.aborted || failure instanceof OpenRouterError) throw failure
    if (idle.signal.aborted) throw new OpenRouterError('OpenRouter stream disconnected: no data for 3 minutes.')
    if (failure instanceof SyntaxError) throw new OpenRouterError('OpenRouter sent a malformed stream event.')
    const cause = failure instanceof Error && failure.cause instanceof Error ? failure.cause.message : failure instanceof Error ? failure.message : String(failure)
    throw new OpenRouterError(`OpenRouter stream disconnected: ${cause}`)
  } finally {
    clearTimeout(timer)
  }
}

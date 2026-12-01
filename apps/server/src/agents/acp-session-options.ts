import type { SessionConfigOption } from '@agentclientprotocol/sdk'

export interface AcpSelectValue {
  value: string
  name: string
}

export interface AcpLegacyModels {
  current?: string
  available: AcpSelectValue[]
}

export const ACP_AUTH_REQUIRED_CODE = -32000

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

export function acpSelectValues(option: SessionConfigOption | undefined): AcpSelectValue[] {
  if (option?.type !== 'select') return []
  return option.options
    .flatMap((entry) => 'group' in entry ? entry.options : [entry])
    .map((entry) => ({ value: entry.value, name: entry.name }))
}

export function acpConfigOption(options: readonly SessionConfigOption[], category: string, ...ids: string[]): SessionConfigOption | undefined {
  return options.find((option) => option.category === category)
    ?? ids.map((id) => options.find((option) => option.id === id)).find((option) => option !== undefined)
}

export function acpLegacyModels(session: unknown): AcpLegacyModels | undefined {
  const models = record(record(session).models)
  if (!Array.isArray(models.availableModels)) return undefined
  const available = models.availableModels.flatMap((entry): AcpSelectValue[] => {
    const model = record(entry)
    if (typeof model.modelId !== 'string' || !model.modelId) return []
    return [{ value: model.modelId, name: typeof model.name === 'string' && model.name ? model.name : model.modelId }]
  })
  return { current: typeof models.currentModelId === 'string' ? models.currentModelId : undefined, available }
}

export function isAcpAuthenticationRequired(error: unknown): boolean {
  const fields = record(error)
  return fields.code === ACP_AUTH_REQUIRED_CODE || (typeof fields.message === 'string' && /authentication required/i.test(fields.message))
}

export const contextCharacters = {
  handoff: 18_000,
  sideChat: 8_000,
  sessionReply: 4_000,
  noticeReport: 4_000,
  taskReport: 1_600,
  orchestratorBriefing: 60_000,
  factoryHistory: 32_000,
  factorySummary: 8_000,
  factoryPlan: 24_000,
  olderSummary: 1_200,
  draftTask: 12_000,
  draftTitle: 256,
  draftBody: 8_000,
  commitSubject: 256,
  patch: 60_000,
  manifest: 12_000,
  generatedFile: 512
} as const

export const draftCommitLimit = 100

const OMITTED = ' […] '

export function clipMiddle(value: string, limit: number): string {
  if (value.length <= limit) return value
  const available = limit - OMITTED.length
  const headLength = Math.ceil(available * 0.6)
  const head = value.slice(0, headLength).replace(/\s+\S{0,30}$|[\uD800-\uDBFF]$/, '')
  const tail = value.slice(value.length - (available - headLength)).replace(/^\S{0,30}\s+|^[\uDC00-\uDFFF]/, '')
  return `${head}${OMITTED}${tail}`
}

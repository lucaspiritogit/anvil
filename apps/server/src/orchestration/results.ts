import {
  CREW_COMPLEXITIES, CREW_FINDING_SEVERITIES, CREW_PATTERNS, MAX_CREW_SUMMARY_LENGTH,
  type CrewComplexity, type CrewFinding, type CrewFindingSet, type CrewLanePlan, type CrewPattern, type CrewProposal, type CrewVerdict, type CrewVote
} from '@anvil/protocol/crews'
import { validateQuotes } from './verbatim'
import { validateBrief } from './briefs'

function text(value: unknown, field: string, max = 20_000): string {
  const result = typeof value === 'string' ? value.trim() : ''
  if (!result) throw new Error(`${field} must not be empty`)
  if (result.length > max) throw new Error(`${field} is longer than ${max} characters`)
  return result
}

function list(value: unknown, field: string): unknown[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${field} must be a list`)
  return value
}

export function parseFindings(value: unknown): CrewFinding[] {
  return list(value, 'findings').map((entry, index): CrewFinding => {
    if (!entry || typeof entry !== 'object') throw new Error(`Finding ${index + 1} must be an object`)
    const finding = entry as Record<string, unknown>
    if (!(CREW_FINDING_SEVERITIES as readonly unknown[]).includes(finding.severity)) throw new Error(`Finding ${index + 1} needs a severity of high, medium or low`)
    const body = typeof finding.body === 'string' ? finding.body.trim() : ''
    if (!body) throw new Error(`Finding ${index + 1} needs a body`)
    return {
      severity: finding.severity as CrewFinding['severity'], body,
      ...(typeof finding.file === 'string' && finding.file.trim() ? { file: finding.file.trim().replace(/\\/g, '/').replace(/^\.\//, '') } : {}),
      ...(typeof finding.line === 'number' && Number.isInteger(finding.line) && finding.line > 0 ? { line: finding.line } : {})
    }
  })
}

export function parseVerdict(args: Record<string, unknown>): CrewVerdict {
  if (args.verdict !== 'pass' && args.verdict !== 'fail') throw new Error('The verdict must be "pass" or "fail"')
  const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
  if (!summary) throw new Error('Summarize what you checked')
  const findings = parseFindings(args.findings)
  if (args.verdict === 'fail' && !findings.length) throw new Error('A failing verdict needs at least one finding')
  return { verdict: args.verdict, summary, findings }
}

export function parseFindingSet(args: Record<string, unknown>, lens: string): CrewFindingSet {
  return { lens, summary: text(args.summary, 'summary', 4_000), findings: parseFindings(args.findings) }
}

export interface TriageChoice {
  complexity: CrewComplexity
  pattern: CrewPattern
  reviewers: boolean
  reasons: string[]
  quotes: string[]
}

export function parseTriage(args: Record<string, unknown>, sources: string[]): TriageChoice {
  if (!(CREW_COMPLEXITIES as readonly unknown[]).includes(args.complexity)) throw new Error('complexity must be simple, medium, split or difficult')
  if (!(CREW_PATTERNS as readonly unknown[]).includes(args.pattern) || args.pattern === 'super-team') throw new Error('pattern must be single, builder-verifier, lanes, best-of-n or council')
  const reasons = list(args.reasons, 'reasons').map((reason, index) => text(reason, `Reason ${index + 1}`, 400))
  if (!reasons.length) throw new Error('Give at least one reason')
  return {
    complexity: args.complexity as CrewComplexity,
    pattern: args.pattern as CrewPattern,
    reviewers: args.reviewers === true,
    reasons: reasons.slice(0, 5),
    quotes: validateQuotes(list(args.quotes, 'quotes').map(String), sources)
  }
}

export interface RouteChoice {
  action: 'deliver' | 'start_builder' | 'answer' | 'start_crew'
  recipients: string[]
  reply?: string
  pipeline?: boolean
  reason: string
  brief?: string
}

export function parseRoute(args: Record<string, unknown>): RouteChoice {
  if (args.action !== 'deliver' && args.action !== 'start_builder' && args.action !== 'answer' && args.action !== 'start_crew') throw new Error('action must be start_crew, deliver, start_builder or answer')
  const recipients = [...new Set(list(args.recipients, 'recipients').map((entry) => String(entry).trim().toLowerCase()).filter(Boolean))]
  if (args.action === 'deliver' && !recipients.length) throw new Error('Name at least one recipient to deliver to')
  const handsOff = args.action === 'deliver' || args.action === 'start_builder'
  if (args.action === 'answer' && args.brief !== undefined) throw new Error('A brief is for the agents a request is handed to; leave it out with answer and put everything in reply')
  const brief = validateBrief(args.brief)
  if (handsOff && typeof args.pipeline !== 'boolean') throw new Error('Set pipeline: true when the message asks for a code change the crew should check again, false when it only asks for an errand such as opening a pull request, pushing or running a command')
  return {
    action: args.action,
    recipients,
    ...(args.action === 'answer' ? { reply: text(args.reply, 'reply') } : {}),
    ...(handsOff ? { pipeline: args.pipeline as boolean } : {}),
    reason: text(args.reason, 'reason', 300),
    ...(brief ? { brief } : {})
  }
}

function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

function overlaps(left: string, right: string): boolean {
  if (!left || !right) return true
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

export function parseLanePlan(args: Record<string, unknown>, sources: string[]): CrewLanePlan {
  const lanes = list(args.lanes, 'lanes').map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Lane ${index + 1} must be an object`)
    const lane = entry as Record<string, unknown>
    const name = text(lane.name, `Lane ${index + 1} name`, 40)
    const paths = [...new Set(list(lane.paths, `${name} paths`).map((path) => normalizePath(String(path))))]
    if (!paths.length || paths.some((path) => !path || path.startsWith('../') || path.startsWith('/') || /^[a-z]:/i.test(path))) throw new Error(`${name} needs repository-relative paths`)
    const summary = typeof lane.summary === 'string' ? lane.summary.trim() : ''
    if (summary.length > MAX_CREW_SUMMARY_LENGTH) throw new Error(`${name}'s summary is longer than ${MAX_CREW_SUMMARY_LENGTH} characters`)
    const brief = validateBrief(lane.brief, `${name}'s brief`)
    return { name, paths, quotes: validateQuotes(list(lane.quotes, `${name} quotes`).map(String), sources), summary, ...(brief ? { brief } : {}) }
  })
  if (!lanes.length) throw new Error('Define at least one lane')
  if (lanes.length > 6) throw new Error('Define at most six lanes')
  const names = new Set<string>()
  for (const lane of lanes) {
    if (names.has(lane.name.toLowerCase())) throw new Error(`Two lanes are called ${lane.name}`)
    names.add(lane.name.toLowerCase())
  }
  for (let left = 0; left < lanes.length; left++) {
    for (let right = left + 1; right < lanes.length; right++) {
      for (const a of lanes[left].paths) {
        const clash = lanes[right].paths.find((b) => overlaps(a, b))
        if (clash !== undefined) throw new Error(`Lanes ${lanes[left].name} and ${lanes[right].name} overlap at ${a} and ${clash}; paths must not overlap`)
      }
    }
  }
  return { lanes }
}

export function parseProposal(args: Record<string, unknown>): CrewProposal {
  return { title: text(args.title, 'title', 120), body: text(args.body, 'body', 40_000) }
}

export function parseVote(args: Record<string, unknown>, labels: string[]): CrewVote {
  const ranking = list(args.ranking, 'ranking').map((label) => String(label).trim().toUpperCase())
  const unknown = ranking.find((label) => !labels.includes(label))
  if (unknown) throw new Error(`Unknown proposal ${unknown}; rank ${labels.join(', ')}`)
  if (new Set(ranking).size !== ranking.length) throw new Error('Rank each proposal once')
  const missing = labels.filter((label) => !ranking.includes(label))
  if (missing.length) throw new Error(`Rank every proposal; missing ${missing.join(', ')}`)
  return { ranking, rationale: text(args.rationale, 'rationale', 4_000) }
}

/** Borda count: with n proposals, first place earns n-1 points and last earns 0. */
export function bordaTally(labels: string[], votes: CrewVote[]): { label: string; points: number }[] {
  const points = new Map(labels.map((label) => [label, 0]))
  for (const vote of votes) {
    vote.ranking.forEach((label, index) => points.set(label, (points.get(label) ?? 0) + (vote.ranking.length - 1 - index)))
  }
  return labels.map((label) => ({ label, points: points.get(label) ?? 0 }))
    .sort((a, b) => b.points - a.points || a.label.localeCompare(b.label))
}

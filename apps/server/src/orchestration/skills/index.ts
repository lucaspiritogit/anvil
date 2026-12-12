import { REVIEW_LENSES, type CrewRole, type ReviewLens } from '@anvil/protocol/crews'
import builder from './builder.md?raw'
import verifier from './verifier.md?raw'
import orchestrator from './orchestrator.md?raw'
import triage from './triage.md?raw'
import route from './route.md?raw'
import routeTriage from './route-triage.md?raw'
import patternGuide from './pattern-guide.md?raw'
import lane from './lane.md?raw'
import candidate from './candidate.md?raw'
import seat from './seat.md?raw'
import juror from './juror.md?raw'
import mergeRepair from './merge-repair.md?raw'
import reviewerCommon from './reviewers/_common.md?raw'
import security from './reviewers/security.md?raw'
import edgeCases from './reviewers/edge-cases.md?raw'
import simplicity from './reviewers/simplicity.md?raw'
import ux from './reviewers/ux.md?raw'
import tests from './reviewers/tests.md?raw'
import performance from './reviewers/performance.md?raw'

const ROLE_SKILLS: Record<CrewRole, string> = {
  orchestrator, builder, verifier, lane, candidate, seat, juror, reviewer: reviewerCommon
}

const LENS_SKILLS: Record<ReviewLens, string> = {
  security, 'edge-cases': edgeCases, simplicity, ux, tests, performance
}

/** Skills that are not tied to one role: triage and routing run as the orchestrator, merge repair as a builder. */
const TASK_SKILLS = {
  triage: `${triage.trim()}\n\n${patternGuide.trim()}`,
  route,
  'route-triage': `${route.trim()}\n\n${routeTriage.trim()}\n\n${patternGuide.trim()}`,
  'merge-repair': mergeRepair
} as const
export type CrewTaskSkill = keyof typeof TASK_SKILLS

export function isReviewLens(value: unknown): value is ReviewLens {
  return typeof value === 'string' && (REVIEW_LENSES as readonly string[]).includes(value)
}

/** Built-in instructions that ship with Anvil, for a role, a reviewer lens, or a one-off task. */
export const BUILDER_COMMITS = 'Work in small, reviewable steps and commit finished work with clear messages.'
export const BUILDER_LEAVES_UNCOMMITTED = 'Work in small, reviewable steps. You are in the user\'s own local checkout, not an isolated worktree: leave your changes uncommitted, and do not commit, stash, switch branches or push. Anvil delivers the uncommitted changes for review.'

export function crewSkill(role: CrewRole, options: { lens?: string; task?: CrewTaskSkill; local?: boolean } = {}): string {
  if (options.task) return TASK_SKILLS[options.task].trim()
  if (role === 'builder' && options.local) return builder.trim().replace(BUILDER_COMMITS, BUILDER_LEAVES_UNCOMMITTED)
  if (role === 'reviewer') {
    const lens = isReviewLens(options.lens) ? options.lens : 'edge-cases'
    return `${reviewerCommon.trim()}\n\n${LENS_SKILLS[lens].trim()}`
  }
  return ROLE_SKILLS[role].trim()
}

export function crewSkills(): { name: string; text: string }[] {
  return [
    { name: 'triage', text: TASK_SKILLS.triage.trim() },
    { name: 'route', text: TASK_SKILLS['route-triage'].trim() },
    ...Object.entries(ROLE_SKILLS).filter(([role]) => role !== 'reviewer').map(([name, text]) => ({ name, text: text.trim() })),
    { name: 'merge-repair', text: mergeRepair.trim() },
    ...REVIEW_LENSES.map((lens) => ({ name: `reviewer: ${lens}`, text: crewSkill('reviewer', { lens }) }))
  ]
}

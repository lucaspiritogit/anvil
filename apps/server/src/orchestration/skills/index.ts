import type { CrewRole } from '@anvil/protocol/crews'
import builder from './builder.md?raw'

const SKILLS: Partial<Record<CrewRole, string>> = { builder }

/** Built-in role instructions that ship with Anvil. */
export function crewSkill(role: CrewRole): string {
  const skill = SKILLS[role]
  if (!skill) throw new Error(`No built-in skill for the ${role} role yet`)
  return skill.trim()
}

export function crewSkills(): { role: CrewRole; text: string }[] {
  return Object.entries(SKILLS).map(([role, text]) => ({ role: role as CrewRole, text: text!.trim() }))
}

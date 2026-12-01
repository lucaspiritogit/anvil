export function healPartialHtml(html: string): string {
  let healed = html
  if (healed.lastIndexOf('<') > healed.lastIndexOf('>')) healed = healed.slice(0, healed.lastIndexOf('<'))
  const script = healed.toLowerCase().lastIndexOf('<script')
  if (script >= 0 && healed.toLowerCase().indexOf('</script', script) < 0) healed = healed.slice(0, script)
  const style = healed.toLowerCase().lastIndexOf('<style')
  if (style >= 0 && healed.toLowerCase().indexOf('</style', style) < 0) healed += '</style>'
  return healed
}

export function sharedSpan(before: string, after: string): { prefix: number; suffix: number } {
  const limit = Math.min(before.length, after.length)
  let prefix = 0
  while (prefix < limit && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  return { prefix, suffix }
}

export const REVEAL_TICK_MS = 80
const REVEAL_CHARS_PER_MS = 8
const REVEAL_MIN_MS = 2_500
const REVEAL_MAX_MS = 5_000

export interface RevealPlan {
  start: number
  steps: number[]
}

export function planReveal(before: string, after: string): RevealPlan | null {
  const { prefix, suffix } = sharedSpan(before, after)
  if (before.trim() && prefix + suffix >= after.length / 2) return null
  const remaining = after.length - prefix
  if (remaining <= 0) return null
  const duration = Math.min(REVEAL_MAX_MS, Math.max(REVEAL_MIN_MS, remaining / REVEAL_CHARS_PER_MS))
  const count = Math.max(1, Math.round(duration / REVEAL_TICK_MS))
  return { start: prefix, steps: Array.from({ length: count }, (_, index) => prefix + Math.ceil(remaining * (index + 1) / count)) }
}

const FILLERS = [
  'can you please', 'could you please', 'would you please', 'will you please',
  'i would like you to', "i'd like you to", 'i want you to', 'i need you to',
  'can you', 'could you', 'would you', 'will you',
  'help me', 'go ahead and', 'let us', "let's", 'lets',
  'please', 'pls', 'kindly'
].sort((left, right) => right.length - left.length)

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const FILLER_PREFIX = new RegExp(`^(?:${FILLERS.map(escapeRegExp).join('|')})(?=[\\s,;:!?.]|$)`, 'i')
const TRAILING_FILLER = /\s+(?:please|pls|thanks|thank you|cheers)\s*[.!?]*$/i
const LEADING_NOISE = /^[\s,;:–—-]+/

function stripFillers(value: string): string {
  let text = value
  for (let index = 0; index < 8; index += 1) {
    const next = text.replace(FILLER_PREFIX, '').replace(LEADING_NOISE, '').trim()
    if (next === text) break
    text = next
  }
  return text
}

function clip(text: string): string {
  if (text.length <= 72) return text
  const slice = text.slice(0, 69)
  const boundary = slice.replace(/\s+\S*$/, '').trimEnd()
  return `${boundary || slice}...`
}

export function titleFor(prompt: string): string {
  const line = prompt.replace(/\r\n?/g, '\n').split('\n').map((value) => value.trim()).find(Boolean) ?? ''
  const text = stripFillers(
    line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[>*]+\s*/, '')
      .replace(/^[-–—]\s+/, '')
  )
    .replace(TRAILING_FILLER, '')
    .replace(/`|\*\*/g, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[.,;:!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? clip(text) : 'Untitled task'
}

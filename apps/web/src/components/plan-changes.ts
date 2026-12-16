import { diffLines, diffWordsWithSpace } from 'diff'

export function planChanges(before: string, after: string) {
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 1000 })
  if (changes && changes.length <= 10) return changes
  const lines = diffLines(before, after, { maxEditLength: 500 })
  if (lines) return lines.map(part => ({ ...part, block: true }))
  return [
    { removed: true, added: false, value: before },
    { added: true, removed: false, value: after }
  ]
}

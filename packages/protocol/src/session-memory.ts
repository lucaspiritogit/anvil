export const memoryCategories = ['Goal', 'Decision', 'Constraint', 'Open question', 'Note'] as const
export interface MemoryEntry {
  category: typeof memoryCategories[number]
  source: 'User' | 'Agent suggestion' | 'User quote' | 'Saved text'
  pinned: boolean
  text: string
}

const prefix = 'ANVIL_MEMORY_V1\n'

export function memoryEntries(notes = ''): MemoryEntry[] {
  if (!notes) return []
  if (notes.startsWith(prefix)) {
    try {
      const entries = JSON.parse(notes.slice(prefix.length))
      if (Array.isArray(entries) && entries.every(item =>
        item && memoryCategories.includes(item.category) && typeof item.text === 'string' &&
        typeof item.pinned === 'boolean' && ['User', 'Agent suggestion', 'User quote', 'Saved text'].includes(item.source)
      )) return entries
    } catch {}
  }
  return [{ category: 'Note', source: 'Saved text', pinned: false, text: notes }]
}

export function serializeMemory(entries: MemoryEntry[]): string {
  if (!entries.length) return ''
  return prefix + JSON.stringify(entries)
}

export function formatMemory(notes = ''): string {
  if (!notes.startsWith(prefix)) return notes
  return memoryEntries(notes).sort((a, b) => Number(b.pinned) - Number(a.pinned))
    .map(entry => '[' + (entry.pinned ? 'Pinned · ' : '') + entry.category + ' · ' + entry.source + '] ' + entry.text)
    .join('\n\n')
}

export function appendQuote(notes: string, text: string): string {
  const entries = memoryEntries(notes)
  if (entries.some(entry => entry.text === text)) return notes
  if (!notes.startsWith(prefix) && !text.startsWith(prefix)) {
    if (!notes) return text
    return notes.endsWith('\n\n' + text) ? notes : notes + '\n\n' + text
  }
  return serializeMemory([...entries, { category: 'Note', source: 'User quote', text, pinned: false }])
}

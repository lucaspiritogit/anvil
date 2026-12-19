import { clipMiddle, contextCharacters } from './budget'

const generated = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|.*\.(?:min\.(?:js|css)|map|snap|generated\.\w+))"?$/i

function section(text: string) {
  const header = text.split('\n', 1)[0].trimEnd()
  const name = header.replace(/^diff --git .* "?b\//, '')
  const summaryOnly = generated.test(name) && text.length > contextCharacters.generatedFile
  return { text, name, summaryOnly }
}

function describe({ text, name, summaryOnly }: ReturnType<typeof section>): string {
  const changes = text.slice(Math.max(0, text.indexOf('\n@@')))
  let added = 0
  let removed = 0
  for (const line of changes.matchAll(/^[+-]/gm)) {
    if (line[0] === '+') added++
    else removed++
  }
  const binary = /^Binary files |^GIT binary patch$/m.test(text)
  return [clipMiddle(name, 256), binary ? 'binary' : `+${added} -${removed}`, summaryOnly ? '(generated content omitted)' : ''].join(' ').trimEnd()
}

export function patchContext(patch: string): { patch: string; patchTruncated: boolean } {
  const limit = contextCharacters.patch
  if (!patch.startsWith('diff --git ')) return { patch: clipMiddle(patch, limit), patchTruncated: patch.length > limit }
  const files = patch.split(/(?=^diff --git )/m).map(section)
  if (patch.length <= limit && !files.some(file => file.summaryOnly)) return { patch, patchTruncated: false }

  const manifest = clipMiddle(files.map(describe).join('\n'), contextCharacters.manifest)
  const summary = `Changed files (${files.length}). Patch excerpts follow.\n${manifest}\n\n`
  const included = files.filter(file => !file.summaryOnly).sort((a, b) => a.text.length - b.text.length)
  let remaining = limit - summary.length
  const excerpts: string[] = []
  for (const [index, file] of included.entries()) {
    const available = Math.floor(remaining / (included.length - index)) - 1
    const size = Math.min(remaining - 1, Math.max(256, available))
    if (size < 64) break
    const excerpt = clipMiddle(file.text, size)
    excerpts.push(excerpt)
    remaining -= excerpt.length + 1
  }
  return { patch: summary + excerpts.join('\n'), patchTruncated: true }
}

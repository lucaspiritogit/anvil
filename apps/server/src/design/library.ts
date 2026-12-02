import { DESIGN_STAMP_ATTRIBUTE, DESIGN_TOKEN_TYPES, type DesignComponentSummary, type DesignToken, type DesignTokens } from '@anvil/protocol/design'

export const NAME = /^[a-z][a-z0-9-]{0,63}$/
const ALIAS = /^\{([a-z][a-z0-9-]{0,63})\}$/
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g
const INNERMOST_USE = /<anvil-use\b([^>]*?)(?:\/>|>((?:(?!<anvil-use\b)[\s\S])*?)<\/anvil-use>)/i
const MAX_EXPANSIONS = 200
const RAW_TEXT = new Set(['textarea', 'title', 'style', 'script', 'option', 'select', 'xmp', 'iframe', 'noscript', 'noembed'])

export interface DesignComponent extends DesignComponentSummary {
  markup: string
  style: string
  source: string
}

export interface Library {
  tokens: DesignTokens
  components: Map<string, DesignComponent>
}

export const emptyTokens = (): DesignTokens => ({ tokens: {}, themes: {} })

function validValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) throw new Error(`${label} must be a non-empty string up to 500 characters`)
  if (!ALIAS.test(value.trim()) && /[;{}<>]/.test(value)) throw new Error(`${label} cannot contain ; { } < or > (use {token-name} for an alias)`)
  return value.trim()
}

export function parseTokens(value: unknown): DesignTokens {
  const raw = value as Partial<DesignTokens> | null
  const result = emptyTokens()
  if (!raw || typeof raw !== 'object') return result
  for (const [name, token] of Object.entries(raw.tokens ?? {})) {
    if (!NAME.test(name) || !token || !DESIGN_TOKEN_TYPES.includes(token.type)) continue
    try {
      result.tokens[name] = { type: token.type, value: validValue(token.value, name), ...(typeof token.description === 'string' && token.description ? { description: token.description } : {}) }
    } catch { /* Invalid hand-written tokens are skipped. */ }
  }
  for (const [theme, values] of Object.entries(raw.themes ?? {})) {
    if (!NAME.test(theme) || !values || typeof values !== 'object') continue
    const entries = Object.entries(values).filter(([name, themed]) => {
      try { return name in result.tokens && validValue(themed, name) } catch { return false }
    }).map(([name, themed]) => [name, (themed as string).trim()])
    if (entries.length) result.themes[theme] = Object.fromEntries(entries)
  }
  return result
}

export function mergeTokens(current: DesignTokens, changes: { tokens?: unknown; themes?: unknown }): DesignTokens {
  const next: DesignTokens = { tokens: { ...current.tokens }, themes: Object.fromEntries(Object.entries(current.themes).map(([theme, values]) => [theme, { ...values }])) }
  if (changes.tokens !== undefined) {
    if (!changes.tokens || typeof changes.tokens !== 'object' || Array.isArray(changes.tokens)) throw new Error('tokens must be an object of token names')
    for (const [name, token] of Object.entries(changes.tokens)) {
      if (!NAME.test(name)) throw new Error(`Token name ${JSON.stringify(name)} must be lowercase words joined by dashes, like color-primary`)
      if (token === null) {
        delete next.tokens[name]
        for (const values of Object.values(next.themes)) delete values[name]
        continue
      }
      const entry = token as Partial<DesignToken>
      if (!DESIGN_TOKEN_TYPES.includes(entry.type as DesignToken['type'])) throw new Error(`${name}.type must be one of ${DESIGN_TOKEN_TYPES.join(', ')}`)
      if (entry.description !== undefined && typeof entry.description !== 'string') throw new Error(`${name}.description must be a string`)
      next.tokens[name] = { type: entry.type!, value: validValue(entry.value, name), ...(entry.description ? { description: entry.description } : {}) }
    }
  }
  if (changes.themes !== undefined) {
    if (!changes.themes || typeof changes.themes !== 'object' || Array.isArray(changes.themes)) throw new Error('themes must be an object of theme names')
    for (const [theme, values] of Object.entries(changes.themes)) {
      if (!NAME.test(theme)) throw new Error(`Theme name ${JSON.stringify(theme)} must be lowercase words joined by dashes`)
      if (values === null) {
        delete next.themes[theme]
        continue
      }
      if (typeof values !== 'object' || Array.isArray(values)) throw new Error(`themes.${theme} must map token names to values`)
      const themed = next.themes[theme] ?? {}
      for (const [name, value] of Object.entries(values)) {
        if (!(name in next.tokens)) throw new Error(`themes.${theme}.${name} overrides a token that does not exist`)
        if (value === null) delete themed[name]
        else themed[name] = validValue(value, `themes.${theme}.${name}`)
      }
      if (Object.keys(themed).length) next.themes[theme] = themed
      else delete next.themes[theme]
    }
  }
  for (const [name, token] of Object.entries(next.tokens)) {
    const alias = ALIAS.exec(token.value)?.[1]
    if (alias && !(alias in next.tokens)) throw new Error(`${name} aliases ${alias}, which does not exist`)
  }
  return next
}

const cssValue = (value: string): string => {
  const alias = ALIAS.exec(value)?.[1]
  return alias ? `var(--${alias})` : value
}

function usedTokens(tokens: DesignTokens, text: string): Set<string> {
  const used = new Set<string>()
  const pending = [...text.matchAll(/var\(\s*--([a-z][a-z0-9-]*)/g)].map((match) => match[1])
  while (pending.length) {
    const name = pending.pop()!
    if (used.has(name) || !(name in tokens.tokens)) continue
    used.add(name)
    for (const value of [tokens.tokens[name].value, ...Object.values(tokens.themes).map((theme) => theme[name]).filter(Boolean)]) {
      const alias = ALIAS.exec(value)?.[1]
      if (alias) pending.push(alias)
    }
  }
  return used
}

export function tokensCss(tokens: DesignTokens, names: Iterable<string> = Object.keys(tokens.tokens), selector = ':root'): string {
  const list = [...names].filter((name) => name in tokens.tokens).sort()
  if (!list.length) return ''
  const blocks = [`${selector} {\n${list.map((name) => `  --${name}: ${cssValue(tokens.tokens[name].value)};`).join('\n')}\n}`]
  for (const [theme, values] of Object.entries(tokens.themes)) {
    const themed = list.filter((name) => name in values)
    if (themed.length) blocks.push(`[data-theme="${theme}"] {\n${themed.map((name) => `  --${name}: ${cssValue(values[name])};`).join('\n')}\n}`)
  }
  return blocks.join('\n')
}

export function exportTokens(tokens: DesignTokens, format: 'json' | 'css' | 'tailwind' | 'markdown'): unknown {
  if (format === 'json') return tokens
  if (format === 'css') return tokensCss(tokens)
  if (format === 'tailwind') return tokensCss(tokens, undefined, '@theme')
  const rows = Object.entries(tokens.tokens).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, token]) => `| \`--${name}\` | ${token.type} | \`${token.value}\` | ${Object.entries(tokens.themes).filter(([, values]) => name in values).map(([theme, values]) => `${theme}: \`${values[name]}\``).join(', ')} | ${token.description ?? ''} |`)
  return ['| Token | Type | Value | Themes | Description |', '| --- | --- | --- | --- | --- |', ...rows].join('\n')
}

export function parseComponent(name: string, source: string): DesignComponent {
  const style = [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1].trim()).join('\n')
  const description = /^\s*<!--([\s\S]*?)-->/.exec(source)?.[1].trim() ?? ''
  const markup = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/^\s*<!--[\s\S]*?-->/, '').trim()
  const slots = [...new Set([...markup.matchAll(/<slot\b([^>]*)>/gi)].map((match) => attributes(match[1]).get('name') ?? 'default'))]
  return { name, description, slots, markup, style, source }
}

function attributes(text: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const match of text.matchAll(ATTRIBUTE)) {
    const value = match[2] ?? ''
    result.set(match[1].toLowerCase(), /^["']/.test(value) ? value.slice(1, -1) : value)
  }
  return result
}

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

function withRootAttributes(markup: string, extra: Map<string, string>): string {
  const root = /^(\s*<)([a-zA-Z][\w-]*)([^>]*?)(\/?>)/.exec(markup)
  if (!root) return markup
  const merged = attributes(root[3])
  for (const [name, value] of extra) {
    merged.set(name, name === 'class' && merged.get('class') ? `${merged.get('class')} ${value}` : value)
  }
  const rendered = [...merged].map(([name, value]) => value === '' && name !== 'class' ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`).join('')
  return `${root[1]}${root[2]}${rendered}${root[4]}${markup.slice(root[0].length)}`
}

function inTextContext(markup: string, offset: number): boolean {
  const open = markup.lastIndexOf('<', offset - 1)
  if (open < 0) return true
  const close = markup.indexOf('>', open)
  if (close < 0 || close >= offset) return false
  const tag = /^<([a-zA-Z][\w-]*)/.exec(markup.slice(open))?.[1].toLowerCase()
  return !tag || !RAW_TEXT.has(tag)
}

export function expandInstances(html: string, components: Map<string, DesignComponent>): { html: string; used: Set<string> } {
  const used = new Set<string>()
  let result = html
  for (let count = 0; count < MAX_EXPANSIONS; count++) {
    const match = INNERMOST_USE.exec(result)
    if (!match) break
    const props = attributes(match[1])
    const name = props.get('component') ?? ''
    props.delete('component')
    const component = components.get(name)
    let replacement: string
    if (!component) {
      replacement = `<div data-anvil-missing-component="${escapeAttribute(name)}" style="outline:1px dashed #dc2626;padding:8px;font:12px monospace;color:#dc2626">missing component: ${escapeAttribute(name || '(none)')}</div>`
    } else {
      used.add(name)
      const content = match[2] ?? ''
      const slots = new Map<string, string>()
      const rest = content.replace(/<template\b([^>]*)>([\s\S]*?)<\/template>/gi, (whole, attrs: string, body: string) => {
        const slot = attributes(attrs).get('slot')
        if (!slot) return whole
        slots.set(slot, body)
        return ''
      }).trim()
      if (rest) slots.set('default', rest)
      const editable = props.has(DESIGN_STAMP_ATTRIBUTE)
      const filled = component.markup.replace(/<slot\b([^>]*)>([\s\S]*?)<\/slot>/gi, (_whole, attrs: string, fallback: string, offset: number) => {
        const slot = attributes(attrs).get('name') ?? 'default'
        const value = slots.get(slot)
        if (value === undefined) return fallback
        return editable && value.trim() && !value.includes('<') && inTextContext(component.markup, offset) ? `<!--anvil-slot:${slot}-->${value}<!--/anvil-slot-->` : value
      })
      props.set('data-anvil-component', name)
      replacement = withRootAttributes(filled, props)
    }
    result = result.slice(0, match.index) + replacement + result.slice(match.index + match[0].length)
  }
  return { html: result, used }
}

export function composeFrame(html: string, library: Library): string {
  if (!html.trim()) return html
  const { html: expanded, used } = expandInstances(html, library.components)
  const componentStyle = [...used].map((name) => library.components.get(name)!.style).filter(Boolean).join('\n')
  const tokens = tokensCss(library.tokens, usedTokens(library.tokens, expanded + componentStyle))
  if (!tokens && !componentStyle) return expanded
  const injected = [tokens && `<style data-anvil-tokens>\n${tokens}\n</style>`, componentStyle && `<style data-anvil-components>\n${componentStyle}\n</style>`].filter(Boolean).join('')
  const head = /<head\b[^>]*>/i.exec(expanded)
  if (head) return expanded.slice(0, head.index + head[0].length) + injected + expanded.slice(head.index + head[0].length)
  const document = /<html\b[^>]*>/i.exec(expanded)
  if (document) return expanded.slice(0, document.index + document[0].length) + `<head>${injected}</head>` + expanded.slice(document.index + document[0].length)
  const doctype = /^\s*<!doctype[^>]*>/i.exec(expanded)
  return doctype ? doctype[0] + injected + expanded.slice(doctype[0].length) : injected + expanded
}

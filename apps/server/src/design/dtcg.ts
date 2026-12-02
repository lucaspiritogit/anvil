import type { DesignToken, DesignTokens, DesignTokenType } from '@anvil/protocol/design'
import { emptyTokens, NAME, parseTokens } from './library'

const EXTENSION = 'dev.anvil'
const ALIAS = /\{([^{}]+)\}/g

const TO_DTCG: Record<DesignTokenType, string | undefined> = {
  color: 'color',
  font: 'fontFamily',
  'font-size': 'dimension',
  'font-weight': 'fontWeight',
  'line-height': 'number',
  'letter-spacing': 'dimension',
  spacing: 'dimension',
  size: 'dimension',
  radius: 'dimension',
  shadow: 'shadow',
  duration: 'duration',
  other: undefined
}

const FROM_DTCG: Record<string, DesignTokenType> = {
  color: 'color',
  fontFamily: 'font',
  fontWeight: 'font-weight',
  dimension: 'size',
  number: 'other',
  shadow: 'shadow',
  duration: 'duration'
}

type DtcgNode = Record<string, unknown>

const isObject = (value: unknown): value is DtcgNode => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function dtcgToken(token: Pick<DesignToken, 'type' | 'description'>, value: string): DtcgNode {
  const type = TO_DTCG[token.type]
  return {
    ...(type ? { $type: type } : {}),
    $value: value,
    ...(token.description ? { $description: token.description } : {}),
    $extensions: { [EXTENSION]: { type: token.type } }
  }
}

export function tokensToDtcg(tokens: DesignTokens): DtcgNode {
  const root: DtcgNode = {}
  for (const [name, token] of Object.entries(tokens.tokens)) root[name] = dtcgToken(token, token.value)
  const themes = Object.entries(tokens.themes)
  if (themes.length) {
    const group = 'themes' in tokens.tokens ? 'anvil-themes' : 'themes'
    root[group] = Object.fromEntries(themes.map(([theme, values]) => [theme, Object.fromEntries(
      Object.entries(values).filter(([name]) => name in tokens.tokens).map(([name, value]) => [name, dtcgToken(tokens.tokens[name], value)])
    )]))
  }
  return root
}

const tokenName = (path: string[]): string =>
  path.join('-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 64)

function stringValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value.replace(ALIAS, (_match, path: string) => `{${tokenName(path.split('.'))}}`)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (Array.isArray(value)) {
    const parts = value.map(stringValue)
    return parts.every((part) => part !== undefined) && parts.length ? parts.join(', ') : undefined
  }
  if (!isObject(value)) return undefined
  if (typeof value.hex === 'string') return value.hex
  if ('value' in value && typeof value.unit === 'string') return `${stringValue(value.value) ?? ''}${value.unit}`
  if ('offsetX' in value || 'offsetY' in value) {
    const parts = [value.inset === true ? 'inset' : undefined, ...['offsetX', 'offsetY', 'blur', 'spread', 'color'].map((key) => stringValue(value[key]))]
    return parts.filter(Boolean).join(' ')
  }
  return undefined
}

function anvilType(node: DtcgNode, inherited: string | undefined): DesignTokenType {
  const extension = isObject(node.$extensions) && isObject(node.$extensions[EXTENSION]) ? node.$extensions[EXTENSION].type : undefined
  if (typeof extension === 'string' && extension in TO_DTCG) return extension as DesignTokenType
  const type = typeof node.$type === 'string' ? node.$type : inherited
  return (type && FROM_DTCG[type]) || 'other'
}

function collect(node: DtcgNode, path: string[], inherited: string | undefined, into: Record<string, DesignToken>, skip?: Set<string>): void {
  const type = typeof node.$type === 'string' ? node.$type : inherited
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$') || !isObject(child) || (skip?.has(key) && !('$value' in child))) continue
    if (!('$value' in child)) {
      collect(child, [...path, key], type, into)
      continue
    }
    const name = tokenName([...path, key])
    const value = stringValue(child.$value)
    if (!NAME.test(name) || value === undefined) continue
    into[name] = { type: anvilType(child, type), value, ...(typeof child.$description === 'string' && child.$description ? { description: child.$description } : {}) }
  }
}

export function dtcgToTokens(value: unknown): DesignTokens {
  if (!isObject(value)) return emptyTokens()
  const groups = ['themes', 'anvil-themes'].filter((key) => isObject(value[key]) && !('$value' in (value[key] as DtcgNode)))
  const tokens: Record<string, DesignToken> = {}
  collect(value, [], undefined, tokens, new Set(groups))
  const themes: Record<string, Record<string, string>> = {}
  for (const group of groups) {
    for (const [theme, values] of Object.entries(value[group] as DtcgNode)) {
      if (!isObject(values)) continue
      const themed: Record<string, DesignToken> = {}
      collect(values, [], undefined, themed)
      themes[tokenName([theme])] = Object.fromEntries(Object.entries(themed).map(([name, token]) => [name, token.value]))
    }
  }
  return parseTokens({ tokens, themes })
}

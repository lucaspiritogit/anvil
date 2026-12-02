import type { JSX, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DesignEditAttribute, DesignFrame, DesignFramePatch, DesignSelection, DesignToken, DesignTokenType } from '@anvil/protocol/design'
import { useStore } from '../../state/store'
import { cn } from '../../ui'
import type { FrameInspect } from './DesignFrameView'
import { MIN_FRAME_SIZE } from './frame-geometry'

type Styles = Record<string, string | null>
interface Numeric { step: number; unit: string; min?: number; max?: number }
interface StyleField {
  property: string
  label: string
  group: 'Layout' | 'Type' | 'Fill'
  numeric?: Numeric
  tokens?: DesignTokenType[]
  options?: string[]
  color?: boolean
  container?: boolean
  parts?: string[]
}

const sides = (prefix: string): string[] => ['top', 'right', 'bottom', 'left'].map((side) => `${prefix}-${side}`)
const PIXELS: Numeric = { step: 1, unit: 'px', min: 0 }
const STYLE_FIELDS: StyleField[] = [
  { property: 'width', label: 'W', group: 'Layout', numeric: PIXELS, tokens: ['size', 'spacing'] },
  { property: 'height', label: 'H', group: 'Layout', numeric: PIXELS, tokens: ['size', 'spacing'] },
  { property: 'padding', label: 'Padding', group: 'Layout', numeric: PIXELS, tokens: ['spacing'], parts: sides('padding') },
  { property: 'margin', label: 'Margin', group: 'Layout', numeric: { step: 1, unit: 'px' }, tokens: ['spacing'], parts: sides('margin') },
  { property: 'gap', label: 'Gap', group: 'Layout', numeric: PIXELS, tokens: ['spacing'], parts: ['row-gap', 'column-gap'], container: true },
  { property: 'font-size', label: 'Size', group: 'Type', numeric: { step: 1, unit: 'px', min: 1 }, tokens: ['font-size'] },
  { property: 'font-weight', label: 'Weight', group: 'Type', numeric: { step: 100, unit: '', min: 100, max: 900 }, tokens: ['font-weight'] },
  { property: 'line-height', label: 'Line', group: 'Type', numeric: { step: 0.1, unit: '', min: 0 }, tokens: ['line-height'] },
  { property: 'text-align', label: 'Align', group: 'Type', options: ['start', 'left', 'center', 'right', 'justify', 'end'] },
  { property: 'color', label: 'Color', group: 'Type', color: true, tokens: ['color'] },
  { property: 'background-color', label: 'Fill', group: 'Fill', color: true, tokens: ['color'] },
  {
    property: 'border-radius', label: 'Radius', group: 'Fill', numeric: PIXELS, tokens: ['radius'],
    parts: ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map((corner) => `border-${corner}-radius`)
  },
  { property: 'opacity', label: 'Opacity', group: 'Fill', numeric: { step: 0.05, unit: '', min: 0, max: 1 } }
]
const GROUPS = ['Layout', 'Type', 'Fill'] as const
const WHOLE: Numeric = { step: 1, unit: '' }
const INPUT = 'h-6 min-w-0 flex-1 border border-line bg-void px-1.5 font-mono text-[11px] text-fg outline-none focus:border-accent disabled:text-faint'
const SMALL = 'grid size-6 shrink-0 place-items-center text-faint hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-accent'

function stepValue(value: string, steps: number, numeric: Numeric): string | null {
  const match = /^(-?\d*\.?\d+)([a-z%]*)$/i.exec(value.trim())
  if (!match) return null
  const unit = match[2]
  const step = unit && !numeric.unit ? 1 : numeric.step
  const next = Math.min(numeric.max ?? Infinity, Math.max(numeric.min ?? -Infinity, Number(match[1]) + steps * step))
  return `${Number(next.toFixed(3))}${unit}`
}

const withUnit = (value: string, numeric: Numeric | undefined): string => {
  const text = value.trim()
  return numeric?.unit && /^-?\d*\.?\d+$/.test(text) && Number(text) !== 0 ? `${text}${numeric.unit}` : text
}

function toHex(color: string): string {
  const match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color)
  if (!match) return /^#[0-9a-f]{6}$/i.test(color) ? color : '#000000'
  return `#${match.slice(1, 4).map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('')}`
}

function Field({ label, name, value, disabled, numeric, origin, swatch, tokens, token, list, onCommit, onPreview, onReset }: {
  label: string
  name: string
  value: string
  disabled: boolean
  numeric?: Numeric
  origin?: 'inline' | 'stylesheet'
  swatch?: string
  tokens?: string[]
  token?: string
  list?: string
  onCommit: (value: string) => boolean
  onPreview?: (value: string | null) => void
  onReset?: () => void
}): JSX.Element {
  const [draft, setDraftState] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const current = useRef<string | null>(null)
  const previewing = useRef(false)
  const scrub = useRef<{ x: number; base: string; moved: boolean } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const shown = draft ?? sent ?? value
  const scrubbable = Boolean(numeric) && !disabled && stepValue(shown, 0, numeric!) !== null

  useEffect(() => { setSent(null) }, [value])
  useEffect(() => {
    if (sent === null) return
    const timer = setTimeout(() => setSent(null), 1_500)
    return () => clearTimeout(timer)
  }, [sent])

  const setDraft = (next: string | null): void => {
    current.current = next
    setDraftState(next)
  }
  const change = (next: string): void => {
    setDraft(next)
    if (!onPreview) return
    previewing.current = true
    onPreview(withUnit(next, numeric) || null)
  }
  const finish = (save: boolean): void => {
    const text = save && current.current !== null ? withUnit(current.current, numeric) : null
    const live = previewing.current
    setDraft(null)
    previewing.current = false
    if (text !== null && text === '' && origin === 'inline' && onReset) onReset()
    else if (text && text !== value && onCommit(text)) setSent(text)
    else if (live) onPreview?.(null)
  }
  const finishRef = useRef(finish)
  finishRef.current = finish

  useEffect(() => {
    const element = picker.current
    if (!element) return
    const commit = (): void => finishRef.current(true)
    element.addEventListener('change', commit)
    return () => element.removeEventListener('change', commit)
  }, [swatch === undefined])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      finish(false)
      event.currentTarget.blur()
    } else if (numeric && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const next = stepValue(shown, (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1), numeric)
      if (next !== null) change(next)
    }
  }
  const scrubbing = scrubbable ? {
    onPointerDown: (event: ReactPointerEvent<HTMLSpanElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      scrub.current = { x: event.clientX, base: shown, moved: false }
    },
    onPointerMove: (event: ReactPointerEvent<HTMLSpanElement>): void => {
      const start = scrub.current
      if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
      const steps = Math.round((event.clientX - start.x) / 4)
      if (!steps && !start.moved) return
      start.moved = true
      const next = stepValue(start.base, steps * (event.shiftKey ? 10 : 1), numeric!)
      if (next !== null) change(next)
    },
    onPointerUp: (event: ReactPointerEvent<HTMLSpanElement>): void => {
      const start = scrub.current
      scrub.current = null
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      if (start?.moved) finish(true)
    },
    onPointerCancel: (): void => {
      scrub.current = null
      finish(false)
    }
  } : {}

  return (
    <div className="flex h-7 items-center gap-1 pr-1.5 pl-4" data-field={name} data-origin={origin}>
      <span {...scrubbing} data-scrub={scrubbable ? '' : undefined}
        title={origin === 'inline' ? 'Set on this element' : origin === 'stylesheet' ? 'From the stylesheet' : undefined}
        className={cn('w-14 shrink-0 truncate font-mono text-[11px] select-none', origin === 'inline' ? 'text-accent' : 'text-dim', scrubbable && 'cursor-ew-resize touch-none')}>{label}</span>
      {swatch !== undefined && <input ref={picker} type="color" aria-label={`${label} picker`} disabled={disabled} value={toHex(swatch)}
        className="size-5 shrink-0 cursor-pointer border border-line bg-transparent p-0 disabled:cursor-default" onChange={(event) => change(event.target.value)} />}
      <input aria-label={label} value={shown} disabled={disabled} list={list} spellCheck={false} autoComplete="off" className={INPUT}
        onChange={(event) => change(event.target.value)} onKeyDown={onKeyDown} onBlur={() => { if (current.current !== null) finish(true) }} />
      {tokens && tokens.length > 0 && <select aria-label={`${label} token`} title="Use a design token" disabled={disabled} value={token && tokens.includes(token) ? token : ''}
        className={cn('h-6 w-5 shrink-0 border border-line bg-void font-mono text-[11px] outline-none focus:border-accent', token ? 'text-accent' : 'text-dim')}
        onChange={(event) => {
          if (!event.target.value) return
          setDraft(null)
          const next = `var(--${event.target.value})`
          if (next !== value && onCommit(next)) setSent(next)
        }}>
        <option value="">token</option>
        {tokens.map((entry) => <option key={entry} value={entry}>--{entry}</option>)}
      </select>}
      {onReset && origin === 'inline' && !disabled && <button type="button" className={SMALL} aria-label={`Reset ${label}`} title="Reset to the stylesheet value"
        onClick={() => { setDraft(null); onReset() }}>↺</button>}
    </div>
  )
}

function Group({ label }: { label: string }): JSX.Element {
  return <h3 className="px-4 pt-2 pb-0.5 font-mono text-[10px] tracking-[0.12em] text-faint uppercase">{label}</h3>
}

export function DesignInspector({ frame, frameReason, frameLocked, element, elementReason, inspect, onFrame, onStyle, onPreview, onAttribute }: {
  frame: DesignFrame | null
  frameReason: string | null
  frameLocked: boolean
  element: DesignSelection | null
  elementReason: string | null
  inspect: FrameInspect | null
  onFrame: (patch: DesignFramePatch) => void
  onStyle: (styles: Styles) => void
  onPreview: (styles: Styles | null) => void
  onAttribute: (name: DesignEditAttribute, value: string | null) => void
}): JSX.Element | null {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const designId = useStore((state) => state.activeDesignId)
  const html = useStore((state) => state.designHtml)
  const [tokens, setTokens] = useState<Record<string, DesignToken>>({})
  const isImage = element?.tag === 'img'

  useEffect(() => {
    setTokens({})
    if (!workspaceId || !designId) return
    let current = true
    const load = (): void => {
      window.anvil.designs.library(workspaceId, designId).then((library) => { if (current) setTokens(library.tokens.tokens) }, () => {})
    }
    load()
    const off = window.anvil.designs.onChanged((change) => {
      if (change.designId === designId && (!change.paths.length || change.paths.includes('tokens.json'))) load()
    })
    return () => {
      current = false
      off()
    }
  }, [workspaceId, designId])

  const images = useMemo(() => {
    if (!isImage) return []
    const found = new Set<string>()
    for (const source of Object.values(html)) {
      for (const match of source.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
        const value = match[1] ?? match[2] ?? ''
        if (value && !/^data:/i.test(value)) found.add(value)
      }
    }
    return [...found].sort()
  }, [html, isImage])

  if (element) {
    const disabled = elementReason !== null
    const fields = inspect ? STYLE_FIELDS.filter((field) => !field.container || inspect.container) : []
    const attributes: Array<{ name: DesignEditAttribute; label: string }> = !inspect || element.component ? [] : [
      ...(isImage ? [{ name: 'src' as const, label: 'Source' }, { name: 'alt' as const, label: 'Alt' }] : []),
      ...(element.tag === 'a' || element.tag === 'area' ? [{ name: 'href' as const, label: 'Link' }] : [])
    ]
    return (
      <section aria-label="Properties" className="pb-2">
        <header className="flex h-8 items-center justify-between gap-2 pr-2 pl-4">
          <span className="text-[11px] text-faint">Properties</span>
          <span className="truncate font-mono text-[11px] text-dim">{element.component ?? element.tag} · {element.frameName}</span>
        </header>
        {elementReason && <p role="note" className="px-4 pb-1 text-xs text-dim">{elementReason}</p>}
        {inspect && <div key={`${element.frameId}:${inspect.source}`}>
          {attributes.length > 0 && <>
            <Group label={isImage ? 'Image' : 'Link'} />
            {attributes.map(({ name, label }) => (
              <Field key={name} name={name} label={label} value={inspect.attributes[name] ?? ''} disabled={disabled} list={name === 'src' ? 'design-inspector-images' : undefined}
                onCommit={(value) => { onAttribute(name, value); return true }} />
            ))}
            {isImage && <datalist id="design-inspector-images">{images.map((image) => <option key={image} value={image} />)}</datalist>}
          </>}
          {GROUPS.map((group) => {
            const members = fields.filter((field) => field.group === group)
            return members.length > 0 && <div key={group}>
              <Group label={group} />
              {members.map((field) => {
                const style = inspect.styles[field.property] ?? { value: '', inline: '' }
                const inline = style.inline !== ''
                const reset = (): void => onStyle(Object.fromEntries([field.property, ...(field.parts ?? [])].map((name) => [name, null])))
                if (field.options) {
                  const options = field.options.includes(style.value) ? field.options : [style.value, ...field.options]
                  return (
                    <div key={field.property} className="flex h-7 items-center gap-1 pr-1.5 pl-4" data-field={field.property} data-origin={inline ? 'inline' : 'stylesheet'}>
                      <span title={inline ? 'Set on this element' : 'From the stylesheet'} className={cn('w-14 shrink-0 truncate font-mono text-[11px]', inline ? 'text-accent' : 'text-dim')}>{field.label}</span>
                      <select aria-label={field.label} disabled={disabled} value={style.value} className={INPUT}
                        onChange={(event) => onStyle({ [field.property]: event.target.value })}>
                        {options.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                      {inline && !disabled && <button type="button" className={SMALL} aria-label={`Reset ${field.label}`} title="Reset to the stylesheet value" onClick={reset}>↺</button>}
                    </div>
                  )
                }
                const offered = Object.entries(tokens).filter(([, token]) => field.tokens?.includes(token.type)).map(([name]) => name).sort()
                return (
                  <Field key={field.property} name={field.property} label={field.label} value={style.inline || style.value} disabled={disabled} numeric={field.numeric}
                    origin={inline ? 'inline' : 'stylesheet'} swatch={field.color ? style.value : undefined} tokens={offered}
                    token={/^var\(\s*--([\w-]+)\s*\)$/.exec(style.inline)?.[1]}
                    onCommit={(value) => { onStyle({ [field.property]: value }); return true }}
                    onPreview={(value) => onPreview(value === null ? null : { [field.property]: value })} onReset={reset} />
                )
              })}
            </div>
          })}
        </div>}
      </section>
    )
  }

  if (!frame) return null
  const number = (key: 'x' | 'y' | 'width' | 'height', minimum: number) => (value: string): boolean => {
    const parsed = Math.round(Number(value))
    if (value.trim() === '' || !Number.isFinite(parsed) || parsed < minimum || Math.abs(parsed) > 20_000 || parsed === frame[key]) return false
    onFrame({ [key]: parsed })
    return true
  }
  const fixed = frameReason !== null && !frameLocked
  return (
    <section aria-label="Properties" className="pb-2">
      <header className="flex h-8 items-center justify-between gap-2 pr-2 pl-4">
        <span className="text-[11px] text-faint">Properties</span>
        <span className="truncate font-mono text-[11px] text-dim">frame</span>
      </header>
      {frameReason && <p role="note" className="px-4 pb-1 text-xs text-dim">{frameReason}</p>}
      <div key={frame.id}>
        <Field name="name" label="Name" value={frame.name} disabled={frameReason !== null}
          onCommit={(value) => { onFrame({ name: value }); return true }} />
        <Field name="x" label="X" value={String(frame.x)} disabled={fixed} numeric={WHOLE} onCommit={number('x', -20_000)} />
        <Field name="y" label="Y" value={String(frame.y)} disabled={fixed} numeric={WHOLE} onCommit={number('y', -20_000)} />
        <Field name="width" label="W" value={String(frame.width)} disabled={frameReason !== null} numeric={{ ...WHOLE, min: MIN_FRAME_SIZE }} onCommit={number('width', MIN_FRAME_SIZE)} />
        <Field name="height" label="H" value={String(frame.height)} disabled={frameReason !== null} numeric={{ ...WHOLE, min: MIN_FRAME_SIZE }} onCommit={number('height', MIN_FRAME_SIZE)} />
      </div>
    </section>
  )
}

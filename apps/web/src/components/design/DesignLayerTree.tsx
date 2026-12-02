import type { JSX, MouseEvent } from 'react'
import { useMemo, useState } from 'react'
import { DESIGN_STAMP_ATTRIBUTE, type DesignFrame, type DesignSelection } from '@anvil/protocol/design'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'

const HIDDEN = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META', 'NOSCRIPT', 'BR', 'BASE'])
const ROW = 'flex h-7 w-full items-center gap-1.5 pr-2 text-left text-[13px] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-accent'

type LayerTarget = Pick<DesignSelection, 'selector' | 'tag' | 'text' | 'html' | 'source' | 'component'>

interface Layer {
  selector: string
  label: string
  target: LayerTarget
  owned: boolean
  children: Layer[]
}

const sameTarget = (item: DesignSelection, frameId: string, target: LayerTarget): boolean =>
  item.frameId === frameId && (item.source !== undefined && target.source !== undefined ? item.source === target.source : item.selector === target.selector)

function selectorFor(element: Element): string {
  const parts: string[] = []
  let current: Element | null = element
  while (current && current !== element.ownerDocument.documentElement) {
    if (current.id) {
      parts.unshift(`#${CSS.escape(current.id)}`)
      break
    }
    const node: Element = current
    const siblings = node.parentElement ? Array.from(node.parentElement.children).filter((child) => child.tagName === node.tagName) : []
    parts.unshift(siblings.length > 1 ? `${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})` : node.tagName.toLowerCase())
    current = node.parentElement
  }
  return parts.join(' > ')
}

function toLayer(element: Element, owner: LayerTarget | null): Layer {
  const tag = element.tagName.toLowerCase()
  const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim()
  const selector = selectorFor(element)
  const source = element.getAttribute(DESIGN_STAMP_ATTRIBUTE) ?? undefined
  const component = source ? element.getAttribute('data-anvil-component') ?? undefined : undefined
  const html = element.outerHTML.replace(/ data-anvil-s="\d+"/g, '').replace(/<!--\/?anvil-slot[^>]*-->/g, '').slice(0, 2_000)
  const target = source || !owner ? { selector, tag, text: text.slice(0, 120), html, source, component } : owner
  const children = tag === 'svg' ? [] : Array.from(element.children).filter((child) => !HIDDEN.has(child.tagName)).map((child) => toLayer(child, target.source ? target : null))
  const className = element.getAttribute('class')?.trim().split(/\s+/)[0]
  const name = component ?? (element.id ? `${tag}#${element.id}` : className ? `${tag}.${className}` : tag)
  const hint = element.getAttribute('aria-label') ?? element.getAttribute('alt') ?? element.getAttribute('placeholder') ?? (children.length ? '' : text)
  return { selector, label: hint ? `${name} · ${hint.slice(0, 60)}` : name, target, owned: target.selector === selector, children }
}

const parseLayers = (html: string): Layer[] =>
  Array.from(new DOMParser().parseFromString(html, 'text/html').body.children).filter((child) => !HIDDEN.has(child.tagName)).map((child) => toLayer(child, null))

function LayerRows({ frame, layers, depth, open, toggle }: {
  frame: DesignFrame
  layers: Layer[]
  depth: number
  open: Set<string>
  toggle: (key: string) => void
}): JSX.Element {
  const selection = useStore((state) => state.designSelection)
  const setDesignSelection = useStore((state) => state.setDesignSelection)
  const focusedFrameId = useStore((state) => state.designFocus?.frameId)
  const focusDesignFrame = useStore((state) => state.focusDesignFrame)

  const pick = (layer: Layer, event: MouseEvent): void => {
    const entry: DesignSelection = { frameId: frame.id, frameName: frame.name, ...layer.target, box: { x: 0, y: 0, width: 0, height: 0 } }
    const picked = selection.some((item) => sameTarget(item, frame.id, layer.target))
    setDesignSelection(event.shiftKey
      ? picked ? selection.filter((item) => !sameTarget(item, frame.id, layer.target)) : [...selection, entry]
      : [entry])
    if (focusedFrameId !== frame.id) focusDesignFrame(frame.id)
  }

  return <ul>
    {layers.map((layer) => {
      const key = `${frame.id} ${layer.selector}`
      const expanded = open.has(key)
      const picked = layer.owned && selection.some((item) => sameTarget(item, frame.id, layer.target))
      return <li key={layer.selector}>
        <div className={cn('flex items-center', picked ? 'bg-overlay text-accent' : 'text-dim hover:bg-hover hover:text-fg')} style={{ paddingLeft: 8 + depth * 12 }}>
          {layer.children.length
            ? <button type="button" aria-label={expanded ? `Collapse ${layer.label}` : `Expand ${layer.label}`} aria-expanded={expanded}
              className="grid size-5 shrink-0 place-items-center text-faint hover:text-fg" onClick={() => toggle(key)}>
              <Icon icon={expanded ? 'chevron-down' : 'chevron-right'} size={12} aria-hidden="true" />
            </button>
            : <span className="size-5 shrink-0" />}
          <button type="button" className={ROW} title={layer.owned ? layer.selector : `Part of the ${layer.target.component ?? layer.target.tag} component`} onClick={(event) => pick(layer, event)}>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{layer.label}</span>
          </button>
        </div>
        {expanded && <LayerRows frame={frame} layers={layer.children} depth={depth + 1} open={open} toggle={toggle} />}
      </li>
    })}
  </ul>
}

function FrameLayer({ frame, open, toggle }: { frame: DesignFrame; open: Set<string>; toggle: (key: string) => void }): JSX.Element {
  const html = useStore((state) => state.designHtml[frame.id])
  const focusedFrameId = useStore((state) => state.designFocus?.frameId)
  const focusDesignFrame = useStore((state) => state.focusDesignFrame)
  const streamingFrameId = useStore((state) => state.designActivity?.streamingFrameId)
  const expanded = open.has(frame.id)
  const layers = useMemo(() => expanded && html ? parseLayers(html) : [], [expanded, html])
  return <li>
    <div className={cn('flex items-center pl-2', frame.id === focusedFrameId ? 'bg-overlay text-fg' : 'text-dim hover:bg-hover hover:text-fg')}>
      <button type="button" aria-label={expanded ? `Collapse ${frame.name}` : `Expand ${frame.name}`} aria-expanded={expanded}
        className="grid size-5 shrink-0 place-items-center text-faint hover:text-fg" onClick={() => toggle(frame.id)}>
        <Icon icon={expanded ? 'chevron-down' : 'chevron-right'} size={12} aria-hidden="true" />
      </button>
      <button type="button" title={`${frame.name} · ${frame.width}×${frame.height}`} className={ROW} onClick={() => focusDesignFrame(frame.id)}>
        <span aria-hidden="true" className={cn('shrink-0 font-mono text-xs', frame.id === streamingFrameId ? 'text-accent motion-safe:animate-pulse' : 'text-faint')}>#</span>
        <span className="min-w-0 flex-1 truncate">{frame.name}</span>
        {frame.locked && <span className="shrink-0 font-mono text-[10px] text-faint">locked</span>}
      </button>
    </div>
    {expanded && (layers.length
      ? <LayerRows frame={frame} layers={layers} depth={1} open={open} toggle={toggle} />
      : <p className="py-1 pl-10 text-xs text-faint">{html === undefined ? 'loading' : 'empty frame'}</p>)}
  </li>
}

export function DesignLayerTree({ frames }: { frames: DesignFrame[] }): JSX.Element {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (key: string): void => setOpen((previous) => {
    const next = new Set(previous)
    if (!next.delete(key)) next.add(key)
    return next
  })
  return <ul className="min-h-0 flex-1 overflow-y-auto pb-2">
    {frames.map((frame) => <FrameLayer key={frame.id} frame={frame} open={open} toggle={toggle} />)}
  </ul>
}

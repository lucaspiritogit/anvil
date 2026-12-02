import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Design } from '@anvil/protocol/design'
import { Icon } from '../../icons'

export interface DesignExportMenuState {
  design: Design
  x: number
  y: number
  trigger: HTMLElement
}

const ITEM = 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-fg hover:bg-hover focus:bg-hover focus:outline-none'

export function DesignExportMenu({ menu, onExportDesign, onExportPdf, onClose }: {
  menu: DesignExportMenuState
  onExportDesign: () => void
  onExportPdf: () => void
  onClose: () => void
}): JSX.Element {
  const element = useRef<HTMLDivElement>(null)

  const dismiss = (): void => {
    onClose()
    if (menu.trigger.isConnected) menu.trigger.focus()
  }

  useLayoutEffect(() => {
    const node = element.current
    if (!node) return
    const bounds = node.getBoundingClientRect()
    node.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - bounds.width - 8))}px`
    node.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - bounds.height - 8))}px`
    node.querySelector('button')?.focus()
  }, [menu])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!element.current?.contains(event.target as Node) && !menu.trigger.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        dismiss()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      const items = Array.from(element.current?.querySelectorAll('button') ?? [])
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onClose)
    }
  })

  return (
    <div ref={element} role="menu" aria-label={`Export ${menu.design.name}`}
      className="fixed z-[110] min-w-40 bg-overlay p-1 border border-line-strong shadow-[0_0_0_1px_var(--color-void)]"
      style={{ left: menu.x, top: menu.y }}>
      <button type="button" role="menuitem" className={ITEM} onClick={() => { onClose(); onExportDesign() }}>
        <Icon icon="download" size={12} className="shrink-0" aria-hidden="true" />
        Export design…
      </button>
      <button type="button" role="menuitem" className={ITEM} onClick={() => { onClose(); onExportPdf() }}>
        <Icon icon="frame" size={12} className="shrink-0" aria-hidden="true" />
        Export PDF…
      </button>
    </div>
  )
}

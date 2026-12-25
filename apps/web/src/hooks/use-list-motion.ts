import { useLayoutEffect, useRef, type RefObject } from 'react'

export const SPRING = 'linear(0, 0.131, 0.358, 0.562, 0.715, 0.821, 0.89, 0.934, 0.96, 0.977, 0.986, 0.992, 0.995, 0.997, 0.999, 1)'
export const SPRING_MS = 320
const LEAVE = 'cubic-bezier(0.4, 0, 1, 1)'

interface Placement { element: HTMLElement; parent: string | undefined; x: number; y: number; width: number; height: number }

const moves = new WeakMap<HTMLElement, Animation>()

export function motionReduced(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function measure(root: HTMLElement): Map<string, Placement> {
  const placements = new Map<string, Placement>()
  for (const element of root.querySelectorAll<HTMLElement>('[data-motion-id]')) {
    let x = 0
    let y = 0
    for (let node: Element | null = element; node instanceof HTMLElement && node !== root; node = node.offsetParent) {
      x += node.offsetLeft
      y += node.offsetTop
    }
    placements.set(element.dataset.motionId!, {
      element, x, y, width: element.offsetWidth, height: element.offsetHeight,
      parent: element.parentElement?.closest<HTMLElement>('[data-motion-id]')?.dataset.motionId
    })
  }
  return placements
}

function slide(element: HTMLElement, x: number, y: number): void {
  const running = moves.get(element)
  if (running?.playState === 'running') {
    const { m41, m42 } = new DOMMatrix(getComputedStyle(element).transform)
    x += m41
    y += m42
    running.cancel()
  }
  if (x || y) moves.set(element, element.animate({ transform: [`translate(${x}px, ${y}px)`, 'none'] }, { duration: SPRING_MS, easing: SPRING }))
}

function leave(root: HTMLElement, { element, x, y, width, height }: Placement): void {
  const ghost = element.cloneNode(true) as HTMLElement
  for (const node of [ghost, ...ghost.querySelectorAll('[data-motion-id], [data-task-id]')]) {
    node.removeAttribute('data-motion-id')
    node.removeAttribute('data-task-id')
  }
  ghost.inert = true
  ghost.ariaHidden = 'true'
  Object.assign(ghost.style, { position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, margin: '0' })
  root.append(ghost)
  ghost.animate({ opacity: [1, 0] }, { duration: 100, easing: LEAVE }).finished.then(() => ghost.remove(), () => ghost.remove())
}

export function useListMotion(container: RefObject<HTMLElement | null>, order: string, activeId: string | null, scope = ''): void {
  const previous = useRef<{ placements: Map<string, Placement>; activeId: string | null; scope: string } | null>(null)

  useLayoutEffect(() => {
    const root = container.current
    if (!root) return
    const before = previous.current
    const placements = measure(root)
    previous.current = { placements, activeId, scope }
    if (!before || before.scope !== scope || motionReduced()) return

    const top = root.scrollTop - 100
    const bottom = root.scrollTop + root.clientHeight + 100
    const visible = (y: number): boolean => y > top && y < bottom
    const entering = [...placements].filter(([id, { parent, y }]) => !before.placements.has(id) && visible(y)
      && (parent === undefined || before.placements.has(parent)))
    const leaving = [...before.placements].filter(([id, { parent, y }]) => !placements.has(id) && visible(y)
      && (parent === undefined || placements.has(parent)))

    const shifts = new Map<string, { x: number; y: number }>()
    for (const [id, { x, y }] of placements) {
      const from = before.placements.get(id)
      if (from && (from.x !== x || from.y !== y) && (visible(from.y) || visible(y))) shifts.set(id, { x: from.x - x, y: from.y - y })
    }
    for (const [id, shift] of shifts) {
      const { element, parent } = placements.get(id)!
      const carried = parent === undefined ? undefined : shifts.get(parent)
      slide(element, shift.x - (carried?.x ?? 0), shift.y - (carried?.y ?? 0))
    }
    for (const [, { element }] of entering) element.animate({ opacity: [0, 0, 1], offset: [0, 0.3, 1] }, SPRING_MS)
    for (const [, placement] of leaving) leave(root, placement)

    const origin = before.activeId === null || before.activeId === activeId ? undefined : before.placements.get(before.activeId)
    const target = activeId === null ? undefined : before.placements.get(activeId) ?? placements.get(activeId)
    const highlight = activeId === null ? null : placements.get(activeId)?.element.querySelector<HTMLElement>('[data-motion-active]')
    if (origin && target && highlight && visible(origin.y)) slide(highlight, origin.x - target.x, origin.y - target.y)
  }, [container, order, activeId, scope])
}

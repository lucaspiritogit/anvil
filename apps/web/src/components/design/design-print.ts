import type { DesignCanvas, DesignFrame } from '@anvil/protocol/design'

export interface PrintFrame {
  id: string
  name: string
  width: number
  height: number
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
const pageSize = (value: number): number => Math.min(8_000, Math.max(1, Math.round(value)))

export function cleanFileStem(value: string): string {
  return value.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function pdfFileStem(designName: string, pageName?: string): string {
  const stem = cleanFileStem(designName) || 'design'
  const page = pageName ? cleanFileStem(pageName) : ''
  return page ? `${stem}-${page}` : stem
}

export function orderPdfFrames(canvas: DesignCanvas, scope: { pageId?: string; frameIds?: string[] }): DesignFrame[] {
  const wanted = scope.frameIds ? new Set(scope.frameIds) : undefined
  const pageOrder = new Map(canvas.pages.map((page, index) => [page.id, index]))
  return canvas.frames
    .filter((frame) => (scope.pageId === undefined || frame.page === scope.pageId) && (!wanted || wanted.has(frame.id)))
    .sort((a, b) => (pageOrder.get(a.page) ?? 0) - (pageOrder.get(b.page) ?? 0) || a.y - b.y || a.x - b.x)
}

export function frameDirectory(frame: Pick<DesignFrame, 'file'>): string {
  return frame.file.includes('/') ? frame.file.slice(0, frame.file.lastIndexOf('/') + 1) : './'
}

export function printDocument(title: string, designBase: string, frames: PrintFrame[]): string {
  const sizes = frames.map((frame) => ({ width: pageSize(frame.width), height: pageSize(frame.height) }))
  const rules = sizes.map((size, index) =>
    `@page frame-${index}{size:${size.width}px ${size.height}px;margin:0}.anvil-print-page-${index}{page:frame-${index};width:${size.width}px;height:${size.height}px}`).join('')
  const pages = frames.map((frame, index) =>
    `<section class="anvil-print-page anvil-print-page-${index}" data-frame-id="${escapeHtml(frame.id)}" aria-label="${escapeHtml(frame.name)}">` +
    `<iframe sandbox="allow-scripts" src="${escapeHtml(`${designBase}__frame`)}" title="${escapeHtml(frame.name)}"></iframe></section>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>` +
    'html,body{margin:0;padding:0}' +
    '.anvil-print-page{position:relative;overflow:hidden;background:#fff;break-after:page;break-inside:avoid}' +
    '.anvil-print-page:last-child{break-after:auto}' +
    '.anvil-print-page iframe{display:block;border:0;width:100%;height:100%}' +
    '@media screen{body{display:flex;flex-direction:column;align-items:center;gap:24px;padding:24px;background:#16171a}.anvil-print-page{flex:none;box-shadow:0 2px 12px rgb(0 0 0/0.45)}}' +
    rules +
    `</style></head><body>${pages}</body></html>`
}

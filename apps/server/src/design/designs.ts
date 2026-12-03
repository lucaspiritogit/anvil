import { randomBytes, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { Design, DesignCanvas, DesignComponentSummary, DesignElementEdit, DesignElementEditResult, DesignFrame, DesignFrameContent, DesignFrameEditResult, DesignFramePatch, DesignHistoryResult, DesignHistoryState, DesignLibrary, DesignPage, DesignSelection, DesignTokens } from '@anvil/protocol/design'
import type { Store } from '../store'
import { DESIGN_PDF_MAX_FRAMES, type DesignPdfRequest, type DesignRenderRequest } from '@anvil/protocol/browser-host'
import { readImageHeaders } from '@anvil/protocol/image-headers'
import { TASK_IMAGE_FORMATS } from '@anvil/protocol/task-images'
import type { TaskImageAttachment } from '@anvil/protocol/types'
import { applyElementEdits, frameRevision, STALE_FRAME, stampSource } from './edits'
import { FRAME_BOOTSTRAP_PATH } from './frame-runtime'
import { createFrameWrites, DEFAULT_FRAME_SIZE, slug } from './frame-writes'
import { lineDiff, type DesignHandoffBaseline } from './handoff'
import { createDesignHistory } from './history'
import { composeFrame, emptyTokens, exportTokens, mergeTokens, NAME, parseComponent, parseTokens, type Library } from './library'

export const DESIGN_PREVIEW_PATH = '__preview'

const FIRST_PAGE: DesignPage = { id: 'page-1', name: 'Page 1' }
const STARTER_CANVAS: DesignCanvas = { pages: [FIRST_PAGE], frames: [] }
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function clampFrameSize(value: number): number {
  return Math.min(8_000, Math.max(1, Math.round(value)))
}

function frameBaseHref(token: string, designId: string, file: string): string {
  const prefix = `/design-files/${token}/${designId}/`
  const parts = file.split('/').slice(0, -1).filter((part) => part && part !== '.' && part !== '..')
  return parts.length ? `${prefix}${parts.map(encodeURIComponent).join('/')}/` : prefix
}

function injectBaseHref(html: string, baseHref: string): string {
  const baseTag = `<base href="${escapeHtml(baseHref)}">`
  if (!html.trim()) return `<!doctype html>\n<html><head><meta charset="utf-8">${baseTag}</head><body></body></html>\n`
  const stripped = html.replace(/(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>)|<base\b[^>]*>/gi, (_match, kept: string | undefined) => kept ?? '')
  const head = /<head\b[^>]*>/i.exec(stripped)
  if (head) return stripped.slice(0, head.index + head[0].length) + baseTag + stripped.slice(head.index + head[0].length)
  const root = /<html\b[^>]*>/i.exec(stripped)
  if (root) return stripped.slice(0, root.index + root[0].length) + `<head>${baseTag}</head>` + stripped.slice(root.index + root[0].length)
  const doctype = /^\s*<!doctype[^>]*>/i.exec(stripped)
  return doctype ? doctype[0] + `<head>${baseTag}</head>` + stripped.slice(doctype[0].length) : `${baseTag}${stripped}`
}

function renderPreviewIndex(design: Design, canvas: DesignCanvas, token: string, activePageId?: string): string {
  const pageOrder = new Map(canvas.pages.map((page, index) => [page.id, index]))
  const pageNames = new Map(canvas.pages.map((page) => [page.id, page.name]))
  const ordered = [...canvas.frames].sort((a, b) => pageOrder.get(a.page)! - pageOrder.get(b.page)! || a.y - b.y || a.x - b.x)
  const previewBase = `/design-files/${token}/${design.id}/${DESIGN_PREVIEW_PATH}`
  const initialPage = activePageId && canvas.pages.some((page) => page.id === activePageId) ? activePageId : 'all'
  const showTabs = canvas.pages.length > 1
  const tabs = showTabs
    ? `<nav class="tabs" aria-label="Pages"><button type="button" data-page-tab="all"${initialPage === 'all' ? ' aria-pressed="true"' : ' aria-pressed="false"'}>All (${ordered.length})</button>${canvas.pages.map((page) => {
      const count = ordered.filter((frame) => frame.page === page.id).length
      const pressed = initialPage === page.id ? 'true' : 'false'
      return `<button type="button" data-page-tab="${escapeHtml(page.id)}" aria-pressed="${pressed}">${escapeHtml(page.name)} (${count})</button>`
    }).join('')}</nav>`
    : ''
  const cards = ordered.length
    ? ordered.map((frame) => {
      const width = clampFrameSize(frame.width)
      const height = clampFrameSize(frame.height)
      const src = `${previewBase}/${encodeURIComponent(frame.id)}`
      const pageLabel = showTabs ? `<span class="badge">${escapeHtml(pageNames.get(frame.page) ?? frame.page)}</span>` : ''
      const lockedBadge = frame.locked ? '<span class="badge">Locked</span>' : ''
      const hidden = showTabs && initialPage !== 'all' && frame.page !== initialPage ? ' hidden' : ''
      return `<section class="card" data-frame-id="${escapeHtml(frame.id)}" data-page="${escapeHtml(frame.page)}"${hidden}><header class="card-head"><div class="card-title"><strong>${escapeHtml(frame.name)}</strong>${pageLabel}${lockedBadge}</div><div class="card-meta"><span>${width}×${height}</span><a href="${escapeHtml(src)}">Open</a></div></header><div class="viewport" data-width="${width}" data-height="${height}"><iframe src="${escapeHtml(src)}" title="${escapeHtml(frame.name)}" width="${width}" height="${height}" loading="lazy" sandbox="allow-scripts"></iframe></div></section>`
    }).join('')
    : '<p class="empty">No frames in this design yet.</p>'

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(design.name)} — Anvil Preview</title>
<style>
*{box-sizing:border-box}
body{margin:0;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f1115;color:#e5e7eb}
.bar{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 20px;background:#161922;border-bottom:1px solid #262b38}
.bar h1{margin:0;font-size:15px;font-weight:600}
.bar .meta{color:#9ca3af;font-size:12px}
.tabs{display:flex;flex-wrap:wrap;gap:6px}
.tabs button{appearance:none;border:1px solid #2e3445;background:#1d2230;color:#d1d5db;border-radius:6px;padding:4px 10px;font:inherit;font-size:12px;cursor:pointer}
.tabs button[aria-pressed="true"]{background:#2563eb;border-color:#2563eb;color:#fff}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:20px;padding:20px}
.card{background:#161922;border:1px solid #262b38;border-radius:10px;overflow:hidden;display:flex;flex-direction:column}
.card[hidden]{display:none}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid #262b38;font-size:12px}
.card-title{display:flex;align-items:center;gap:6px;min-width:0}
.card-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-meta{display:flex;align-items:center;gap:10px;color:#9ca3af;flex-shrink:0}
.card-meta a{color:#60a5fa;text-decoration:none}
.card-meta a:hover{text-decoration:underline}
.badge{padding:1px 6px;border-radius:999px;background:#23293a;color:#cbd5e1;font-size:11px}
.viewport{position:relative;width:100%;overflow:hidden;background:#ffffff}
.viewport iframe{position:absolute;top:0;left:0;border:0;transform-origin:0 0;background:#ffffff}
.empty{grid-column:1/-1;margin:40px auto;color:#9ca3af}
</style>
</head>
<body>
<header class="bar">
<div><h1>${escapeHtml(design.name)}</h1><div class="meta">${ordered.length} ${ordered.length === 1 ? 'frame' : 'frames'}</div></div>
${tabs}
</header>
<main class="grid">${cards}</main>
<script>
(() => {
  const fit = () => {
    for (const box of document.querySelectorAll('.viewport')) {
      const iframe = box.querySelector('iframe')
      if (!iframe) continue
      const w = Number(box.getAttribute('data-width')) || 1
      const h = Number(box.getAttribute('data-height')) || 1
      const available = box.clientWidth || w
      const scale = Math.min(1, available / w)
      iframe.style.transform = 'scale(' + scale + ')'
      box.style.height = Math.max(1, Math.round(h * scale)) + 'px'
    }
  }
  for (const button of document.querySelectorAll('[data-page-tab]')) {
    button.addEventListener('click', () => {
      const target = button.getAttribute('data-page-tab')
      for (const other of document.querySelectorAll('[data-page-tab]')) {
        other.setAttribute('aria-pressed', other === button ? 'true' : 'false')
      }
      for (const card of document.querySelectorAll('.card')) {
        card.hidden = target !== 'all' && card.getAttribute('data-page') !== target
      }
      fit()
    })
  }
  window.addEventListener('resize', fit)
  fit()
})()
</script>
</body>
</html>
`
}

export function createDesigns(store: Pick<Store, 'getWorkspaceDirectory' | 'getDesigns' | 'addDesign' | 'renameDesign' | 'removeDesign' | 'getTasks' | 'setDesignProject' | 'getProjects'>, send: (channel: string, payload: unknown) => void, now: () => number = Date.now) {
  const tokens = new Map<string, { workspaceId: string; designId: string }>()
  const ownWrites = new Map<string, string | undefined>()
  const watchers = new Map<string, FSWatcher>()
  const directory = (workspaceId: string, designId: string): string => join(store.getWorkspaceDirectory(workspaceId), 'designs', designId)
  const requireDesign = (workspaceId: string, designId: string): Design => {
    const design = store.getDesigns(workspaceId).find((entry) => entry.id === designId)
    if (!design) throw new Error('Design not found')
    return design
  }
  const inside = async (workspaceId: string, designId: string, path: string): Promise<string | undefined> => {
    try {
      const root = await realpath(directory(workspaceId, designId))
      const file = await realpath(resolve(root, path))
      return file.startsWith(root + sep) ? file : undefined
    } catch {
      return undefined
    }
  }
  const readCanvas = async (workspaceId: string, designId: string): Promise<DesignCanvas> => {
    const file = await inside(workspaceId, designId, 'canvas.json')
    if (!file) throw new Error('canvas.json is missing')
    let canvas: { pages?: unknown; frames?: unknown }
    try {
      canvas = JSON.parse(await readFile(file, 'utf8')) as { pages?: unknown; frames?: unknown }
    } catch {
      throw new Error('canvas.json is not valid JSON')
    }
    if (!Array.isArray(canvas.frames)) throw new Error('canvas.json has no frames list')
    const pageIds = new Set<string>()
    const listed = (Array.isArray(canvas.pages) ? canvas.pages : []).flatMap((entry: Partial<DesignPage> | null): DesignPage[] => {
      if (typeof entry?.id !== 'string' || !ID.test(entry.id) || pageIds.has(entry.id)) return []
      pageIds.add(entry.id)
      return [{ id: entry.id, name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id }]
    })
    const pages = listed.length ? listed : [FIRST_PAGE]
    const seen = new Set<string>()
    const frames = canvas.frames.flatMap((entry: Partial<DesignFrame> | null): DesignFrame[] => {
      if (typeof entry?.file !== 'string' || ![entry.width, entry.height, entry.x, entry.y].every((value) => typeof value === 'number' && Number.isFinite(value))) return []
      const stem = entry.file.split('/').pop()!.replace(/\.[^.]*$/, '')
      let id = typeof entry.id === 'string' && ID.test(entry.id)
        ? entry.id
        : entry.file.replace(/\.[^./]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 120) || 'frame'
      for (let suffix = 2; seen.has(id); suffix++) id = `${id.replace(/-\d+$/, '')}-${suffix}`
      seen.add(id)
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : stem
      const page = pages.some((candidate) => candidate.id === entry.page) ? entry.page! : pages[0].id
      return [{ id, name, page, file: entry.file, width: entry.width!, height: entry.height!, x: entry.x!, y: entry.y!, ...(entry.locked === true ? { locked: true } : {}) }]
    })
    return { pages, frames }
  }
  const readFrame = async (workspaceId: string, designId: string, frame: DesignFrame): Promise<string> => {
    const file = await inside(workspaceId, designId, frame.file)
    if (!file) throw new Error(`${frame.file} is missing`)
    return readFile(file, 'utf8')
  }
  const handoffFile = (workspaceId: string, designId: string): string => join(store.getWorkspaceDirectory(workspaceId), 'design-handoffs', `${designId}.json`)
  const readHandoff = async (workspaceId: string, designId: string): Promise<DesignHandoffBaseline | null> => {
    try {
      return JSON.parse(await readFile(handoffFile(workspaceId, designId), 'utf8')) as DesignHandoffBaseline
    } catch {
      return null
    }
  }
  const libraryRevision = async (workspaceId: string, designId: string): Promise<string> => {
    const root = directory(workspaceId, designId)
    const components = (await readdir(join(root, 'components')).catch(() => [])).sort().map((entry) => `components/${entry}`)
    const parts = await Promise.all(['tokens.json', ...components].map(async (path) => `${path}\n${await readFile(join(root, path), 'utf8').catch(() => '')}`))
    return frameRevision(parts.join('\n'))
  }
  const libraries = new Map<string, Library>()
  const selections = new Map<string, DesignSelection[]>()
  const loadLibrary = async (workspaceId: string, designId: string): Promise<Library> => {
    const tokensFile = await inside(workspaceId, designId, 'tokens.json')
    let tokens: DesignTokens = emptyTokens()
    if (tokensFile) {
      try { tokens = parseTokens(JSON.parse(await readFile(tokensFile, 'utf8'))) } catch { /* An unreadable tokens file composes as empty. */ }
    }
    const components = new Map<string, ReturnType<typeof parseComponent>>()
    for (const entry of (await readdir(join(directory(workspaceId, designId), 'components')).catch(() => [])).sort()) {
      const name = /^(.+)\.html$/.exec(entry)?.[1]
      const file = name && NAME.test(name) ? await inside(workspaceId, designId, `components/${entry}`) : undefined
      if (name && file) components.set(name, parseComponent(name, await readFile(file, 'utf8')))
    }
    return { tokens, components }
  }
  const ensureLibrary = async (workspaceId: string, designId: string): Promise<Library> => {
    let library = libraries.get(designId)
    if (!library) {
      library = await loadLibrary(workspaceId, designId)
      libraries.set(designId, library)
    }
    return library
  }
  const compose = (designId: string, html: string): string => {
    const library = libraries.get(designId)
    return library ? composeFrame(html, library) : html
  }
  const present = (designId: string, html: string): DesignFrameContent => ({ html: compose(designId, stampSource(html)), revision: frameRevision(html) })
  const isLibraryPath = (path: string): boolean => path === 'tokens.json' || path.startsWith('components/')
  const writeOwned = async (workspaceId: string, designId: string, path: string, content: string | undefined): Promise<void> => {
    const file = join(directory(workspaceId, designId), path)
    ownWrites.set(`${designId}:${path}`, content)
    if (content === undefined) await rm(file, { force: true })
    else {
      await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
      await writeFile(file, content)
    }
  }
  const libraryChanged = async (workspaceId: string, designId: string, paths: string[]): Promise<void> => {
    libraries.set(designId, await loadLibrary(workspaceId, designId))
    for (const frame of (await readCanvas(workspaceId, designId).catch(() => null))?.frames ?? []) {
      if (frames.busy(designId, frame.id)) continue
      const html = await readFrame(workspaceId, designId, frame).catch(() => undefined)
      if (html !== undefined) send('design:frame', { designId, frameId: frame.id, ...present(designId, html), phase: 'final' })
    }
    send('design:changed', { designId, paths })
  }
  const unwatch = (designId: string): void => {
    watchers.get(designId)?.close()
    watchers.delete(designId)
  }
  const startWatching = (workspaceId: string, designId: string): void => {
    if (watchers.has(designId)) return
    const pending = new Set<string>()
    let timer: NodeJS.Timeout | undefined
    const watcher = watch(directory(workspaceId, designId), { recursive: true }, (_event, filename) => {
      if (filename) pending.add(filename.split(sep).join('/'))
      timer ??= setTimeout(() => {
        timer = undefined
        const paths = [...pending]
        pending.clear()
        void (async () => {
          const changed: string[] = []
          for (const path of paths) {
            const own = `${designId}:${path}`
            const file = await inside(workspaceId, designId, path)
            const content = file ? await readFile(file, 'utf8').catch(() => undefined) : undefined
            if (ownWrites.has(own) && ownWrites.get(own) === content) continue
            ownWrites.delete(own)
            changed.push(path)
          }
          const library = changed.filter(isLibraryPath)
          if (library.length) await libraryChanged(workspaceId, designId, library)
          await ensureLibrary(workspaceId, designId)
          const list = (await readCanvas(workspaceId, designId).catch(() => null))?.frames ?? []
          const others: string[] = []
          for (const path of changed.filter((entry) => !isLibraryPath(entry))) {
            const frame = changed.includes('canvas.json') ? undefined : list.find((entry) => entry.file === path)
            const html = frame ? await readFrame(workspaceId, designId, frame).catch(() => undefined) : undefined
            if (frame && html !== undefined) send('design:frame', { designId, frameId: frame.id, ...present(designId, html) })
            else others.push(path)
          }
          if (others.length) send('design:changed', { designId, paths: others })
        })()
      }, 50)
    })
    watcher.on('error', () => unwatch(designId))
    watcher.on('close', () => clearTimeout(timer))
    watchers.set(designId, watcher)
  }

  const viewing = new Map<string, string>()
  const frames = createFrameWrites({
    directory, readCanvas, send, compose, present, viewedPage: (designId) => viewing.get(designId),
    ensureLibrary: async (workspaceId, designId) => { await ensureLibrary(workspaceId, designId) },
    remember: (designId, path, content) => { ownWrites.set(`${designId}:${path}`, content) }
  })
  const history = createDesignHistory({ frames, readCanvas, readFrame, present, now })
  const summaries = (library: Library): DesignComponentSummary[] =>
    [...library.components.values()].map(({ name, description, slots }) => ({ name, description, slots }))
  const renderPreviewHtml = async (workspaceId: string, designId: string, token: string, frameId?: string): Promise<string> => {
    const design = requireDesign(workspaceId, designId)
    const canvas = await readCanvas(workspaceId, designId)
    if (frameId === undefined) return renderPreviewIndex(design, canvas, token, viewing.get(designId))
    if (!ID.test(frameId)) throw new Error('Frame not found')
    const frame = canvas.frames.find((entry) => entry.id === frameId)
    if (!frame) throw new Error('Frame not found')
    const html = await readFrame(workspaceId, designId, frame)
    const composed = composeFrame(html, await ensureLibrary(workspaceId, designId))
    return injectBaseHref(composed, frameBaseHref(token, designId, frame.file))
  }

  return {
    frames,
    directory: (workspaceId: string, designId: string): string => {
      requireDesign(workspaceId, designId)
      return directory(workspaceId, designId)
    },
    list: (workspaceId: string): Design[] => store.getDesigns(workspaceId),
    async create(workspaceId: string, name: string): Promise<Design> {
      const design: Design = { id: randomUUID(), workspaceId, projectId: null, name, createdAt: Date.now() }
      const path = directory(workspaceId, design.id)
      try {
        await mkdir(path, { recursive: true, mode: 0o700 })
        await mkdir(join(path, 'frames'), { mode: 0o700 })
        await writeFile(join(path, 'canvas.json'), `${JSON.stringify(STARTER_CANVAS, null, 2)}\n`)
        return store.addDesign(design)
      } catch (error) {
        await rm(path, { recursive: true, force: true })
        throw error
      }
    },
    rename(workspaceId: string, designId: string, name: string): Design {
      const design = store.renameDesign(workspaceId, designId, name)
      if (!design) throw new Error('Design not found')
      return design
    },
    link(workspaceId: string, designId: string, projectId: string | null): Design {
      requireDesign(workspaceId, designId)
      if (projectId !== null && !store.getProjects(workspaceId).some((project) => project.id === projectId)) throw new Error('Project not found')
      const design = store.setDesignProject(workspaceId, designId, projectId)
      if (!design) throw new Error('Design not found')
      return design
    },
    linkedProject(workspaceId: string, designId: string): { name: string; path: string } | null {
      const projectId = requireDesign(workspaceId, designId).projectId
      const project = projectId ? store.getProjects(workspaceId).find((entry) => entry.id === projectId) : undefined
      return project ? { name: project.name, path: project.path } : null
    },
    async remove(workspaceId: string, designId: string): Promise<void> {
      requireDesign(workspaceId, designId)
      if (store.getTasks(workspaceId).some((task) => task.designId === designId && task.status === 'running')) {
        throw new Error('Stop the design agent before deleting this design')
      }
      unwatch(designId)
      libraries.delete(designId)
      selections.delete(designId)
      viewing.delete(designId)
      history.clear(designId)
      for (const [token, entry] of tokens) if (entry.designId === designId) tokens.delete(token)
      await rm(directory(workspaceId, designId), { recursive: true, force: true })
      await rm(handoffFile(workspaceId, designId), { force: true })
      store.removeDesign(workspaceId, designId)
    },
    open(workspaceId: string, designId: string): string {
      requireDesign(workspaceId, designId)
      startWatching(workspaceId, designId)
      for (const [token, entry] of tokens) if (entry.designId === designId) return token
      const token = randomBytes(32).toString('base64url')
      tokens.set(token, { workspaceId, designId })
      return token
    },
    canvas(workspaceId: string, designId: string): Promise<DesignCanvas> {
      requireDesign(workspaceId, designId)
      return readCanvas(workspaceId, designId)
    },
    addPage(workspaceId: string, designId: string, name: string): Promise<DesignCanvas> {
      requireDesign(workspaceId, designId)
      return frames.addPage(workspaceId, designId, name)
    },
    renamePage(workspaceId: string, designId: string, pageId: string, name: string): Promise<DesignCanvas> {
      requireDesign(workspaceId, designId)
      return frames.renamePage(workspaceId, designId, pageId, name)
    },
    deletePage(workspaceId: string, designId: string, pageId: string): Promise<DesignCanvas> {
      requireDesign(workspaceId, designId)
      return frames.deletePage(workspaceId, designId, pageId)
    },
    viewPage(workspaceId: string, designId: string, pageId: string): void {
      requireDesign(workspaceId, designId)
      viewing.set(designId, pageId)
    },
    viewedPage: (designId: string): string | undefined => viewing.get(designId),
    async addReferences(workspaceId: string, designId: string, images: TaskImageAttachment[], place: boolean): Promise<{ files: string[]; frameIds: string[] }> {
      requireDesign(workspaceId, designId)
      const folder = join(directory(workspaceId, designId), 'references')
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const taken = new Set(await readdir(folder))
      const files: string[] = []
      const frameIds: string[] = []
      for (const image of images) {
        const stem = slug(image.filename.replace(/\.[^.]*$/, ''), 'reference')
        const extension = TASK_IMAGE_FORMATS[image.mimeType]
        let name = `${stem}.${extension}`
        for (let suffix = 2; taken.has(name); suffix++) name = `${stem}-${suffix}.${extension}`
        taken.add(name)
        await writeFile(join(folder, name), image.bytes)
        files.push(`references/${name}`)
        if (!place) continue
        const { width, height } = readImageHeaders(image.bytes)
        const scale = Math.min(1, DEFAULT_FRAME_SIZE.width / width)
        const frame = await frames.create(workspaceId, designId, '', {
          name: `Reference · ${stem}`, locked: true, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
          html: `<!doctype html>\n<html><body style="margin:0"><img src="../references/${name}" alt="" style="display:block;width:100%;height:auto"></body></html>\n`
        })
        frameIds.push(frame.id)
      }
      return { files, frameIds }
    },
    async reference(workspaceId: string, designId: string, file: string): Promise<{ data: string; mimeType: TaskImageAttachment['mimeType'] }> {
      requireDesign(workspaceId, designId)
      const path = /^references\/[^/]+$/.test(file) ? await inside(workspaceId, designId, file) : undefined
      if (!path) throw new Error(`Reference ${file} not found. Reference files look like references/name.png.`)
      const bytes = await readFile(path)
      return { data: bytes.toString('base64'), mimeType: readImageHeaders(bytes).mimeType }
    },
    async frameHtml(workspaceId: string, designId: string, frameId: string, composed = true): Promise<string> {
      requireDesign(workspaceId, designId)
      const frame = (await readCanvas(workspaceId, designId)).frames.find((entry) => entry.id === frameId)
      if (!frame) throw new Error('Frame not found')
      const html = await readFrame(workspaceId, designId, frame)
      return composed ? composeFrame(html, await ensureLibrary(workspaceId, designId)) : html
    },
    async frameContent(workspaceId: string, designId: string, frameId: string): Promise<DesignFrameContent> {
      const html = await this.frameHtml(workspaceId, designId, frameId, false)
      await ensureLibrary(workspaceId, designId)
      return present(designId, html)
    },
    previewPath(workspaceId: string, designId: string, frameId?: string): string {
      const token = this.open(workspaceId, designId)
      if (frameId === undefined) return `/design-files/${token}/${designId}/${DESIGN_PREVIEW_PATH}`
      if (!ID.test(frameId)) throw new Error('Frame not found')
      return `/design-files/${token}/${designId}/${DESIGN_PREVIEW_PATH}/${frameId}`
    },
    async previewHtml(workspaceId: string, designId: string, frameId?: string): Promise<string> {
      const token = this.open(workspaceId, designId)
      return renderPreviewHtml(workspaceId, designId, token, frameId)
    },
    editElement(workspaceId: string, designId: string, frameId: string, revision: string, operations: DesignElementEdit[], coalesce = false): Promise<DesignElementEditResult> {
      requireDesign(workspaceId, designId)
      return history.serial(designId, async () => {
        let previous = ''
        const { source, targets } = await frames.editSource(workspaceId, designId, frameId, (before) => {
          if (frameRevision(before) !== revision) throw new Error(STALE_FRAME)
          previous = before
          return applyElementEdits(before, operations)
        })
        if (source !== previous) {
          history.record(designId, {
            kind: 'source', frameId, before: previous, after: source, coalesce,
            beforeTargets: [...new Set(operations.map((operation) => operation.target))],
            afterTargets: [...new Set(targets.filter((target): target is string => target !== null))]
          })
        }
        return { ...present(designId, source), targets, history: history.state(designId) }
      })
    },
    updateFrame(workspaceId: string, designId: string, frameId: string, patch: DesignFramePatch, coalesce = false): Promise<DesignFrameEditResult> {
      requireDesign(workspaceId, designId)
      return history.serial(designId, async () => {
        const before = (await readCanvas(workspaceId, designId)).frames.find((entry) => entry.id === frameId)
        const frame = await frames.update(workspaceId, designId, null, frameId, patch)
        if (before) history.record(designId, { kind: 'record', frameId, before, after: frame, coalesce })
        return { frame, history: history.state(designId) }
      })
    },
    deleteFrame(workspaceId: string, designId: string, frameId: string): Promise<DesignHistoryState> {
      requireDesign(workspaceId, designId)
      return history.serial(designId, async () => {
        const list = (await readCanvas(workspaceId, designId)).frames
        const index = list.findIndex((entry) => entry.id === frameId)
        const html = index < 0 ? undefined : await readFrame(workspaceId, designId, list[index]).catch(() => undefined)
        await frames.remove(workspaceId, designId, null, frameId)
        if (html !== undefined) history.record(designId, { kind: 'delete', frameId, frame: list[index], html, index })
        return history.state(designId)
      })
    },
    duplicateFrame(workspaceId: string, designId: string, frameId: string): Promise<DesignFrameEditResult> {
      requireDesign(workspaceId, designId)
      return history.serial(designId, async () => {
        const frame = await frames.duplicate(workspaceId, designId, frameId)
        const index = (await readCanvas(workspaceId, designId)).frames.findIndex((entry) => entry.id === frame.id)
        history.record(designId, { kind: 'create', frameId: frame.id, frame, html: await readFrame(workspaceId, designId, frame), index })
        return { frame, history: history.state(designId) }
      })
    },
    undo(workspaceId: string, designId: string): Promise<DesignHistoryResult> {
      requireDesign(workspaceId, designId)
      return history.step(workspaceId, designId, 'undo')
    },
    redo(workspaceId: string, designId: string): Promise<DesignHistoryResult> {
      requireDesign(workspaceId, designId)
      return history.step(workspaceId, designId, 'redo')
    },
    history(workspaceId: string, designId: string): DesignHistoryState {
      requireDesign(workspaceId, designId)
      return history.state(designId)
    },
    async renderRequest(workspaceId: string, designId: string, frameId: string, options: { capture: boolean; script?: string; scale?: 1 | 2 }): Promise<DesignRenderRequest> {
      const frame = (await this.canvas(workspaceId, designId)).frames.find((entry) => entry.id === frameId)
      if (!frame) throw new Error('Frame not found')
      const html = await this.frameHtml(workspaceId, designId, frameId)
      const size = (value: number): number => Math.min(8_000, Math.max(1, Math.round(value)))
      return {
        path: `/design-files/${this.open(workspaceId, designId)}/${designId}/${FRAME_BOOTSTRAP_PATH}`, html,
        base: frame.file.includes('/') ? frame.file.slice(0, frame.file.lastIndexOf('/') + 1) : './',
        width: size(frame.width), height: size(frame.height), scale: options.scale ?? 1, capture: options.capture,
        ...(options.script === undefined ? {} : { script: options.script })
      }
    },
    async pdfRequest(workspaceId: string, designId: string, scope: { pageId?: string; frameIds?: string[] } = {}): Promise<DesignPdfRequest> {
      requireDesign(workspaceId, designId)
      const canvas = await readCanvas(workspaceId, designId)
      if (scope.pageId !== undefined && !canvas.pages.some((page) => page.id === scope.pageId)) throw new Error('Page not found')
      const wanted = scope.frameIds ? new Set(scope.frameIds) : undefined
      if (wanted) for (const frameId of wanted) if (!canvas.frames.some((frame) => frame.id === frameId)) throw new Error(`Frame ${frameId} not found`)
      const pageOrder = new Map(canvas.pages.map((page, index) => [page.id, index]))
      const selected = canvas.frames
        .filter((frame) => (scope.pageId === undefined || frame.page === scope.pageId) && (!wanted || wanted.has(frame.id)))
        .sort((a, b) => pageOrder.get(a.page)! - pageOrder.get(b.page)! || a.y - b.y || a.x - b.x)
      if (!selected.length) throw new Error('There are no frames to export')
      if (selected.length > DESIGN_PDF_MAX_FRAMES) throw new Error(`A PDF can include at most ${DESIGN_PDF_MAX_FRAMES} frames`)
      const library = await ensureLibrary(workspaceId, designId)
      const path = `/design-files/${this.open(workspaceId, designId)}/${designId}/${FRAME_BOOTSTRAP_PATH}`
      const size = (value: number): number => Math.min(8_000, Math.max(1, Math.round(value)))
      return {
        frames: await Promise.all(selected.map(async (frame) => ({
          name: frame.name.slice(0, 200), path, html: composeFrame(await readFrame(workspaceId, designId, frame), library),
          base: frame.file.includes('/') ? frame.file.slice(0, frame.file.lastIndexOf('/') + 1) : './',
          width: size(frame.width), height: size(frame.height)
        })))
      }
    },
    select(workspaceId: string, designId: string, selection: DesignSelection[], sent = false): void {
      requireDesign(workspaceId, designId)
      if (sent) {
        frames.aim(designId, selection.map(({ frameId, selector, box }) => ({ frameId, selector, box })))
        return
      }
      selections.set(designId, selection.map(({ source: _source, component: _component, inComponent: _inComponent, textOnly: _textOnly, ...entry }) => entry))
    },
    selection(workspaceId: string, designId: string): DesignSelection[] {
      requireDesign(workspaceId, designId)
      return selections.get(designId) ?? []
    },
    async handoffPlan(workspaceId: string, designId: string, projectId?: string, full = false): Promise<{ update: boolean; added: DesignFrame[]; changed: DesignFrame[]; removed: string[]; library: boolean; baseline: Omit<DesignHandoffBaseline, 'taskId'> }> {
      requireDesign(workspaceId, designId)
      const all = (await readCanvas(workspaceId, designId)).frames
      const stored = projectId ? await readHandoff(workspaceId, designId) : null
      const last = stored?.projectId === projectId ? stored : null
      const update = Boolean(last) && !full
      const baseline: Omit<DesignHandoffBaseline, 'taskId'> = { projectId: projectId ?? '', at: now(), library: await libraryRevision(workspaceId, designId), frames: {}, before: {} }
      const added: DesignFrame[] = []
      const changed: DesignFrame[] = []
      for (const frame of all) {
        const known = last?.frames[frame.id]
        if (frame.locked) {
          if (known) baseline.frames[frame.id] = known
          continue
        }
        const html = await readFrame(workspaceId, designId, frame)
        baseline.frames[frame.id] = { name: frame.name, html }
        if (!update || !known) added.push(frame)
        else if (known.html !== html) {
          changed.push(frame)
          baseline.before[frame.id] = known.html
        }
      }
      const removed = update ? Object.entries(last!.frames).filter(([id]) => !all.some((frame) => frame.id === id)).map(([, frame]) => frame.name) : []
      return { update, added, changed, removed, library: update && last!.library !== baseline.library, baseline }
    },
    async recordHandoff(workspaceId: string, designId: string, baseline: Omit<DesignHandoffBaseline, 'taskId'>, taskId: string): Promise<void> {
      requireDesign(workspaceId, designId)
      const file = handoffFile(workspaceId, designId)
      await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
      await writeFile(file, JSON.stringify({ ...baseline, taskId }))
    },
    async frameChanges(workspaceId: string, designId: string, frameId: string): Promise<string | null> {
      const html = await this.frameHtml(workspaceId, designId, frameId, false)
      const before = (await readHandoff(workspaceId, designId))?.before[frameId]
      if (before === undefined) return null
      const diff = lineDiff(before, html)
      return diff.length < html.length ? diff : null
    },
    async library(workspaceId: string, designId: string): Promise<DesignLibrary> {
      requireDesign(workspaceId, designId)
      const library = await ensureLibrary(workspaceId, designId)
      return { tokens: library.tokens, components: summaries(library) }
    },
    async resolvedLibrary(workspaceId: string, designId: string): Promise<Library> {
      requireDesign(workspaceId, designId)
      return ensureLibrary(workspaceId, designId)
    },
    async exportTokens(workspaceId: string, designId: string, format: 'json' | 'css' | 'tailwind' | 'markdown'): Promise<unknown> {
      requireDesign(workspaceId, designId)
      return exportTokens((await ensureLibrary(workspaceId, designId)).tokens, format)
    },
    async setTokens(workspaceId: string, designId: string, changes: { tokens?: unknown; themes?: unknown }): Promise<DesignTokens> {
      requireDesign(workspaceId, designId)
      const next = mergeTokens((await ensureLibrary(workspaceId, designId)).tokens, changes)
      await writeOwned(workspaceId, designId, 'tokens.json', `${JSON.stringify(next, null, 2)}\n`)
      await libraryChanged(workspaceId, designId, ['tokens.json'])
      return next
    },
    async component(workspaceId: string, designId: string, name: string): Promise<{ name: string; html: string; slots: string[] }> {
      requireDesign(workspaceId, designId)
      const component = (await ensureLibrary(workspaceId, designId)).components.get(name)
      if (!component) throw new Error(`Component ${name} not found. Call design_components for the list.`)
      return { name, html: component.source, slots: component.slots }
    },
    async setComponent(workspaceId: string, designId: string, name: string, html: string): Promise<DesignComponentSummary> {
      requireDesign(workspaceId, designId)
      if (!NAME.test(name)) throw new Error('Component names are lowercase words joined by dashes, like pricing-card')
      const parsed = parseComponent(name, html)
      if (!/^<[a-zA-Z]/.test(parsed.markup)) throw new Error('A component needs one root element after its optional <!-- description --> and <style>')
      if (new RegExp(`<anvil-use\\b[^>]*component=["']?${name}["'\\s>/]`, 'i').test(parsed.markup)) throw new Error('A component cannot use itself')
      await writeOwned(workspaceId, designId, `components/${name}.html`, html)
      await libraryChanged(workspaceId, designId, [`components/${name}.html`])
      return { name, description: parsed.description, slots: parsed.slots }
    },
    async deleteComponent(workspaceId: string, designId: string, name: string): Promise<void> {
      requireDesign(workspaceId, designId)
      if (!(await ensureLibrary(workspaceId, designId)).components.has(name)) throw new Error(`Component ${name} not found`)
      await writeOwned(workspaceId, designId, `components/${name}.html`, undefined)
      await libraryChanged(workspaceId, designId, [`components/${name}.html`])
    },
    activity(workspaceId: string, designId: string) {
      requireDesign(workspaceId, designId)
      return frames.activity(designId)
    },
    authorized(token: string, designId: string): boolean {
      return tokens.get(token)?.designId === designId
    },
    async file(token: string, designId: string, path: string): Promise<string | undefined> {
      const entry = tokens.get(token)
      if (!entry || entry.designId !== designId) return undefined
      return inside(entry.workspaceId, designId, path)
    },
    async preview(token: string, designId: string, frameId?: string): Promise<string | undefined> {
      const entry = tokens.get(token)
      if (!entry || entry.designId !== designId) return undefined
      try {
        return await renderPreviewHtml(entry.workspaceId, designId, token, frameId)
      } catch {
        return undefined
      }
    },
    close(): void {
      frames.close()
      for (const designId of [...watchers.keys()]) unwatch(designId)
    }
  }
}

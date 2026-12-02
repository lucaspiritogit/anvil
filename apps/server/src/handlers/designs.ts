import type { HandlerContext, HandlerRegistry } from '../handler-registry'
import type { createDesigns } from '../design/designs'
import { createDesignBundles } from '../design/bundle'
import { DesignPdfUnavailableError, type DesignPdfRequest, type DesignPdfResult, type DesignRenderRequest, type DesignRenderResult } from '@anvil/protocol/browser-host'
import type { DesignPdfExport } from '@anvil/protocol/design'
import type { IpcRequests } from '@anvil/protocol/ipc-requests'
import type { Task, TaskImageAttachment } from '@anvil/protocol/types'
import { getAgent } from '../agents/registry'
import { designHandoffPrompt } from '../agents/task-prompts'
import { validateTaskImages } from '../task-images'

const IMAGE_PROTOCOLS = ['acp', 'codex-app-server', 'claude-code']
const MAX_HANDOFF_SCREENSHOTS = 6

export interface DesignHandlerDependencies {
  render?: (taskId: string, request: DesignRenderRequest) => Promise<DesignRenderResult>
  pdf?: (taskId: string, request: DesignPdfRequest) => Promise<DesignPdfResult>
  startTask(input: IpcRequests['tasks:start'], context: HandlerContext): Promise<Task>
}

export function registerDesignHandlers(ipc: HandlerRegistry, designs: ReturnType<typeof createDesigns>, { render, pdf, startTask }: DesignHandlerDependencies): void {
  const bundles = createDesignBundles(designs)
  ipc.handle('designs:export', ({ workspaceId, designId }) => bundles.exportBundle(workspaceId, designId))
  ipc.handle('designs:exportPdf', async ({ workspaceId, designId, pageId, frameIds }): Promise<DesignPdfExport> => {
    const design = designs.list(workspaceId).find((entry) => entry.id === designId)
    if (!design) throw new Error('Design not found')
    const request = await designs.pdfRequest(workspaceId, designId, { ...(pageId ? { pageId } : {}), ...(frameIds ? { frameIds } : {}) })
    if (!pdf) throw new DesignPdfUnavailableError()
    let result: DesignPdfResult
    try {
      result = await pdf(`pdf-${designId}`, request)
    } catch (error) {
      if (error instanceof Error && /browser host is unavailable|PDF rendering is unavailable/.test(error.message)) throw new DesignPdfUnavailableError()
      throw error
    }
    const clean = (value: string): string => value.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim()
    const stem = clean(design.name) || 'design'
    const page = pageId ? clean((await designs.canvas(workspaceId, designId)).pages.find((entry) => entry.id === pageId)?.name ?? '') : ''
    return { filename: `${stem}${page ? `-${page}` : ''}.pdf`, pdf: result.pdf, pages: request.frames.length }
  })
  ipc.handle('designs:import', ({ workspaceId, bytes, name }) => bundles.importBundle(workspaceId, bytes, name))
  ipc.handle('designs:list', (workspaceId) => designs.list(workspaceId))
  ipc.handle('designs:create', ({ workspaceId, name }) => designs.create(workspaceId, name))
  ipc.handle('designs:rename', ({ workspaceId, designId, name }) => designs.rename(workspaceId, designId, name))
  ipc.handle('designs:delete', ({ workspaceId, designId }) => designs.remove(workspaceId, designId))
  ipc.handle('designs:open', ({ workspaceId, designId }) => designs.open(workspaceId, designId))
  ipc.handle('designs:select', ({ workspaceId, designId, selection }) => designs.select(workspaceId, designId, selection))
  ipc.handle('designs:link', ({ workspaceId, designId, projectId }) => designs.link(workspaceId, designId, projectId))
  ipc.handle('designs:library', ({ workspaceId, designId }) => designs.library(workspaceId, designId))
  ipc.handle('designs:activity', ({ workspaceId, designId }) => designs.activity(workspaceId, designId))
  ipc.handle('designs:canvas', ({ workspaceId, designId }) => designs.canvas(workspaceId, designId))
  ipc.handle('designs:addPage', ({ workspaceId, designId, name }) => designs.addPage(workspaceId, designId, name))
  ipc.handle('designs:renamePage', ({ workspaceId, designId, pageId, name }) => designs.renamePage(workspaceId, designId, pageId, name))
  ipc.handle('designs:deletePage', ({ workspaceId, designId, pageId }) => designs.deletePage(workspaceId, designId, pageId))
  ipc.handle('designs:viewPage', ({ workspaceId, designId, pageId }) => designs.viewPage(workspaceId, designId, pageId))
  ipc.handle('designs:addReferences', async ({ workspaceId, designId, images, place }) =>
    designs.addReferences(workspaceId, designId, await validateTaskImages(images), place))
  ipc.handle('designs:frame', ({ workspaceId, designId, frameId }) => designs.frameContent(workspaceId, designId, frameId))
  ipc.handle('designs:editElement', ({ workspaceId, designId, frameId, revision, operations, coalesce }) => designs.editElement(workspaceId, designId, frameId, revision, operations, coalesce))
  ipc.handle('designs:updateFrame', ({ workspaceId, designId, frameId, patch, coalesce }) => designs.updateFrame(workspaceId, designId, frameId, patch, coalesce))
  ipc.handle('designs:deleteFrame', ({ workspaceId, designId, frameId }) => designs.deleteFrame(workspaceId, designId, frameId))
  ipc.handle('designs:duplicateFrame', ({ workspaceId, designId, frameId }) => designs.duplicateFrame(workspaceId, designId, frameId))
  ipc.handle('designs:undo', ({ workspaceId, designId }) => designs.undo(workspaceId, designId))
  ipc.handle('designs:redo', ({ workspaceId, designId }) => designs.redo(workspaceId, designId))
  ipc.handle('designs:history', ({ workspaceId, designId }) => designs.history(workspaceId, designId))
  ipc.handle('designs:handoff', async (input, context) => {
    const design = designs.list(input.workspaceId).find((entry) => entry.id === input.designId)
    if (!design) throw new Error('Design not found')
    const all = (await designs.canvas(input.workspaceId, design.id)).frames
    const frames = input.frameIds ? all.filter((frame) => input.frameIds!.includes(frame.id)) : all
    if (!frames.length) throw new Error('Choose at least one frame to hand off')
    const agent = getAgent(input.agentId)
    if (!agent) throw new Error(`Unknown agent: ${input.agentId}`)
    const images: TaskImageAttachment[] = []
    if (render && IMAGE_PROTOCOLS.includes(agent.executionProtocol ?? '')) {
      for (const frame of frames.slice(0, MAX_HANDOFF_SCREENSHOTS)) {
        try {
          const { png } = await render(`handoff-${design.id}`, await designs.renderRequest(input.workspaceId, design.id, frame.id, { capture: true }))
          if (png) images.push({ filename: `${frame.id}.png`, mimeType: 'image/png', bytes: new Uint8Array(Buffer.from(png, 'base64')) })
        } catch {
          break
        }
      }
    }
    return startTask({
      workspaceId: input.workspaceId, projectId: input.projectId, agentId: agent.id,
      prompt: designHandoffPrompt(design, frames, images.length > 0, input.instructions),
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(images.length ? { images } : {})
    }, context)
  })
}

import type { JSX } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Design, DesignCanvas } from '@anvil/protocol/design'
import { DESIGN_PDF_MAX_FRAMES, designPdfTimeoutMs, isDesignPdfUnavailable } from '@anvil/protocol/browser-host'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { downloadBlob } from '../../state/download'
import { btn, cn, modal } from '../../ui'
import { frameDirectory, orderPdfFrames, pdfFileStem, printDocument } from './design-print'

type Scope = 'page' | 'all' | 'selected'
type PrintJob = { title: string; base: string; frames: Array<{ id: string; name: string; width: number; height: number; html: string; base: string }> }
type PrintState = 'preparing' | 'printed' | 'failed'

const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

function PrintView({ job, onState }: { job: PrintJob; onState: (state: PrintState, error?: string) => void }): JSX.Element {
  const view = useRef<HTMLIFrameElement>(null)
  const started = useRef(false)
  const document = useMemo(() => printDocument(job.title, job.base, job.frames), [job])

  const start = (): void => {
    const target = view.current?.contentWindow
    if (!target || started.current) return
    started.current = true
    const frames = Array.from(target.document.querySelectorAll('iframe'))
    const pending = new Set(frames.map((_frame, index) => index))
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (error?: string): void => {
      clearTimeout(timer)
      target.removeEventListener('message', receive)
      if (error) {
        onState('failed', error)
        return
      }
      target.focus()
      target.print()
      onState('printed')
    }
    const receive = (event: MessageEvent): void => {
      if (event.data?.type !== 'anvil:settled' || !pending.delete(event.data.print)) return
      if (!pending.size) finish()
    }
    target.addEventListener('message', receive)
    timer = setTimeout(() => finish('The print view timed out while frames were loading'), designPdfTimeoutMs(frames.length))
    frames.forEach((frame, index) => {
      const entry = job.frames[index]
      frame.contentWindow?.postMessage({ type: 'anvil:frame', html: entry.html, base: entry.base, print: index }, '*')
    })
  }

  return <iframe ref={view} srcDoc={document} title="Print view" onLoad={start} className="block h-[60vh] w-full border border-line bg-void" />
}

export function DesignPdfDialog({ workspaceId, design, onClose }: { workspaceId: string; design: Design; onClose: () => void }): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useStore((state) => state.activeDesignId === design.id)
  const activeCanvas = useStore((state) => state.designCanvas)
  const currentPageId = useStore((state) => state.designPageId)
  const selectedFrameId = useStore((state) => state.designFrameId)
  const selection = useStore((state) => state.designSelection)
  const [loadedCanvas, setLoadedCanvas] = useState<DesignCanvas | null>(null)
  const canvas = active && activeCanvas ? activeCanvas : loadedCanvas
  const [scope, setScope] = useState<Scope>('page')
  const [phase, setPhase] = useState<'choose' | 'rendering' | 'print'>('choose')
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [job, setJob] = useState<PrintJob | null>(null)
  const [printState, setPrintState] = useState<PrintState>('preparing')
  const [printKey, setPrintKey] = useState(0)
  const open = useRef(true)

  useEffect(() => {
    dialog.current?.showModal()
    return () => {
      open.current = false
      dialog.current?.close()
    }
  }, [])

  useEffect(() => {
    if (active && activeCanvas) return
    let current = true
    window.anvil.designs.canvas(workspaceId, design.id).then((next) => { if (current) setLoadedCanvas(next) }, (cause: unknown) => { if (current) setError(message(cause)) })
    return () => { current = false }
  }, [workspaceId, design.id, active, activeCanvas])

  useEffect(() => {
    if (phase !== 'rendering') return
    const started = Date.now()
    setElapsed(0)
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1_000)), 1_000)
    return () => clearInterval(timer)
  }, [phase])

  const page = canvas?.pages.find((entry) => entry.id === (active ? currentPageId : null)) ?? canvas?.pages[0]
  const selectedIds = useMemo(() => {
    if (!active || !canvas) return []
    const ids = new Set([...(selectedFrameId ? [selectedFrameId] : []), ...selection.map((entry) => entry.frameId)])
    return canvas.frames.filter((frame) => ids.has(frame.id)).map((frame) => frame.id)
  }, [active, canvas, selectedFrameId, selection])
  const chosenScope: Scope = scope === 'selected' && !selectedIds.length ? 'page' : scope
  const request = chosenScope === 'page' ? { pageId: page?.id } : chosenScope === 'selected' ? { frameIds: selectedIds } : {}
  const frames = canvas ? orderPdfFrames(canvas, request) : []
  const count = (pageId?: string): number => canvas ? orderPdfFrames(canvas, { pageId }).length : 0
  const pages = (amount: number): string => `${amount} ${amount === 1 ? 'page' : 'pages'}`
  const tooMany = frames.length > DESIGN_PDF_MAX_FRAMES
  const busy = phase === 'rendering'

  const openPrintView = async (): Promise<void> => {
    const [base, contents] = await Promise.all([
      window.anvil.designs.open(workspaceId, design.id),
      Promise.all(frames.map((frame) => window.anvil.designs.frameHtml(workspaceId, design.id, frame.id)))
    ])
    if (!open.current) return
    setJob({
      title: pdfFileStem(design.name, chosenScope === 'page' ? page?.name : undefined),
      base,
      frames: frames.map((frame, index) => ({ id: frame.id, name: frame.name, width: frame.width, height: frame.height, html: contents[index].html, base: frameDirectory(frame) }))
    })
    setPrintState('preparing')
    setPhase('print')
  }

  const exportPdf = async (): Promise<void> => {
    if (busy || !frames.length || tooMany) return
    setError(null)
    setPhase('rendering')
    try {
      const { filename, blob } = await window.anvil.designs.exportPdf(workspaceId, design.id, request.pageId ? { pageId: request.pageId } : request.frameIds ? { frameIds: request.frameIds } : {})
      if (!open.current) return
      downloadBlob(blob, filename)
      onClose()
    } catch (cause) {
      if (!open.current) return
      if (!isDesignPdfUnavailable(cause)) {
        setError(`Could not export the PDF: ${message(cause)}`)
        setPhase('choose')
        return
      }
      try {
        await openPrintView()
      } catch (failure) {
        if (!open.current) return
        setError(`Could not open the print view: ${message(failure)}`)
        setPhase('choose')
      }
    }
  }

  const option = (value: Scope, label: string, detail: string, disabled = false): JSX.Element => (
    <label className={cn('flex h-8 items-center gap-2 px-2 text-sm', disabled ? 'text-faint' : 'text-fg hover:bg-hover')}>
      <input type="radio" name="design-pdf-scope" value={value} checked={chosenScope === value} disabled={disabled || busy} onChange={() => setScope(value)} />
      <span className="truncate">{label}</span>
      <span className="ml-auto shrink-0 font-mono text-[11px] text-faint">{detail}</span>
    </label>
  )

  return (
    <dialog ref={dialog} aria-labelledby="design-pdf-title" className={cn(modal.panel, phase === 'print' ? modal.width.wide : modal.width.narrow, 'no-drag m-auto text-fg backdrop:bg-black/55')}
      onCancel={(event) => { event.preventDefault(); onClose() }}>
      <h2 id="design-pdf-title" className={modal.title}>{phase === 'print' ? 'Print view' : 'Export PDF'}</h2>
      {phase === 'print' && job ? <>
        <p role="note" className={modal.copy}>
          PDF rendering is not available here because no Anvil desktop app is connected, so Anvil opened a print view instead.
          In the print dialog, choose <strong className="text-fg">Save as PDF</strong> as the destination. Each frame prints on its own page.
        </p>
        <PrintView key={printKey} job={job} onState={(state, failure) => {
          setPrintState(state)
          setError(failure ?? null)
        }} />
        <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-dim">
          {printState === 'preparing' && <Icon icon="loader" size={12} className="animate-spin" aria-hidden="true" />}
          {printState === 'preparing' ? `Preparing ${pages(job.frames.length)}…` : printState === 'printed' ? 'Print dialog opened' : 'The print view did not finish loading'}
        </p>
      </> : <>
        <p className={modal.copy}>Each frame becomes one page at its own size.</p>
        <fieldset className="border border-line py-1" aria-label="Pages to export">
          {option('page', page ? `Current page (${page.name})` : 'Current page', pages(count(page?.id)), !page)}
          {option('all', 'All pages', pages(count()))}
          {selectedIds.length > 0 && option('selected', 'Selected frames', pages(selectedIds.length))}
        </fieldset>
        {tooMany && <p className="mt-2 text-xs text-danger">A PDF can include at most {DESIGN_PDF_MAX_FRAMES} frames.</p>}
        {canvas && !frames.length && <p className="mt-2 text-xs text-faint">There are no frames to export.</p>}
        {busy && <p role="status" className="mt-3 flex items-center gap-1.5 text-xs text-dim">
          <Icon icon="loader" size={12} className="animate-spin" aria-hidden="true" />
          Rendering {pages(frames.length)}… {elapsed}s
        </p>}
      </>}
      {error && <p role="alert" className="mt-3 text-xs text-danger break-words">{error}</p>}
      <div className={modal.actions}>
        <span />
        <span className="flex gap-2">
          <button type="button" className={btn.ghost} onClick={onClose}>{phase === 'print' ? 'Close' : 'Cancel'}</button>
          {phase === 'print'
            ? <button type="button" className={btn.primary} disabled={printState === 'preparing'} onClick={() => { setError(null); setPrintState('preparing'); setPrintKey((value) => value + 1) }}>Print again</button>
            : <button type="button" className={btn.primary} disabled={busy || !frames.length || tooMany} onClick={() => void exportPdf()}>
              {busy ? 'Exporting…' : 'Export PDF'}
            </button>}
        </span>
      </div>
    </dialog>
  )
}

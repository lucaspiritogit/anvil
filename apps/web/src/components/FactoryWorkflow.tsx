import { useLayoutEffect, useRef, useState } from 'react'
import { strategyModel, factoryRoutes, type FactoryBlueprint, type FactoryEdit, type FactoryFiles, type FactoryInspection, type ModelTier } from '@anvil/protocol/factories'
import { FactoryModelPicker } from './FactoryModelPicker'
import { describeModel } from '../model-options'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { btn, cn } from '../ui'

const title = (id: string) => id.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
const link = 'inline-flex items-center gap-1.5 text-xs text-dim hover:text-fg focus-visible:outline-accent'

function layout(blueprint: FactoryBlueprint) {
  const ids = ['start', ...Object.keys(blueprint.stages), 'end']
  const last = ids.length - 1
  const width = 272 + (last - 2) * 158
  const x = (i: number) => i === 0 ? 30 : i === last ? width - 30 : 136 + (i - 1) * 158
  const positions = new Map(ids.map((id, i) => [id, i]))
  const top: [number, number][][] = []
  const bottom: [number, number][][] = []
  const routes = ids.slice(0, -1).flatMap((id, i) => {
    const direct = new Set<string>()
    return factoryRoutes((i ? blueprint.stages[id] : blueprint.start).to).map((edge, index) => {
      const j = positions.get(edge.stage)!
      const straight = j === i + 1 && !direct.has(edge.stage)
      direct.add(edge.stage)
      const upper = j === i || (j > i && j !== last)
      const label = typeof edge['x-anvil-label'] === 'string' ? edge['x-anvil-label'] : edge.when ? 'Route ' + (index + 1) : ''
      return { id, i, j, straight, upper, track: 0, label, condition: edge.when }
    })
  })
  const span = ({ i, j }: { i: number; j: number }) => Math.abs(j - i)
  for (const route of routes.filter(r => !r.straight).sort((a, b) => span(a) - span(b))) {
    const tracks = route.upper ? top : bottom
    const start = Math.min(route.i, route.j)
    const end = Math.max(route.i, route.j)
    let lane = tracks.findIndex(track => track.every(([a, b]) => end < a || start > b))
    if (lane < 0) lane = tracks.push([]) - 1
    tracks[lane].push([start, end])
    route.track = lane
  }
  const mid = 54 + top.length * 28
  const height = mid + 54 + bottom.length * 28
  return { ids, last, width, height, mid, routes, x }
}

export function FactoryWorkflow({ blueprint, files, edit, amend, defaultModel, workerModels }: Pick<FactoryInspection, 'defaultModel' | 'workerModels'> & {
  amend: (change: FactoryEdit) => void
  blueprint: FactoryBlueprint
  files: FactoryFiles
  edit: (path: string, stage?: string) => void
}) {
  const [selected, setSelected] = useState<string>()
  const [zoom, setZoom] = useState(1)
  const board = useRef<HTMLDivElement>(null)
  const { stages } = blueprint
  const { ids, last, width, height, mid, routes, x } = layout(blueprint)
  useLayoutEffect(() => {
    const element = board.current!
    const resize = () => setZoom(Math.min(1, Math.max(0.75, element.clientWidth / width)))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [width])
  const current = selected && ids.includes(selected) ? selected : undefined
  const stage = current ? stages[current] : undefined
  const name = (id: string) => stages[id]?.displayName || title(id)
  const select = (id: string) => {
    setSelected(id)
    board.current?.querySelectorAll('button')[ids.indexOf(id)]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const editYaml = () => edit('factory.yaml', current)
  const gated = (id: string) => Object.keys(stages[id]?.gates ?? {}).length > 0
  const prompt = stage?.prompt
  const worker = stage?.worker ?? blueprint.worker
  const workerModel = workerModels?.[worker]
  const shared = Object.values(stages).filter(node => node.worker === worker).length
  return <>
    <div className="overflow-auto" ref={board}>
      <div className="relative mx-auto" style={{ width, height, zoom }}>
        <svg width={width} height={height} aria-hidden="true">
          <defs>
            {['active', 'rest'].map(key => <marker key={key} id={'factory-' + key} markerWidth="7" markerHeight="8" refX="5" refY="4" orient="auto">
              <path d="M1 1 L5 4 L1 7" strokeWidth="1.3" fill="none" stroke={key === 'active' ? 'var(--color-fg)' : 'var(--color-faint)'} />
            </marker>)}
          </defs>
          {routes.map(({ id, i, j, straight, upper, track, label, condition }, key) => {
            const active = id === current
            const sign = upper ? -1 : 1
            const a = x(i) - (i === j ? 26 : 0)
            const b = x(j) + (i === j ? 26 : j === last ? (track % 3 - 1) * 9 : 0)
            const y = mid + sign * (62 + track * 28)
            const d = straight ? 'M' + (x(i) + (i ? 62 : 21)) + ' ' + mid + ' H' + (x(j) - (j === last ? 24 : 65))
              : 'M' + a + ' ' + (mid + sign * (i ? 31 : 14)) + ' V' + y + ' H' + b + ' V' + (mid + sign * (j === last ? 17 : 34))
            return <g key={key} className={active ? 'text-fg' : 'text-faint'}>
              <title>{condition || name(id) + ' → ' + name(ids[j])}</title>
              <path d={d} fill="none" stroke="currentColor" strokeWidth={active ? 1.4 : 1.1} markerEnd={active ? 'url(#factory-active)' : 'url(#factory-rest)'} />
              {!straight && label && <text x={(a + b) / 2} y={y + 4} textAnchor="middle" fill="currentColor" stroke="var(--color-canvas)" strokeWidth="7" paintOrder="stroke" className={cn('text-[11px]', !active && 'text-dim')}>
                {label.length > 18 ? label.slice(0, 16) + '…' : label}
              </text>}
            </g>
          })}
        </svg>
        {ids.map((id, i) => {
          const node = stages[id]
          const choice = node && (node['x-anvil-model'] ?? strategyModel(blueprint, id) ?? workerModels?.[node.worker] ?? defaultModel)
          const modelName = choice && describeModel(choice.model, choice.agentId).name
          return <button type="button" key={id} disabled={i === last || (i === 0 && !Array.isArray(blueprint.start.to))} aria-pressed={current === id} title={node ? [name(id), node.worker, modelName].filter(Boolean).join(' · ') : name(id)}
            onClick={() => { if (current === id) setSelected(undefined); else select(id) }} style={{ top: mid, left: x(i) }}
            className={cn('absolute -translate-x-1/2 -translate-y-1/2 overflow-hidden border focus-visible:outline-accent',
              current === id ? 'border-soft bg-hover' : 'border-line-strong bg-raised enabled:hover:bg-hover',
              node ? 'h-[64px] w-[128px] rounded-ui-lg px-3 text-left' : 'h-7 w-[46px] rounded-full text-center text-[12px] text-dim')}>
            {node ? <>
              <span className="flex items-center justify-between gap-1 text-[13px] font-semibold">
                <span className="truncate">{name(id)}</span>
                {gated(id) && <span aria-label="Waits for you" className="text-accent"><Icon icon={FEATURE_ICON.humanGate} size={14} /></span>}
              </span>
              <span className="block truncate text-xs text-dim">{[title(node.worker), modelName].filter(Boolean).join(' · ')}</span>
            </> : name(id)}
          </button>
        })}
      </div>
    </div>
    {!current ? <p className="mt-2 flex items-center justify-center gap-1.5 text-dim">
      Select a step to see its instructions and model.
      {Object.keys(stages).some(gated) && <><Icon icon={FEATURE_ICON.humanGate} className="ml-2 text-accent" size={13} />Waits for you</>}
    </p> : <section aria-label={name(current)} className="mt-3 border-t border-line pt-4 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="text-[15px] font-semibold">{name(current)}</h3>
        {stage && <>
          <button className={link} onClick={() => typeof prompt === 'object' ? edit(prompt.file) : editYaml()}><Icon icon="pencil" size={13} />Edit prompt</button>
          <button className={link} onClick={() => edit('workers/' + stage.worker + '/worker.md')}><Icon icon={FEATURE_ICON.worker} size={14} />Edit {title(stage.worker).toLowerCase()}</button>
        </>}
        <button className={link} onClick={editYaml}><Icon icon="file-code" size={13} />Edit YAML</button>
        <button className={cn(btn.icon, 'ml-auto grid place-items-center')} aria-label="Close step" onClick={() => setSelected(undefined)}><Icon icon="x" size={14} /></button>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_280px] gap-x-8 gap-y-5 max-[760px]:grid-cols-1">
        <div className="space-y-3">
          <p className="whitespace-pre-wrap text-soft">{typeof prompt === 'object' ? files[prompt.file].trim() : prompt ?? 'Entry routes are checked in order.'}</p>
          {Object.entries(stage?.gates ?? {}).map(([key, gate]) => <details key={current + key} className="text-xs">
            <summary className="cursor-pointer text-dim hover:text-fg">{gate.when ? 'May wait for you' : 'Waits for you'} · {title(key)}</summary>
            <div className="mt-2 space-y-1 text-soft">
              {gate.when && <p>{gate.when}</p>}<p>{gate.prompt}</p><p className="text-dim">{gate.outputs}</p>
            </div>
          </details>)}
        </div>
        <div className="space-y-5">
          <div className="space-y-2">
            {stage && blueprint['x-anvil-strategy']?.profile === 'balanced' && <label className="flex justify-between text-xs">Balanced tier
              <select className="bg-canvas" value={stage['x-anvil-tier'] ?? ''} onChange={event => amend({ kind: 'stage-tier', stage: current, tier: event.target.value as ModelTier || undefined })}>
                <option value="">Automatic</option><option value="economy">Economy</option><option value="standard">Standard</option><option value="strong">Strong</option>
              </select>
            </label>}
            {stage && <FactoryModelPicker label="This step" value={stage['x-anvil-model']} inherited={strategyModel(blueprint, current) ?? workerModel ?? defaultModel}
              onChange={selection => amend({ kind: 'stage-model', stage: current, model: selection })} />}
            <FactoryModelPicker label={title(worker) + ' default'} value={workerModel} inherited={defaultModel}
              onChange={selection => amend({ kind: 'worker-model', worker, model: selection })} />
            {shared > 1 && <p className="text-xs text-dim">{title(worker)} runs {shared} steps.</p>}
          </div>
          <div>
            <h4 className="text-xs font-medium text-dim">Then</h4>
            <ol>
              {factoryRoutes((stage ?? blueprint.start).to).map(({ stage: target, when }, i) => <li key={i} className="py-1.5 text-xs leading-normal">
                <button disabled={target === 'end'} className="font-medium text-fg enabled:hover:underline disabled:text-dim" onClick={() => select(target)}>→ {name(target)}</button>
                {when && <span className="block text-dim">{when}</span>}
              </li>)}
            </ol>
          </div>
        </div>
      </div>
    </section>}
  </>
}

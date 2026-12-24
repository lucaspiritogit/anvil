import { useLayoutEffect, useRef, useState } from 'react'
import { strategyModel, factoryRoutes, type FactoryBlueprint, type FactoryFiles, type FactoryInspection } from '@anvil/protocol/factories'
import { FactoryModelPicker } from './FactoryModelPicker'
import { setStageTier, setStageModel, setWorkerModel } from './factory-models'
import { describeModel } from '../model-options'
import { FEATURE_ICON } from '../feature-icons'
import { Icon } from '../icons'
import { btn, cn } from '../ui'

const title = (id: string) => id.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
const link = 'inline-flex items-center gap-1.5 text-xs text-ember-400 hover:underline focus-visible:outline-accent'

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

export function FactoryWorkflow({ blueprint, files, edit, change, defaultModel, workerModels }: Pick<FactoryInspection, 'defaultModel' | 'workerModels'> & {
  change: (path: string, text: string) => void
  blueprint: FactoryBlueprint
  files: FactoryFiles
  edit: (path: string, stage?: string) => void
}) {
  const [selected, setSelected] = useState(Array.isArray(blueprint.start.to) ? 'start' : blueprint.start.to)
  const [manualZoom, setZoom] = useState<number>()
  const [fit, setFit] = useState(1)
  const board = useRef<HTMLDivElement>(null)
  const { stages } = blueprint
  const { ids, last, width, height, mid, routes, x } = layout(blueprint)
  useLayoutEffect(() => {
    const element = board.current!
    const resize = () => setFit(Math.min(1, Math.max(0.75, element.clientWidth / width)))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [width])
  const zoom = manualZoom ?? fit
  const current = ids.includes(selected) ? selected : ids[1]
  const stage = current === 'start' ? undefined : stages[current]
  const name = (id: string) => stages[id]?.displayName || title(id)
  const select = (id: string) => {
    setSelected(id)
    board.current?.querySelectorAll('button')[ids.indexOf(id)]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const editYaml = () => edit('factory.yaml', current)
  const hasGates = Object.values(stages).some(s => Object.keys(s.gates ?? {}).length)
  const prompt = stage?.prompt
  const worker = stage?.worker ?? blueprint.worker
  const workerPath = 'workers/' + worker + '/worker.md'
  const workerModel = workerModels?.[worker]
  const shared = Object.values(stages).filter(node => node.worker === worker).length
  return <>
    <div className="analytics-grid overflow-auto" ref={board}>
      <div className="relative mx-auto" style={{ width, height, zoom }}>
        <svg width={width} height={height} aria-hidden="true">
          <defs>
            {['active', 'rest'].map(key => <marker key={key} id={'factory-' + key} markerWidth="7" markerHeight="8" refX="5" refY="4" orient="auto">
              <path d="M1 1 L5 4 L1 7" strokeWidth="1.3" fill="none" stroke={key === 'active' ? 'var(--color-accent)' : 'var(--color-dim)'} />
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
            return <g key={key} className={active ? 'text-accent' : 'text-dim'}>
              <title>{condition || name(id) + ' → ' + name(ids[j])}</title>
              <path d={d} fill="none" stroke="currentColor" strokeWidth={active ? 1.8 : 1.2} markerEnd={active ? 'url(#factory-active)' : 'url(#factory-rest)'} />
              {!straight && label && <text x={(a + b) / 2} y={y + 4} textAnchor="middle" fill="currentColor" stroke="var(--color-canvas)" strokeWidth="7" paintOrder="stroke" className="text-[11px] font-medium">
                {label.length > 18 ? label.slice(0, 16) + '…' : label}
              </text>}
            </g>
          })}
        </svg>
        {ids.map((id, i) => {
          const node = stages[id]
          const choice = node && (node['x-anvil-model'] ?? strategyModel(blueprint, id) ?? workerModels?.[node.worker] ?? defaultModel)
          const modelName = choice && describeModel(choice.model, choice.agentId).name
          const gated = Object.keys(node?.gates ?? {}).length > 0
          return <button type="button" key={id} disabled={i === last} aria-pressed={current === id} title={node ? [name(id), node.worker, modelName].filter(Boolean).join(' · ') : name(id)}
            onClick={() => select(id)} style={{ top: mid, left: x(i) }}
            className={cn('absolute -translate-x-1/2 -translate-y-1/2 overflow-hidden border focus-visible:outline-accent',
              current === id ? 'border-accent bg-ember-950' : 'border-line-strong bg-raised enabled:hover:border-dim',
              node ? 'h-[68px] w-[128px] rounded-ui-lg px-2.5 pt-1.5 text-left' : 'h-7 w-[46px] rounded-full text-center text-[12px] text-dim')}>
            {node ? <>
              <span aria-hidden="true" className={cn('dither-tail absolute inset-x-0 top-0 h-1.5 [--tail:84px]', current === id ? 'text-accent' : gated ? 'text-warn' : 'text-run')} />
              <span className="flex items-center justify-between gap-1 text-[13px] font-semibold">
                <span className="truncate">{name(id)}</span>
                {gated && <span aria-label="Human gate" className="text-warn"><Icon icon={FEATURE_ICON.humanGate} size={14} /></span>}
              </span>
              <span className="flex items-center gap-1.5 text-xs text-dim"><Icon icon={FEATURE_ICON.worker} size={13} className="shrink-0" /><span className="truncate">{title(node.worker)}</span></span>
              {modelName && <span className="block truncate text-[11px] text-ember-400">{modelName}</span>}
            </> : name(id)}
          </button>
        })}
      </div>
    </div>
    <div className="flex items-center gap-2 border-b border-line bg-canvas px-3 pb-2 text-[11px] text-dim">
      {hasGates && <><Icon icon={FEATURE_ICON.humanGate} className="text-warn" size={13} /> Human gate</>}
      <div className="ml-auto flex items-center gap-1 font-mono">
        <button className={cn(btn.icon, 'grid place-items-center')} aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(Math.max(0.5, zoom - 0.125))}><Icon icon="minus" size={14} /></button>
        <button title="Reset zoom" className="w-10 hover:text-fg" onClick={() => setZoom(undefined)}>{Math.round(zoom * 100)}%</button>
        <button className={cn(btn.icon, 'grid place-items-center')} aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(Math.min(2, zoom + 0.125))}><Icon icon="plus" size={14} /></button>
      </div>
    </div>
    <div className="grid grid-cols-2 divide-x divide-line text-[13px] leading-relaxed [overflow-wrap:anywhere] max-[900px]:grid-cols-1 max-[900px]:divide-x-0 max-[900px]:divide-y">
      <div className="space-y-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="font-semibold">{name(current)}</h3>
          {stage && <button className={link} onClick={() => typeof prompt === 'object' ? edit(prompt.file) : editYaml()}><Icon icon="pencil" size={13} />Edit prompt</button>}
        </div>
        {stage && <button className="flex items-center gap-1.5 text-xs text-dim hover:text-fg" onClick={() => edit('workers/' + stage.worker + '/worker.md')}>
          <Icon icon={FEATURE_ICON.worker} size={14} />{title(stage.worker)}<Icon icon="file-text" size={12} />
        </button>}
        <div className="space-y-2 rounded-ui-md border border-line bg-canvas p-2.5">
          {stage && blueprint['x-anvil-strategy']?.profile === 'balanced' && <label className="flex justify-between text-xs">Balanced tier
            <select className="bg-canvas" value={stage['x-anvil-tier'] ?? ''} onChange={event => change('factory.yaml', setStageTier(files['factory.yaml'], current, event.target.value))}>
              <option value="">Automatic</option><option value="economy">Economy</option><option value="standard">Standard</option><option value="strong">Strong</option>
            </select>
          </label>}
          {stage && <FactoryModelPicker label="This step" value={stage['x-anvil-model']} inherited={strategyModel(blueprint, current) ?? workerModel ?? defaultModel}
            onChange={selection => change('factory.yaml', setStageModel(files['factory.yaml'], current, selection))} />}
          <FactoryModelPicker label={title(worker) + ' default'} value={workerModel} inherited={defaultModel}
            onChange={selection => change(workerPath, setWorkerModel(files[workerPath], selection))} />
          <p className="text-xs text-dim">{shared > 1 ? title(worker) + ' runs ' + shared + ' steps. ' : ''}Step selections override profiles. Profiles override worker defaults.</p>
        </div>
        <p className="whitespace-pre-wrap text-soft">{typeof prompt === 'object' ? files[prompt.file].trim() : prompt ?? 'Entry routes are checked in order.'}</p>
        {Object.entries(stage?.gates ?? {}).map(([key, gate]) => <details key={current + key} className="text-xs">
          <summary className="cursor-pointer text-warn">{title(key)} · {gate.when ? 'Conditional' : 'Required'} human gate</summary>
          <div className="mt-2 space-y-1 text-soft">
            {gate.when && <p>{gate.when}</p>}<p>{gate.prompt}</p><p className="text-dim">{gate.outputs}</p>
          </div>
        </details>)}
      </div>
      <div className="p-4">
        <div className="flex items-center justify-between gap-1">
          <h3 className="flex items-center gap-2 font-semibold"><Icon icon={FEATURE_ICON.factoryRoutes} size={14} />Exit routes</h3>
          <button className={link} onClick={editYaml}><Icon icon="pencil" size={13} />Edit YAML</button>
        </div>
        <ol className="mt-1 divide-y divide-line">
          {factoryRoutes((stage ?? blueprint.start).to).map(({ stage: target, when }, i) => <li key={i} className="flex items-start gap-2 py-2 text-xs leading-normal">
            <span className="font-mono text-dim">{i + 1}</span><span className="flex-1 text-soft">{when || 'When the stage finishes'}</span>
            <button disabled={target === 'end'} className="max-w-[34%] text-ember-400 enabled:hover:underline disabled:text-dim" onClick={() => select(target)}>→ {name(target)}</button>
          </li>)}
        </ol>
      </div>
    </div>
  </>
}

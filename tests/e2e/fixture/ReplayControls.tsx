import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../../apps/web/src/state/store'
import { loadRecording, parseCapture, recordings, replayPlayer, type Recording } from './replay'
import type { Task } from '@anvil/protocol/types'

export function chooseCapture(): Promise<Recording> {
  return new Promise(resolve => {
    const label = document.createElement('label')
    label.className = 'mx-auto mt-20 block max-w-lg space-y-4 rounded-ui-md bg-raised p-6'
    label.textContent = 'Choose a sanitized JSON task event array. Event text is displayed verbatim. The file stays in this browser.'
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.className = 'block cursor-pointer text-accent'
    const error = document.createElement('p')
    error.role = 'alert'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        if (file.size > 16 * 1024 * 1024) throw Error('Choose a file under 16 MiB.')
        resolve(parseCapture(await file.text()))
        label.remove()
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : String(cause)
        input.value = ''
      }
    }
    label.append(input, error)
    document.getElementById('root')!.append(label)
  })
}

export function ReplayControls({ trace, update }: { trace: ReturnType<typeof loadRecording>; update(task: Task): Task }) {
  const loaded = useStore(state => state.taskEventHistory?.loaded)
  const [ready, setReady] = useState(false)
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(!new URLSearchParams(location.search).has('paused'))
  const [speed, setSpeed] = useState(1)
  const player = useMemo(() => replayPlayer(trace.frames, (frame, index) => {
    if (frame.event) window.dispatchEvent(new CustomEvent('fixture:output', { detail: frame.event }))
    if (frame.task) update(frame.task)
    setPosition(index)
    if (index === trace.frames.length) setPlaying(false)
  }), [trace, update])
  useEffect(() => { if (loaded) setReady(true) }, [loaded])
  useEffect(() => {
    if (ready && playing) player.play(speed)
    return player.pause
  }, [player, ready, playing, speed])
  const finished = position === trace.frames.length
  const button = 'rounded-ui-sm border border-line-strong bg-overlay px-2 py-1 hover:text-accent disabled:opacity-40'
  return <header aria-label="Replay controls" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-raised px-3 py-1.5 text-xs text-soft">
    <strong className="font-mono text-accent">REPLAY</strong>
    <select className={button} aria-label="Scenario" value={new URLSearchParams(location.search).get('replay')!}
      onChange={event => { location.search = '?replay=' + event.target.value }}>
      {Object.keys(recordings).map(name => <option key={name}>{name}</option>)}
      <option value="captured">Load event file…</option>
    </select>
    <button className={button} disabled={!ready || finished} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
    <button className={button} disabled={!ready || finished} onClick={() => { setPlaying(false); player.step() }}>Step</button>
    <button className={button} onClick={() => location.reload()}>Restart</button>
    <select className={button} aria-label="Speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
      {[0.25, 1, 2, 4, 16].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
    </select>
    <progress className="min-w-16 flex-1 accent-orange-500" max={trace.frames.length} value={position} />
    <span className="font-mono tabular-nums">{finished ? 'Complete' : position + ' / ' + trace.frames.length}</span>
  </header>
}

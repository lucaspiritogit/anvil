import { useState } from 'react'
import type { FactoryLibrary, ModelStrategy } from '@anvil/protocol/factories'
import { FactoryModelPicker } from './FactoryModelPicker'

export function FactoryStrategy({ value = { profile: 'custom' }, library, onChange }: {
  value?: ModelStrategy
  library?: FactoryLibrary
  onChange: (strategy: ModelStrategy) => void
}) {
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function copy(id: string) {
    setLoading(true)
    setError('')
    try {
      const document = await window.anvil.factories.get(id)
      const strategy = document.blueprint?.['x-anvil-strategy']
      if (!strategy) throw Error('That factory has no saved model profile.')
      onChange(strategy)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }
  return <details className="border-b border-line px-3 py-2 text-xs text-soft">
    <summary className="cursor-pointer hover:text-fg">Model strategy · {value.profile === 'custom' ? 'Worker defaults' : value.profile === 'quality' ? 'Maximum quality' : value.profile === 'balanced' ? 'Balanced' : 'Economy'}</summary>
    <fieldset disabled={loading} className="space-y-3 py-3">
      <div className="flex flex-wrap gap-3">
        <select aria-label="Factory model profile" className="rounded-ui-sm bg-canvas p-2" value={value.profile}
          onChange={event => onChange({ ...value, profile: event.target.value as ModelStrategy['profile'] })}>
          <option value="custom">Worker defaults</option><option value="economy">Economy</option>
          <option value="balanced">Balanced</option><option value="quality">Maximum quality</option>
        </select>
        <select aria-label="Copy model profile" className="rounded-ui-sm bg-canvas p-2" value="" onChange={event => void copy(event.target.value)}>
          <option disabled value="">Copy profile from…</option>
          {library?.items.filter(item => !item.error).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="text-warn">{error}</p>}
      <p>Economy and Maximum quality use one tier throughout. Balanced uses Economy for triage, Strong for planning and review, and Standard for implementation. Choose a tier on each step to customize Balanced. Empty tiers inherit worker defaults.</p>
      <div className="grid gap-3 lg:grid-cols-3">
        {(['economy', 'standard', 'strong'] as const).map(tier => <FactoryModelPicker key={tier} label={tier[0].toUpperCase() + tier.slice(1)}
          value={value[tier]} onChange={model => {
            const strategy = { ...value }
            if (model) strategy[tier] = model
            else {
              delete strategy[tier]
              if (tier === 'strong') delete strategy.escalate
            }
            onChange(strategy)
          }} />)}
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" disabled={!value.strong} checked={!!value.escalate}
        onChange={event => onChange({ ...value, escalate: event.target.checked })} />
        Allow one independent Strong recheck after failed verification, subject to run limits.
      </label>
    </fieldset>
  </details>
}

import { useEffect, useState, type JSX } from 'react'
import { SettingsPanel } from './settings-controls'

/** The built-in instructions every crew role gets, read-only so the user can see what agents are told. */
export function CrewSkills(): JSX.Element {
  const [skills, setSkills] = useState<{ name: string; text: string }[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    window.anvil.crews.skills().then((value) => { if (live) setSkills(value) }, (failure: unknown) => { if (live) setError(failure instanceof Error ? failure.message : String(failure)) })
    return () => { live = false }
  }, [])
  return (
    <SettingsPanel title="Built-in skills" aside="What Anvil tells each crew role. Every worker also gets the user's request word for word.">
      <div className="px-4 py-3.5">
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        {!skills && !error && <p className="text-xs text-dim">Loading…</p>}
        {skills && <ul className="divide-y divide-line border border-line">
          {skills.map((skill) => (
            <li key={skill.name}>
              <details>
                <summary className="cursor-pointer select-none px-3 py-2 font-mono text-xs hover:bg-hover">{skill.name}</summary>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-line bg-canvas px-3 py-2 text-xs leading-relaxed">{skill.text}</pre>
              </details>
            </li>
          ))}
        </ul>}
      </div>
    </SettingsPanel>
  )
}

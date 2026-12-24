import { useEffect, useState } from 'react'
import type { DesktopMachine } from '@anvil/protocol/desktop-requests'

const CHECK_INTERVAL = 15_000
const HOME = ''

export function useUnreachableMachines(machines: DesktopMachine[], home: string | null) {
  const api = window.anvil.machines
  const [unreachable, setUnreachable] = useState<ReadonlySet<string>>(() => new Set())
  const remotes = machines.filter((machine) => !machine.local).map((machine) => machine.id).join(' ')

  useEffect(() => {
    if (!api) return
    let active = true
    setUnreachable((previous) => previous.has(HOME) ? new Set([...previous].filter((id) => id !== HOME)) : previous)
    const ids = [...(home ? [HOME] : []), ...remotes.split(' ').filter(Boolean)]
    const check = (): void => {
      if (document.hidden) return
      for (const id of ids) {
        void api.reachable(id || undefined).then((reachable) => {
          if (!active) return
          setUnreachable((previous) => {
            if (previous.has(id) !== reachable) return previous
            const next = new Set(previous)
            if (reachable) next.delete(id)
            else next.add(id)
            return next
          })
        })
      }
    }
    check()
    const timer = setInterval(check, CHECK_INTERVAL)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [api, home, remotes])

  return { homeUnreachable: unreachable.has(HOME), isUnreachable: (id: string): boolean => unreachable.has(id) }
}

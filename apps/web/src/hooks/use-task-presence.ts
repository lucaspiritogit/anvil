import { useEffect } from 'react'
import { useStore } from '../state/store'

const clientId = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const REPORT_MS = 60_000

export function useTaskPresence(): void {
  const taskId = useStore((state) => state.view.kind === 'task' ? state.view.taskId : null)
  useEffect(() => {
    if (!taskId) return
    const report = (open: boolean): void => {
      void window.anvil.tasks.viewing?.({ clientId, taskId, open }).catch(() => {})
    }
    report(true)
    const timer = window.setInterval(() => report(true), REPORT_MS)
    return () => {
      window.clearInterval(timer)
      report(false)
    }
  }, [taskId])
}

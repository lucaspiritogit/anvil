import { useCallback, useEffect, useRef, useState } from 'react'

const resolvedUrls = new Map<string, string>()

interface MediaUrlState {
  key: string
  url?: string
  failed?: boolean
}

export function useTaskMediaUrl(taskId: string, mediaId: string, enabled = true): { url: string | undefined; failed: boolean; onError: () => void } {
  const key = `${taskId}/${mediaId}`
  const [state, setState] = useState<MediaUrlState>(() => ({ key, url: resolvedUrls.get(key) }))
  const current = state.key === key ? state : { key, url: resolvedUrls.get(key) }
  const retriedKey = useRef<string | null>(null)
  const { url, failed } = current

  useEffect(() => {
    if (!enabled || url || failed) return
    let cancelled = false
    window.anvil.tasks.mediaUrl(taskId, { id: mediaId }).then((next) => {
      resolvedUrls.set(key, next)
      if (!cancelled) setState({ key, url: next })
    }, () => {
      if (!cancelled) setState({ key, failed: true })
    })
    return () => { cancelled = true }
  }, [enabled, failed, key, mediaId, taskId, url])

  const onError = useCallback((): void => {
    if (resolvedUrls.get(key) === url) resolvedUrls.delete(key)
    if (!url || retriedKey.current === key) {
      setState({ key, failed: true })
      return
    }
    retriedKey.current = key
    window.anvil.tasks.mediaUrl(taskId, { id: mediaId }, { failedUrl: url }).then((next) => {
      if (next === url) {
        setState({ key, failed: true })
        return
      }
      resolvedUrls.set(key, next)
      setState({ key, url: next })
    }, () => setState({ key, failed: true }))
  }, [key, mediaId, taskId, url])

  return { url, failed: failed === true, onError }
}

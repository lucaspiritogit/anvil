export function createSubscriptions() {
  const channels = new Map<string, Set<(payload: unknown) => void>>()
  return {
    subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
      const group = channels.get(channel) ?? new Set<(payload: unknown) => void>()
      const receive = (payload: unknown) => listener(payload as T)
      group.add(receive)
      channels.set(channel, group)
      return () => {
        if (group.delete(receive) && !group.size) channels.delete(channel)
      }
    },
    emit(channel: string, payload: unknown): void {
      channels.get(channel)?.forEach(listener => listener(payload))
    },
    clear(): void {
      for (const group of channels.values()) group.clear()
      channels.clear()
    }
  }
}

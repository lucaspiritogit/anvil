export function serverAddress(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Anvil server URL must be a valid HTTP or HTTPS URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Anvil server URL must use HTTP or HTTPS.')
  }
  if (url.username || url.password) throw new Error('Anvil server URL cannot include credentials.')
  const suffix = url.href.slice(url.origin.length)
  if (suffix.includes('?')) throw new Error('Anvil server URL cannot include a query string.')
  if (suffix.includes('#')) throw new Error('Anvil server URL cannot include a fragment.')
  if (url.pathname !== '/') throw new Error('Anvil server URL cannot include a path.')
  return url.origin
}

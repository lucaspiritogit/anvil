const binaryChannel = (channel: string): boolean => channel === 'tasks:start' || channel === 'wallpapers:upload' || channel === 'designs:addReferences'

function encodeBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(binary)
}

function decodeBytes(value: unknown, limit: number, label = 'image'): Uint8Array {
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4 ||
    value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error(`Invalid RPC ${label} bytes: expected base64`)
  }
  const binary = atob(value)
  if (btoa(binary) !== value) throw new Error(`Invalid RPC ${label} bytes: noncanonical base64`)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function encodeEntries(entries: unknown[]): unknown[] {
  return entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || !('bytes' in entry) || !(entry.bytes instanceof Uint8Array)) return entry
    return { ...entry, bytes: encodeBytes(entry.bytes) }
  })
}

function decodeEntries(entries: unknown[], limit: number, label: string): unknown[] {
  return entries.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Invalid RPC ${label} bytes: expected base64`)
    return { ...entry, bytes: decodeBytes((entry as { bytes?: unknown }).bytes, limit, label) }
  })
}

export function encodeRpcInput(channel: string, input: unknown): unknown {
  if (!binaryChannel(channel) || !input || typeof input !== 'object') return input
  if (channel === 'wallpapers:upload' && 'bytes' in input && input.bytes instanceof Uint8Array) {
    return { ...input, bytes: encodeBytes(input.bytes) }
  }
  const hasImages = 'images' in input && Array.isArray(input.images)
  const hasAttachments = channel === 'tasks:start' && 'attachments' in input && Array.isArray(input.attachments)
  if (!hasImages && !hasAttachments) return input
  return {
    ...input,
    ...(hasImages ? { images: encodeEntries((input as { images: unknown[] }).images) } : {}),
    ...(hasAttachments ? { attachments: encodeEntries((input as { attachments: unknown[] }).attachments) } : {})
  }
}

export function decodeRpcInput(channel: string, input: unknown): unknown {
  if (!binaryChannel(channel) || !input || typeof input !== 'object') return input
  if (channel === 'wallpapers:upload' && 'bytes' in input) {
    return { ...input, bytes: decodeBytes(input.bytes, 10 * 1024 * 1024) }
  }
  const hasImages = 'images' in input && Array.isArray(input.images)
  const hasAttachments = channel === 'tasks:start' && 'attachments' in input && Array.isArray(input.attachments)
  if (!hasImages && !hasAttachments) return input
  return {
    ...input,
    ...(hasImages ? { images: decodeEntries((input as { images: unknown[] }).images, 10 * 1024 * 1024, 'image') } : {}),
    ...(hasAttachments ? { attachments: decodeEntries((input as { attachments: unknown[] }).attachments, 10 * 1024 * 1024, 'attachment') } : {})
  }
}

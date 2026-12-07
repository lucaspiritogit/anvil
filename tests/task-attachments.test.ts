import { expect, test } from 'vitest'
import { parseTaskAttachments } from '@anvil/protocol/task-attachments'
import { hasTaskContent } from '@anvil/protocol/task-images'
import { decodeRpcInput, encodeRpcInput } from '@anvil/protocol/rpc-codec'
import { TASK_ATTACHMENT_LIMITS } from '@anvil/protocol/types'
import { validateIpcRequest } from '../apps/server/src/handlers/validation'
import { imageFixture } from './image-fixtures'

test('accepts arbitrary file types including svg, pdf, json, empty mimeType and 0-byte files', () => {
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
  const jsonBytes = new TextEncoder().encode('{"ok":true}')
  const emptyBytes = new Uint8Array(0)

  const parsed = parseTaskAttachments([
    { filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svgBytes },
    { filename: 'spec.pdf', mimeType: 'application/pdf', bytes: pdfBytes },
    { filename: 'data.json', mimeType: 'application/json', bytes: jsonBytes },
    { filename: 'Makefile', mimeType: '', bytes: new TextEncoder().encode('all:\n') },
    { filename: 'empty.txt', mimeType: 'text/plain', bytes: emptyBytes }
  ])

  expect(parsed).toHaveLength(5)
  expect(parsed[0]).toEqual({ filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svgBytes })
  expect(parsed[0].bytes).not.toBe(svgBytes)
  expect(parsed[3].mimeType).toBe('application/octet-stream')
  expect(parsed[4].bytes.byteLength).toBe(0)
})

test('enforces count, per-file byte, combined byte, filename and shape limits', () => {
  const sample = { filename: 'note.txt', mimeType: 'text/plain', bytes: new Uint8Array([65]) }
  const invalidPayloads: unknown[] = [
    null,
    {},
    [null],
    [{ ...sample, extra: true }],
    [{ ...sample, filename: '' }],
    [{ ...sample, filename: '   ' }],
    [{ ...sample, filename: '.' }],
    [{ ...sample, filename: '..' }],
    [{ ...sample, filename: '../secret.txt' }],
    [{ ...sample, filename: 'dir/file.txt' }],
    [{ ...sample, filename: 'dir\\file.txt' }],
    [{ ...sample, filename: 'bad\u0000name.txt' }],
    [{ ...sample, filename: 'a'.repeat(256) }],
    [{ ...sample, mimeType: 'text/plain\ninjected' }],
    [{ ...sample, mimeType: 'a'.repeat(256) }],
    [{ ...sample, bytes: [1, 2, 3] }],
    [{ ...sample, bytes: sample.bytes.buffer }],
    [{ ...sample, bytes: new Uint8Array(TASK_ATTACHMENT_LIMITS.perFileBytes + 1) }],
    Array.from({ length: TASK_ATTACHMENT_LIMITS.count + 1 }, () => sample),
    Array.from({ length: 3 }, () => ({ ...sample, bytes: new Uint8Array(TASK_ATTACHMENT_LIMITS.perFileBytes) }))
  ]

  for (const payload of invalidPayloads) {
    expect(() => parseTaskAttachments(payload)).toThrow(/Invalid attachments/)
  }
})

test('validates tasks:start with attachments, combined limits, and attachment-only drafts', () => {
  const svg = { filename: 'logo.svg', mimeType: 'image/svg+xml', bytes: new TextEncoder().encode('<svg/>') }
  const png = { filename: 'shot.png', mimeType: 'image/png', bytes: imageFixture('sample.png') }

  expect(hasTaskContent('', [], [svg])).toBe(true)
  expect(hasTaskContent('   ', [], [])).toBe(false)

  const validated = validateIpcRequest('tasks:start', [{
    agentId: 'codex',
    prompt: '',
    attachments: [svg]
  }])
  expect(validated.attachments).toHaveLength(1)
  expect(validated.attachments?.[0].filename).toBe('logo.svg')

  expect(() => validateIpcRequest('tasks:start', [{
    agentId: 'codex',
    prompt: '',
    attachments: []
  }])).toThrow('requires a prompt or an image')

  expect(() => validateIpcRequest('tasks:start', [{
    agentId: 'codex',
    prompt: 'Too many total',
    images: Array.from({ length: 5 }, () => png),
    attachments: Array.from({ length: 4 }, () => svg)
  }])).toThrow(/at most 8 attachments in total/)

  const tenMiB = new Uint8Array(TASK_ATTACHMENT_LIMITS.perFileBytes)
  expect(() => validateIpcRequest('tasks:start', [{
    agentId: 'codex',
    prompt: 'Too big combined',
    images: [{ filename: 'a.png', mimeType: 'image/png', bytes: tenMiB }],
    attachments: [
      { filename: 'b.bin', mimeType: 'application/octet-stream', bytes: tenMiB },
      { filename: 'c.bin', mimeType: 'application/octet-stream', bytes: new Uint8Array([1]) }
    ]
  }])).toThrow(/combined attachment bytes must be at most 20 MiB/)
})

test('round-trips tasks:start attachments including 0-byte and mixed image payloads via RPC codec', () => {
  const svgBytes = new TextEncoder().encode('<svg viewBox="0 0 10 10"></svg>')
  const pngBytes = imageFixture('sample.png')
  const emptyBytes = new Uint8Array(0)
  const payload = {
    agentId: 'codex',
    prompt: 'Check files',
    images: [{ filename: 'shot.png', mimeType: 'image/png', bytes: pngBytes }],
    attachments: [
      { filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svgBytes },
      { filename: 'empty.txt', mimeType: 'text/plain', bytes: emptyBytes }
    ]
  }

  const encoded = encodeRpcInput('tasks:start', payload) as {
    images: Array<{ bytes: string }>
    attachments: Array<{ bytes: string }>
  }
  expect(typeof encoded.images[0].bytes).toBe('string')
  expect(typeof encoded.attachments[0].bytes).toBe('string')
  expect(encoded.attachments[1].bytes).toBe('')

  const decoded = decodeRpcInput('tasks:start', encoded) as typeof payload
  expect(Buffer.from(decoded.images[0].bytes).equals(Buffer.from(pngBytes))).toBe(true)
  expect(Buffer.from(decoded.attachments[0].bytes).equals(Buffer.from(svgBytes))).toBe(true)
  expect(decoded.attachments[1].bytes).toEqual(new Uint8Array(0))

  expect(() => decodeRpcInput('tasks:start', {
    ...encoded,
    attachments: [{ filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: '!not-base64!' }]
  })).toThrow(/Invalid RPC attachment bytes/)
})

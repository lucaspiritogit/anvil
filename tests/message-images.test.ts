import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { TaskEvent, TaskEventMedia } from '@anvil/protocol/types'
import { MessageImages, messageImagePaths } from '../apps/server/src/agents/message-images'
import { onTestCleanup } from './test-cleanup'

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  return bytes
}

function message(text: string): TaskEvent {
  return { id: 'message-1', taskId: 'task', ts: 1, stream: 'stdout', kind: 'output', category: 'message', text }
}

describe('messageImagePaths', () => {
  it('resolves relative, absolute and file URL image references and skips remote ones', () => {
    const cwd = resolve('/work/repo')
    const absolute = resolve('/tmp/shot.webp')
    const text = [
      '![Proposal](docs/plans/proposal.png)',
      '[Full size](docs/plans/proposal.png)',
      `[Shot](file://${absolute.replace(/\\/g, '/')})`,
      '![Remote](https://example.com/a.png)',
      '[Notes](docs/notes.md)'
    ].join('\n')
    expect(messageImagePaths(text, cwd)).toEqual([resolve(cwd, 'docs/plans/proposal.png'), absolute])
  })
})

describe('MessageImages', () => {
  it('attaches referenced images to message events once per file', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'anvil-message-images-'))
    onTestCleanup(() => rmSync(cwd, { recursive: true, force: true }))
    writeFileSync(join(cwd, 'a.png'), png(4, 3))
    writeFileSync(join(cwd, 'b.png'), png(8, 6))
    const saved: string[] = []
    const images = new MessageImages(cwd, ({ source, bytes }): TaskEventMedia => {
      saved.push(source)
      return { id: source.padEnd(64, '0'), mimeType: 'image/png', bytes: bytes.byteLength, source }
    })
    const first = images.attach(message('Before ![A](a.png) and ![Missing](missing.png)'))
    expect(first.media?.map((media) => media.source)).toEqual(['a.png'])
    const second = images.attach(message('Before ![A](a.png) and ![Missing](missing.png) then [B](b.png)'))
    expect(second.media?.map((media) => media.source)).toEqual(['a.png', 'b.png'])
    expect(saved).toEqual(['a.png', 'b.png'])
    const tool = { ...message('![A](a.png)'), category: 'tool_result' as const }
    expect(images.attach(tool)).toBe(tool)
  })
})

import { expect, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { promptWithAttachments, TaskAttachmentStorage } from '../apps/server/src/task-attachment-storage'
import { testHome } from './issue-tracker-doubles'

test('persists arbitrary files with collision-safe names, survives restart, and prunes inactive owners', () => {
  const root = join(testHome, `attachments-${randomUUID()}`)
  const storage = new TaskAttachmentStorage(root)
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')
  const text = new TextEncoder().encode('hello')

  const saved = storage.save('task-1', [
    { filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: svg },
    { filename: 'icon.svg', mimeType: 'image/svg+xml', bytes: text },
    { filename: 'manifest.json', mimeType: 'application/json', bytes: new TextEncoder().encode('{}') },
    { filename: 'empty.txt', mimeType: 'text/plain', bytes: new Uint8Array(0) }
  ])
  storage.save('task-2', [
    { filename: 'notes.md', mimeType: 'text/markdown', bytes: text }
  ])

  expect(saved.map((entry) => entry.storedName)).toEqual([
    'icon.svg',
    'icon-2.svg',
    'manifest-2.json',
    'empty.txt'
  ])
  expect(readFileSync(saved[0].path, 'utf8')).toContain('<circle r="5"/>')
  expect(readFileSync(saved[1].path, 'utf8')).toBe('hello')
  expect(readFileSync(saved[3].path).byteLength).toBe(0)

  const reopened = new TaskAttachmentStorage(root)
  reopened.prune(new Set(['task-1']))
  expect(reopened.read('task-1')).toEqual(saved)
  expect(reopened.read('task-2')).toBeUndefined()

  rmSync(saved[0].path)
  expect(() => reopened.read('task-1')).toThrow(/unreadable/)

  reopened.remove('task-1')
  expect(existsSync(join(root, 'task-1'))).toBe(false)
  expect(readdirSync(root)).toEqual([])
  expect(() => reopened.save('../escape', [])).not.toThrow()
  expect(() => reopened.save('../escape', [{ filename: 'a.txt', mimeType: 'text/plain', bytes: text }])).toThrow('Invalid task attachment owner')
})

test('formats materialized attachment paths into agent prompts without raw bytes', () => {
  const sample = [{
    filename: 'logo.svg',
    storedName: 'logo.svg',
    mimeType: 'image/svg+xml',
    size: 42,
    path: '/tmp/task-attachments/t1/logo.svg'
  }]
  expect(promptWithAttachments('Use this logo', undefined)).toBe('Use this logo')
  const withPrompt = promptWithAttachments('Use this logo', sample)
  expect(withPrompt).toContain('Use this logo')
  expect(withPrompt).toContain('/tmp/task-attachments/t1/logo.svg')
  expect(withPrompt).toContain('"mimeType":"image/svg+xml"')

  const attachmentOnly = promptWithAttachments('', sample)
  expect(attachmentOnly.startsWith('Attached files')).toBe(true)
})

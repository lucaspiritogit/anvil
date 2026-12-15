import { expect, test } from 'vitest'
import { SESSION_PREVIEW_LENGTH, isSessionTask, sessionAsksQuestion, sessionPreview } from '@anvil/protocol/task-sessions'

test('previews a closing question, otherwise the first line', () => {
  expect(sessionPreview('I looked at the sidebar.\n\nShould the Done group collapse by default?'))
    .toBe('Should the Done group collapse by default?')
  expect(sessionPreview('Drafted the notes for 0.9.2.\n\nNothing else is pending.')).toBe('Drafted the notes for 0.9.2.')
  expect(sessionPreview('Is this a question? Not at the end.\nDone.')).toBe('Is this a question? Not at the end.')
})

test('strips markdown and skips fenced code', () => {
  expect(sessionPreview('## Summary\n\nDetails follow.')).toBe('Summary')
  expect(sessionPreview('```ts\nconst hidden = 1\n```\n- **Started** `two` tasks for [the picker](https://example.com/picker)'))
    .toBe('Started two tasks for the picker')
  expect(sessionPreview('1. First   step\n> Shall I   continue?')).toBe('Shall I continue?')
  expect(sessionPreview('I called anvil_start_task for the _picker_ and __tests__.')).toBe('I called anvil_start_task for the picker and tests.')
})

test('has no preview without readable text', () => {
  expect(sessionPreview(undefined)).toBeUndefined()
  expect(sessionPreview(null)).toBeUndefined()
  expect(sessionPreview('')).toBeUndefined()
  expect(sessionPreview(' \n\t\n')).toBeUndefined()
  expect(sessionPreview('```\nonly code\n```')).toBeUndefined()
})

test('truncates a long line to the preview length', () => {
  const preview = sessionPreview('a'.repeat(SESSION_PREVIEW_LENGTH + 100))!
  expect(preview).toHaveLength(SESSION_PREVIEW_LENGTH)
  expect(preview.endsWith('…')).toBe(true)
  const exact = 'b'.repeat(SESSION_PREVIEW_LENGTH)
  expect(sessionPreview(exact)).toBe(exact)
})

test('recognises sessions and the questions they are waiting on', () => {
  expect(isSessionTask({ kind: 'session' })).toBe(true)
  expect(isSessionTask({ kind: 'task' })).toBe(false)
  expect(isSessionTask({})).toBe(false)
  expect(sessionAsksQuestion({ lastMessage: 'Ship it now?' })).toBe(true)
  expect(sessionAsksQuestion({ lastMessage: 'Shipped.' })).toBe(false)
  expect(sessionAsksQuestion({})).toBe(false)
})

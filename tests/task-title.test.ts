import { expect, test } from 'vitest'
import { titleFor } from '../apps/server/src/tasks/task-title'

test('uses the first meaningful line of the prompt', () => {
  expect(titleFor('\n\n  Fix the sidebar layout  \nmore detail')).toBe('Fix the sidebar layout')
})

test('trims polite filler words from the start', () => {
  expect(titleFor('Can you fix the sidebar layout?')).toBe('fix the sidebar layout')
  expect(titleFor('Could you please add dark mode.')).toBe('add dark mode')
  expect(titleFor('please can you rename the helper')).toBe('rename the helper')
  expect(titleFor("I'd like you to update the docs")).toBe('update the docs')
  expect(titleFor('Help me debug the login race')).toBe('debug the login race')
})

test('trims trailing pleasantries and punctuation', () => {
  expect(titleFor('add dark mode, thanks')).toBe('add dark mode')
  expect(titleFor('fix the flaky test please.')).toBe('fix the flaky test')
})

test('removes markdown and keeps code identifiers', () => {
  expect(titleFor('# Rename `useModel`')).toBe('Rename useModel')
  expect(titleFor('**Carrito vacío al recargar**')).toBe('Carrito vacío al recargar')
  expect(titleFor('- fix the parser')).toBe('fix the parser')
})

test('falls back when there is nothing to name', () => {
  expect(titleFor('   ')).toBe('Untitled task')
  expect(titleFor('please')).toBe('Untitled task')
})

test('clips long prompts on a word boundary', () => {
  const title = titleFor('word '.repeat(40))
  expect(title.length).toBeLessThanOrEqual(72)
  expect(title.endsWith('...')).toBe(true)
  expect(titleFor('x'.repeat(100)).length).toBeLessThanOrEqual(72)
})

import { expect, test } from '@playwright/test'
import type { TaskEvent } from '@anvil/protocol/types'

test('tool calls show a name and gray input, with one expandable result per call', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1')
  const output = page.getByRole('log', { name: 'Task output' })
  const tool = output.locator('[data-output-category="tool_use"]')
  const results = output.locator('[data-output-category="tool_result"]')
  await expect(tool).toHaveCount(1)
  await expect(tool.getByText('Shell', { exact: true })).toBeVisible()
  const command = tool.getByText('pwd && rg --files', { exact: true })
  await expect(command).toHaveClass(/text-dim/)
  const nameBounds = await tool.getByText('Shell', { exact: true }).boundingBox()
  const commandBounds = await command.boundingBox()
  expect(Math.abs(commandBounds!.y - nameBounds!.y)).toBeLessThan(3)
  expect(commandBounds!.x).toBeGreaterThan(nameBounds!.x + nameBounds!.width)
  await expect(results).toHaveCount(1)
  await expect(results).toHaveAttribute('aria-expanded', 'false')
  const collapsedHeight = (await results.boundingBox())!.height
  await results.click()
  await expect(results).toHaveAttribute('aria-expanded', 'true')
  expect((await results.boundingBox())!.height).toBeGreaterThan(collapsedHeight)

  const emit = async (event: TaskEvent) => page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail }))
  }, event)
  const result: TaskEvent = { id: 'tool-result:first', taskId: 'output', ts: 1, stream: 'stdout', kind: 'output', category: 'tool_result', text: '/tmp/project\nfirst.ts\nsecond.ts\nthird.ts' }
  await emit(result)
  await expect(results).toHaveCount(1)
  await expect(results).toContainText('third.ts')
  await expect(results).toHaveAttribute('aria-expanded', 'true')
  await emit({ ...result, id: 'tool-use:second', category: 'tool_use', text: 'Read file\npackage.json' })
  await emit({ ...result, id: 'tool-result:second', text: '{"name":"anvil"}' })
  await expect(tool).toHaveCount(2)
  await expect(results).toHaveCount(2)
  await emit({ ...result, category: 'error', stream: 'stderr', text: 'Command failed\nexit code 1' })
  await expect(output.locator('[data-output-category="error"]')).toHaveCount(1)
  await expect(results).toHaveCount(1)
  await expect(output.locator('[data-output-category]')).toHaveCount(4)
})

test('shell commands and paths are not MCP tool calls', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output.locator('[data-output-category="tool_use"]')).toHaveCount(1)
  const emit = (detail: TaskEvent) => page.evaluate((event) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: event }))
  }, detail)
  await emit({
    id: 'tool-use:shell-path', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output',
    category: 'tool_use', text: 'npm run tests -- apps/server/src/agents/output.ts'
  })
  await emit({
    id: 'tool-result:shell-path', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output',
    category: 'tool_result', text: 'passed'
  })
  await expect(output.locator('[data-output-category="tool_use"]')).toHaveCount(2)
  await expect(output.locator('[data-output-category="mcp_tool"]')).toHaveCount(0)
})

test('partial message and thinking snapshots update existing rows', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output.locator('[data-output-category="tool_result"]')).toHaveCount(1)
  for (const category of ['thinking', 'message'] as const) {
    const event: TaskEvent = {
      id: `partial-${category}`, taskId: 'output', ts: Date.now(), stream: 'stdout',
      kind: 'output', category, text: 'Partial text'
    }
    const emit = (detail: TaskEvent) => page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent('fixture:output', { detail }))
    }, detail)
    await emit(event)
    const row = output.locator(`[data-output-category="${category}"]`)
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Partial text')
    await emit({ ...event, text: 'Partial text continued without a newline' })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Partial text continued without a newline')
  }
})

test('agent messages render markdown, start expanded and toggle on click', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&running=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'markdown-message', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message',
    text: ['## Summary', 'The **parser** now handles `inline code` and [links](https://example.com).', '', '- first item', '- second *item*', '', '```ts', 'const value = 1', '```', ...Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`)].join('\n')
  } })))
  const row = output.locator('[data-event-id="markdown-message"]')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(row.locator('strong')).toHaveText('parser')
  await expect(row.locator('code').first()).toHaveText('inline code')
  await expect(row.getByRole('link', { name: 'links' })).toHaveAttribute('href', 'https://example.com')
  await expect(row.getByRole('heading', { name: 'Summary' })).toBeVisible()
  await expect(row.locator('li')).toHaveCount(2)
  await expect(row.locator('pre')).toHaveText('const value = 1')
  await expect(row).not.toContainText('**')
  await row.locator('strong').click()
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await row.locator('strong').click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
})

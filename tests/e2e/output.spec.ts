import { expect, test, type Page } from '@playwright/test'
import type { TaskEvent } from '@anvil/protocol/types'

async function showAllSteps(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Output view' }).click()
  await page.getByRole('button', { name: 'All steps', exact: true }).click()
  await page.keyboard.press('Escape')
}

test('tool calls show a name and gray input, with one expandable result per call', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1')
  await showAllSteps(page)
  const output = page.getByRole('log', { name: 'Task output' })
  const tool = output.locator('[data-output-category="tool_use"]')
  const results = output.locator('[data-output-category="tool_result"]')
  await expect(tool).toHaveCount(1)
  await expect(tool.getByText('Shell', { exact: true })).toBeVisible()
  const command = tool.getByText('pwd && rg --files', { exact: true })
  await expect(command).toHaveClass(/text-soft/)
  const nameBounds = await tool.getByText('Shell', { exact: true }).boundingBox()
  const commandBounds = await command.boundingBox()
  expect(Math.abs(commandBounds!.y + commandBounds!.height / 2 - nameBounds!.y - nameBounds!.height / 2)).toBeLessThan(2)
  expect(commandBounds!.x).toBeGreaterThan(nameBounds!.x + nameBounds!.width)
  await expect(results).toHaveCount(1)
  await expect(tool).toHaveAttribute('aria-expanded', 'false')
  await expect(results).toBeHidden()
  await tool.getByText('Shell', { exact: true }).click()
  await expect(tool).toHaveAttribute('aria-expanded', 'true')
  await expect(results).toBeVisible()

  const emit = async (event: TaskEvent) => page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail }))
  }, event)
  const result: TaskEvent = { id: 'tool-result:first', taskId: 'output', ts: 1, stream: 'stdout', kind: 'output', category: 'tool_result', text: '/tmp/project\nfirst.ts\nsecond.ts\nthird.ts' }
  await emit(result)
  await expect(results).toHaveCount(1)
  await expect(results).toContainText('third.ts')
  await expect(tool).toHaveAttribute('aria-expanded', 'true')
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
  await showAllSteps(page)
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
  await showAllSteps(page)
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

test('agent messages render markdown, start expanded and collapse with their own button', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&running=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'markdown-message', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message',
    text: ['## Summary', 'The **parser** now handles `inline code` and [links](https://example.com).', '', '- first item', '- second *item*', '', '```ts', 'const value = 1', '```', ...Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`)].join('\n')
  } })))
  const row = output.locator('[data-event-id="markdown-message"]')
  await expect(row.locator('strong')).toHaveText('parser')
  await expect(row.locator('code').first()).toHaveText('inline code')
  await expect(row.getByRole('link', { name: 'links' })).toHaveAttribute('href', 'https://example.com')
  await expect(row.getByRole('heading', { name: 'Summary' })).toBeVisible()
  await expect(row.locator('li')).toHaveCount(2)
  await expect(row.locator('pre')).toHaveText('const value = 1')
  await expect(row).not.toContainText('**')
  await expect(row).toContainText('Line 20')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'next-message', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message', text: 'Next'
  } })))
  await expect(output.getByText('Next', { exact: true })).toBeVisible()
  const height = () => row.evaluate((element) => element.getBoundingClientRect().height)
  const expanded = await height()
  await row.locator('strong').click()
  expect(await height()).toBe(expanded)
  await row.hover()
  await row.getByRole('button', { name: 'Show less' }).click()
  await expect.poll(height).toBeLessThan(expanded)
  await row.getByRole('button', { name: 'Show more' }).click()
  await expect(row.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
})

test('chat links reveal the task browser and respect the system browser setting', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&running=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(() => {
    window.anvil.browser.navigate = async ({ taskId, url }) => {
      document.body.dataset.navigation = taskId + ' ' + url
      return { taskId, open: true, viewport: 'desktop' }
    }
    window.anvil.browser.openExternal = async (url) => { document.body.dataset.external = url }
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
      id: 'chat-links', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message',
      text: '[Docs](https://example.com/docs?q=one#two) and https://example.com/help'
    } }))
  })
  await output.getByRole('link', { name: 'Docs' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-navigation', 'output https://example.com/docs?q=one#two')
  await expect(page.getByRole('region', { name: 'Browser' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const browser = page.getByLabel('Open chat links in')
  await expect(browser).toHaveValue('anvil')
  await browser.selectOption('system')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back to workspace' }).click()
  await output.getByRole('link', { name: 'https://example.com/help' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-external', 'https://example.com/help')
})

test('file links render as file badges with icons and copy their path on click', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/tests/e2e/fixture/?scenario=output&running=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'file-links-message', taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message',
    text: [
      'Updated [inspect-headless.ts](file:///tmp/anvil/apps/server/src/design/inspect-headless.ts) and [`notes.md`](file:///remote/worktree/docs/notes.md#L10-L24).',
      'Also checked [design/](file:///tmp/anvil/apps/server/src/design/) and file:///remote/worktree/Makefile plus [bad](javascript:alert(1)).',
      ...Array.from({ length: 16 }, (_, index) => `Detail ${index + 1}`)
    ].join('\n')
  } })))
  const row = output.locator('[data-event-id="file-links-message"]')
  await expect(row).toContainText('Detail 16')
  await expect(row).not.toContainText('file:///')

  const badges = row.locator('[data-file-badge]')
  await expect(badges).toHaveCount(4)

  const inspectBadge = badges.nth(0)
  await expect(inspectBadge).toHaveText('inspect-headless.ts')
  await expect(inspectBadge).toHaveAttribute('data-file-badge', 'apps/server/src/design/inspect-headless.ts')
  await expect(inspectBadge.locator('svg')).toHaveCount(1)

  const notesBadge = badges.nth(1)
  await expect(notesBadge).toHaveText('notes.md:10-24')
  await expect(notesBadge).toHaveAttribute('data-file-badge', '/remote/worktree/docs/notes.md:10-24')

  const dirBadge = badges.nth(2)
  await expect(dirBadge).toHaveText('design/')
  await expect(dirBadge).toHaveAttribute('data-file-badge', 'apps/server/src/design/')

  const bareBadge = badges.nth(3)
  await expect(bareBadge).toHaveText('Makefile')
  await expect(bareBadge).toHaveAttribute('data-file-badge', '/remote/worktree/Makefile')

  await expect(row).toContainText('[bad](javascript:alert(1))')
  await expect(row.locator('a')).toHaveCount(0)

  await inspectBadge.click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('apps/server/src/design/inspect-headless.ts')
  await expect(row).toContainText('Detail 16')
})

test('edits render one step with an inline diff that truncates long changes', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  const added = Array.from({ length: 20 }, (_, index) => `+added ${index}`)
  const emit = (detail: TaskEvent) => page.evaluate((event) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: event }))
  }, detail)
  const base = { taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output' } as const
  await emit({
    ...base, id: 'tool-use:edit', category: 'tool_use', text: 'Edit\nsrc/limits.tsx',
    edits: [{ path: 'src/limits.tsx', additions: 20, deletions: 1, hunks: ['@@ -14,2 +14,21 @@', ' keep', '-old', ...added].join('\n') }]
  })
  await emit({ ...base, id: 'tool-result:edit', category: 'tool_result', text: 'Applied' })
  const tool = output.locator('[data-event-id="tool-use:edit"]')
  await expect(tool).toContainText('Edit')
  await expect(tool).toContainText('+20')
  await expect(tool).toContainText('−1')
  await expect(tool).toHaveAttribute('aria-expanded', 'true')
  await expect(output.locator('[data-event-id="tool-result:edit"]')).toBeHidden()
  const diff = tool.getByRole('group', { name: 'Changes in src/limits.tsx' })
  await expect(diff).not.toContainText('@@')
  await expect(diff).toContainText('added 8')
  await expect(diff).not.toContainText('added 9')
  await diff.getByRole('button', { name: 'Show 11 more lines' }).click()
  await expect(diff).toContainText('added 19')
  await expect(diff.getByRole('button', { name: /more lines/ })).toHaveCount(0)
  await tool.getByText('Edit', { exact: true }).click()
  await expect(tool).toHaveAttribute('aria-expanded', 'false')
  await expect(diff).toHaveCount(0)
})

test('failed tool calls mark the step and open their output', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  const emit = (detail: TaskEvent) => page.evaluate((event) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: event }))
  }, detail)
  const base = { taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output' } as const
  await emit({ ...base, id: 'tool-use:test', category: 'tool_use', text: 'Bash\nnpm test' })
  await emit({ ...base, id: 'tool-result:test', category: 'error', stream: 'stderr', text: Array.from({ length: 12 }, (_, index) => `failure line ${index}`).join('\n') })
  const step = output.locator('[data-event-id="tool-use:test"]')
  const result = output.locator('[data-event-id="tool-result:test"]')
  await expect(step).toContainText('failed')
  await expect(step).toHaveAttribute('aria-expanded', 'true')
  await expect(result).toBeVisible()
  await expect(result).toContainText('failure line 3')
  await expect(result).not.toContainText('failure line 5')
  await result.getByRole('button', { name: 'Show 8 more lines' }).click()
  await expect(result).toContainText('failure line 11')
  await step.getByText('Shell', { exact: true }).click()
  await expect(result).toBeHidden()
})

test('steps show their kind, subject, intent and folded permission', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1')
  const output = page.getByRole('log', { name: 'Task output' })
  await expect(output).toHaveAttribute('aria-busy', 'false')
  const emit = (detail: TaskEvent) => page.evaluate((event) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: event }))
  }, detail)
  const base = { taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output' } as const
  await emit({ ...base, id: 'tool-use:grep', category: 'tool_use', text: 'Grep\nusageLimit' })
  await emit({ ...base, id: 'tool-result:grep', category: 'tool_result', text: 'a.ts:1\nb.ts:2' })
  await emit({ ...base, id: 'permission:grep', category: 'system', stream: 'system', text: 'Allowed tool permission: Grep' })
  await emit({ ...base, id: 'tool-use:bash', category: 'tool_use', text: 'Bash\npnpm vitest run limits', title: 'Run the limits tests' })
  await emit({ ...base, id: 'tool-result:bash', category: 'tool_result', text: 'ok' })
  const search = output.locator('[data-event-id="tool-use:grep"]')
  await expect(search.getByText('Search', { exact: true })).toBeVisible()
  await expect(search.getByText('usageLimit', { exact: true })).toBeVisible()
  await expect(search.getByText('allowed', { exact: true })).toBeVisible()
  await expect(search).toContainText('2 results')
  await expect(output.locator('[data-output-category="system"]')).toHaveCount(0)
  const shell = output.locator('[data-event-id="tool-use:bash"]')
  await expect(shell.getByText('Run the limits tests', { exact: true })).toBeVisible()
  await expect(shell.getByText('pnpm vitest run limits', { exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Turn summary' })).toContainText('2 steps')
  await output.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(output.getByRole('region', { name: 'Task prompt' })).toBeInViewport()
})

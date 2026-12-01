import { expect, test, type Page } from '@playwright/test'

const output = (page: Page) => page.getByRole('log', { name: 'Task output' })
const history = (page: Page) => page.getByRole('navigation', { name: 'Output history' })
const atBottom = (page: Page) => output(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)
const eventTotal = (page: Page, count: number) => expect(history(page)).toContainText(`${count} events`)

async function emit(page: Page, id: string, text: string, taskId = 'output', category = 'message'): Promise<void> {
  await page.evaluate(({ id, text, taskId, category }) => {
    window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
      id, taskId, text, category, ts: Date.now(), stream: 'stdout', kind: 'output'
    } }))
  }, { id, text, taskId, category })
}

async function scrollTo(page: Page, top: number): Promise<void> {
  await output(page).evaluate((el, top) => {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  }, top)
}

test('task, Home and project navigation evict history and reopen fresh at the tail', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&historySize=4500&steering=1&running=1')
  await eventTotal(page, 500)
  await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    await useStore.getState().openTask('running')
  })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Build streaming support')
  await eventTotal(page, 500)
  await expect.poll(() => atBottom(page)).toBe(true)
  await emit(page, 'background', 'Background task persisted', 'output')
  expect(await page.evaluate(async () => {
    const { useStore } = await import('/apps/web/src/state/store.ts')
    return Object.keys(useStore.getState().eventsByTask)
  })).toEqual(['running'])
  for (const destination of ['home', 'project']) {
    await page.evaluate(async (destination) => {
      const { useStore } = await import('/apps/web/src/state/store.ts')
      if (destination === 'home') useStore.getState().showHome()
      else useStore.getState().selectProject('project-0')
    }, destination)
    expect(await page.evaluate(async () => {
      const { useStore } = await import('/apps/web/src/state/store.ts')
      const { eventsByTask, taskEventHistory } = useStore.getState()
      return { eventsByTask, taskEventHistory }
    })).toEqual({ eventsByTask: {}, taskEventHistory: null })
    await page.evaluate(async () => {
      const { useStore } = await import('/apps/web/src/state/store.ts')
      await useStore.getState().openTask('output')
    })
    await eventTotal(page, 500)
    await expect(output(page).locator('[data-event-id="background"]')).toContainText('Background task persisted')
    await expect.poll(() => atBottom(page)).toBe(true)
  }
})

test('prompt, tool rows, delivery messages, empty output and activity retain accessible rendering', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1&longPrompt=1&steering=1&running=1')
  await eventTotal(page, 2)
  await scrollTo(page, 0)
  const prompt = page.getByRole('region', { name: 'Task prompt' })
  await prompt.getByRole('button', { name: 'Show more' }).click()
  await expect(prompt.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
  await prompt.getByRole('button', { name: 'Show less' }).click()
  const tool = output(page).locator('[data-output-category="tool_use"]')
  await tool.getByText('tool_use', { exact: true }).click()
  await expect(tool).toHaveAttribute('aria-expanded', 'true')
  await expect(tool).toContainText('Shell')
  await expect(output(page).locator('[data-output-category="tool_result"]')).toContainText('first.ts')
  await emit(page, 'thinking', 'Considering the implementation', 'output', 'thinking')
  await expect(page.getByRole('status', { name: 'Agent activity' })).toContainText('Thinking…')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture:output', { detail: {
    id: 'delivery', taskId: 'output', ts: 99, stream: 'system', kind: 'did_not_commit', category: 'system', text: 'Saving the final commit'
  } })))
  await expect(output(page).locator('[data-event-id="delivery"] .text-warn').first()).toBeAttached()
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1')
  await expect(output(page)).toContainText('No output recorded.')
})

test('filters events by category chip and text query', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1&steering=1&running=1')
  await eventTotal(page, 2)
  await emit(page, 'agent-message', 'A message from the agent')
  await emit(page, 'agent-error', 'Something failed', 'output', 'error')
  const filters = page.getByRole('toolbar', { name: 'Output filters' })
  await filters.getByRole('button', { name: 'error', exact: true }).click()
  await expect(output(page).locator('[data-event-id="agent-error"]')).toBeHidden()
  await expect(output(page).locator('[data-event-id="agent-message"]')).toBeVisible()
  await filters.getByRole('button', { name: 'error', exact: true }).click()
  await expect(output(page).locator('[data-event-id="agent-error"]')).toBeVisible()
  await filters.getByRole('textbox', { name: 'Filter output' }).fill('Something')
  await expect(output(page).locator('[data-event-id="agent-message"]')).toBeHidden()
  await expect(output(page).locator('[data-event-id="agent-error"]')).toBeVisible()
  await filters.getByRole('textbox', { name: 'Filter output' }).fill('')
  await expect(output(page).locator('[data-event-id="agent-message"]')).toBeVisible()
})

test('filters MCP and ordinary tool calls independently with paired results', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&emptyOutput=1')
  await eventTotal(page, 0)
  await emit(page, 'mcp-use', 'anvil_issue_tracker/anvil_get_plan\n{}', 'output', 'tool_use')
  await emit(page, 'mcp-result', 'MCP result', 'output', 'tool_result')
  await emit(page, 'ordinary-use', 'Shell\npwd', 'output', 'tool_use')
  await emit(page, 'ordinary-result', 'Shell result', 'output', 'tool_result')
  await eventTotal(page, 4)

  const filters = page.getByRole('toolbar', { name: 'Output filters' })
  const mcp = filters.getByRole('button', { name: 'mcp_tool', exact: true })
  const ordinary = filters.getByRole('button', { name: 'tool_use', exact: true })
  const mcpCall = output(page).locator('[data-event-id="mcp-use"]')
  const mcpResult = output(page).locator('[data-event-id="mcp-result"]')
  const ordinaryCall = output(page).locator('[data-event-id="ordinary-use"]')
  const ordinaryResult = output(page).locator('[data-event-id="ordinary-result"]')
  await expect(mcp).toHaveAttribute('aria-pressed', 'true')
  await expect(ordinary).toHaveAttribute('aria-pressed', 'true')
  await expect(mcp).toContainText('1')
  await expect(ordinary).toContainText('1')
  await expect(mcpCall).toHaveAttribute('data-output-category', 'mcp_tool')
  await expect(mcpResult).toBeVisible()
  await expect(ordinaryResult).toBeVisible()

  await mcp.click()
  await expect(mcp).toHaveAttribute('aria-pressed', 'false')
  await expect(mcpCall).toBeHidden()
  await expect(mcpResult).toBeHidden()
  await expect(ordinaryCall).toBeVisible()
  await expect(ordinaryResult).toBeVisible()
  await expect(history(page)).toContainText('2 of 4 events')

  await ordinary.click()
  await expect(ordinaryCall).toBeHidden()
  await expect(ordinaryResult).toBeHidden()
  await expect(history(page)).toContainText('0 of 4 events')
  await expect(output(page)).toContainText('No events match the current filters.')

  await mcp.click()
  await expect(mcpCall).toBeVisible()
  await expect(mcpResult).toBeVisible()
  await expect(ordinaryCall).toBeHidden()
  await expect(history(page)).toContainText('2 of 4 events')
  await expect(output(page)).not.toContainText('No events match the current filters.')

  await ordinary.click()
  await expect(history(page)).toContainText('4 events')
  await filters.getByRole('button', { name: 'tool_result', exact: true }).click()
  await expect(mcpCall).toBeVisible()
  await expect(ordinaryCall).toBeVisible()
  await expect(mcpResult).toBeHidden()
  await expect(ordinaryResult).toBeHidden()
  await expect(history(page)).toContainText('2 of 4 events')
})

test('copies a single event from its row copy button', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/tests/e2e/fixture/?scenario=output&tools=1')
  await eventTotal(page, 2)
  await emit(page, 'agent-message', 'A message from the agent')
  const message = output(page).locator('[data-event-id="agent-message"]')
  await message.hover()
  await message.getByRole('button', { name: 'Copy event' }).click()
  await expect(message.getByRole('button', { name: 'Copied' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('A message from the agent')
  const result = output(page).locator('[data-output-category="tool_result"]')
  await result.hover()
  await result.getByRole('button', { name: 'Copy event' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('/tmp/project\nfirst.ts\nsecond.ts')
})

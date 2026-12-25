import { expect, test, type Page } from '@playwright/test'
import type { Task, TaskEvent } from '@anvil/protocol/types'

async function emitOutput(page: Page, event: Pick<TaskEvent, 'id' | 'category' | 'text'>): Promise<void> {
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('fixture:output', {
      detail: { taskId: 'output', ts: Date.now(), stream: 'stdout', kind: 'output', ...detail }
    }))
  }, event)
}

async function updateTask(page: Page, patch: Partial<Task>): Promise<void> {
  await page.evaluate(async (patch) => {
    const task = (await window.anvil.tasks.list()).find((task) => task.id === 'output')!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', { detail: { ...task, ...patch } }))
  }, patch)
}

test('activity streams a pulsing dot while waiting and follows thinking, tool calls, results, and messages', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1&emptyOutput=1')
  const output = page.getByRole('log', { name: 'Task output' })
  const activity = output.getByRole('status', { name: 'Agent activity' })
  await expect(activity).toHaveAttribute('title', 'Working…')
  await expect(activity).toContainText('Step 1')
  await expect(activity).not.toContainText('Working')
  const cursor = activity.locator('[data-stream-cursor]')
  await expect.poll(() => cursor.evaluate((element) => getComputedStyle(element).animationName)).toBe('breathe')
  await expect.poll(() => cursor.evaluate((element) => getComputedStyle(element).animationIterationCount)).toBe('infinite')
  await expect(output.locator('[data-output-category]')).toHaveCount(0)

  await emitOutput(page, { id: 'thinking', category: 'thinking', text: 'Checking how the sidebar handles focus' })
  await expect(activity).toHaveAttribute('title', 'Thinking…')
  await emitOutput(page, { id: 'tool-use:shell', category: 'tool_use', text: 'Shell\nnpm run typecheck' })
  await expect(activity).toHaveAttribute('title', 'Running Shell…')
  const thinking = output.locator('[data-event-id="thinking"]')
  await expect(thinking).toContainText('Thought')
  await thinking.click()
  await expect(output.getByText('Checking how the sidebar handles focus', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('agent-activity.png') })

  await emitOutput(page, { id: 'tool-result:shell', category: 'tool_result', text: 'Typecheck passed' })
  await expect(activity).toHaveAttribute('title', 'Processing tool result…')
  await output.locator('[data-event-id="tool-use:shell"]').getByText('Shell', { exact: true }).click()
  await expect(output.getByRole('group', { name: 'Tool output' }).getByText('Typecheck passed', { exact: true })).toBeVisible()
  await emitOutput(page, { id: 'message', category: 'message', text: 'The changes are ready' })
  await expect(activity).toHaveAttribute('title', 'Writing a response…')
  await emitOutput(page, { id: 'message', category: 'message', text: 'The changes are ready for review.' })
  await expect(output.locator('[data-output-category="message"]')).toHaveCount(1)
  await expect(output.getByText('The changes are ready for review.', { exact: true })).toBeVisible()
  await expect(activity).toHaveCount(1)

  await updateTask(page, { status: 'succeeded', deliveryStatus: 'no_changes' })
  await expect(activity).toHaveCount(0)
  await expect(output.getByText('The changes are ready for review.', { exact: true })).toBeVisible()
})

test('an answered task names the background job it waits for and can move on to review', async ({ page }, testInfo) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1&emptyOutput=1')
  const activity = page.getByRole('status', { name: 'Agent activity' })
  await emitOutput(page, { id: 'message', category: 'message', text: 'The page is ready.' })
  await expect(page.getByRole('button', { name: 'Stop job and review' })).toHaveCount(0)
  await updateTask(page, { backgroundJobs: ['npx vite --port 5173'] })
  await expect(activity).toContainText('Waiting for background job: npx vite --port 5173')
  await page.screenshot({ path: testInfo.outputPath('waiting-for-job.png') })
  await page.getByRole('button', { name: 'Stop job and review' }).click()
  await expect(activity).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Stop job and review' })).toHaveCount(0)
})

test('branch preparation overrides old activity, and failed or cancelled tasks stop animating', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/?scenario=output&steering=1&running=1&emptyOutput=1')
  const activity = page.getByRole('status', { name: 'Agent activity' })
  await expect(activity).toHaveAttribute('title', 'Working…')
  await emitOutput(page, { id: 'tool', category: 'tool_use', text: '\n' })
  await expect(activity).toHaveAttribute('title', 'Running a tool…')
  await updateTask(page, { deliveryStatus: 'preparing' })
  await expect(activity).toHaveAttribute('title', 'Preparing branch…')
  for (const status of ['failed', 'cancelled'] as const) {
    await updateTask(page, { status: 'running', deliveryStatus: 'working' })
    await expect(activity).toBeVisible()
    await updateTask(page, { status })
    await expect(activity).toHaveCount(0)
  }
})

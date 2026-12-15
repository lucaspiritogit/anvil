import { expect, test, type Page } from '@playwright/test'
import type { TaskIssueSnapshot } from '@anvil/protocol/types'

function snapshot(owner: string): TaskIssueSnapshot {
  return {
    parent: { id: owner, title: owner, description: '' },
    children: (['queued', 'working', 'blocked', 'complete'] as const).map((status, index) => ({
      id: `${owner}-${index}`, parentId: owner, title: `${owner} ${status}`, status,
      description: '', checklist: [], validation: '', labels: [], priority: 'medium', dependencies: []
    }))
  }
}

async function publish(page: Page, taskId: string, value: TaskIssueSnapshot) {
  await page.evaluate(({ taskId, value }) => window.dispatchEvent(new CustomEvent('fixture:issues', {
    detail: { taskId, snapshot: value }
  })), { taskId, value })
}

test('subtask searches show only parent rows for active and archived tasks', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  const sidebar = page.getByRole('complementary')
  await publish(page, 'settled', snapshot('archived'))
  await publish(page, 'review', snapshot('active'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.getByRole('searchbox').fill('active queued')
  await expect(sidebar.locator('li[data-task-id="review"]')).toBeVisible()
  await expect(sidebar.getByRole('button', { name: /subtasks/i })).toHaveCount(0)
  await expect(sidebar.locator('li li')).toHaveCount(0)

  await page.getByRole('searchbox').fill('archived queued')
  await expect(sidebar.getByRole('button', { name: 'Open task: Clean up old logs', exact: true })).toBeVisible()
  await expect(sidebar.locator('li li')).toHaveCount(0)
})

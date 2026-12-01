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

test('collapsed settled owners discover children before searching or expanding', async ({ page }) => {
  await page.goto('/tests/e2e/fixture/')
  const value = snapshot('archived')
  await publish(page, 'settled', value)
  await page.getByRole('searchbox').fill('archived queued')
  const sidebar = page.getByRole('complementary')
  await expect(sidebar.getByRole('button', { name: 'Open task: Clean up old logs', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('list', { name: 'Subtasks of Clean up old logs' }).getByRole('listitem')).toHaveCount(4)
})

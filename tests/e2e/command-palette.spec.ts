import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

async function openPalette(page: Page): Promise<ReturnType<Page['getByRole']>> {
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
  await page.keyboard.press('F1')
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true })
  await expect(palette).toBeVisible()
  return palette
}

test('F1 opens once, restores focus, and yields to settings, terminals, dialogs, and workspace switches', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:workspaces', JSON.stringify([
      { id: 'default', name: 'Default', createdAt: 0 },
      { id: 'work', name: 'Work', createdAt: 1 }
    ]))
  })
  await page.goto(`${fixture}?workspaces`)
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await expect(prompt).toBeVisible()

  const repeatedWasPrevented = await prompt.evaluate((element) => {
    const event = new KeyboardEvent('keydown', { key: 'F1', repeat: true, bubbles: true, cancelable: true })
    element.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(repeatedWasPrevented).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)

  await prompt.press('F1')
  const palette = page.getByRole('dialog', { name: 'Command palette', exact: true })
  await expect(palette.getByRole('searchbox', { name: 'Search commands' })).toBeFocused()
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(1)
  await page.keyboard.press('Control+,')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(prompt).toBeFocused()

  await prompt.press('Control+,')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const modelTrigger = page.getByRole('button', { name: /^(Choose a model|Model:)/ }).first()
  await modelTrigger.press('Enter')
  const modelDialog = page.getByRole('dialog', { name: 'Choose model', exact: true })
  await expect(modelDialog).toBeVisible()
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const originalSelectInstalled = await page.evaluate(() => {
    const select = window.anvil.workspaces.select
    window.anvil.workspaces.select = async (id) => {
      await new Promise<void>((resolve) => window.addEventListener('fixture:finish-workspace-switch', () => resolve(), { once: true }))
      return select(id)
    }
    return true
  })
  expect(originalSelectInstalled).toBe(true)
  const workspaces = page.getByRole('group', { name: 'Workspaces', exact: true })
  const picker = workspaces.locator('button[aria-haspopup=dialog]')
  await picker.click()
  await workspaces.getByRole('button', { name: 'Work', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Switching workspace…' })).toBeVisible()
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:finish-workspace-switch')))
  await expect(picker).toHaveAccessibleName('Workspace Work')

  await prompt.press('Control+t')
  const terminal = page.getByRole('region', { name: 'Project terminal', exact: true })
  await expect(terminal.locator('canvas')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-terminal]')))).toBe(true)
  await page.keyboard.press('F1')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)
})

test('terminal and caffeine commands use app lifecycles and pending caffeine cannot be repeated', async ({ page }) => {
  await page.goto(`${fixture}?settingsControlled`)
  const palette = await openPalette(page)
  await expect(palette.getByRole('searchbox', { name: 'Search commands' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  const caffeine = palette.getByRole('menuitem', { name: /Toggle caffeine mode/ })
  await expect(caffeine).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(caffeine).toHaveAttribute('aria-pressed', 'true')
  await expect(caffeine).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Enter')
  expect(await page.evaluate(() => window.settingsTest.calls)).toEqual([{ caffeineMode: true }])
  await page.evaluate(() => window.settingsTest.release())
  await expect.poll(() => page.evaluate(async () => (await window.anvil.settings.get()).caffeineMode)).toBe(true)

  await page.keyboard.press('ArrowUp')
  await expect(palette.getByRole('menuitem', { name: /Open terminal/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Project terminal', exact: true }).locator('canvas')).toBeVisible()
  await page.keyboard.press('Control+t')
  await expect(page.getByRole('region', { name: 'Project terminal', exact: true })).toBeHidden()
  await page.keyboard.press('Control+t')
  await expect(page.getByRole('region', { name: 'Project terminal', exact: true })).toBeVisible()
})

test('search ranks a partial match first and activates it with ArrowDown and Enter', async ({ page }) => {
  await page.goto(fixture)
  const palette = await openPalette(page)
  const search = palette.getByRole('searchbox', { name: 'Search commands' })

  await expect(search).toBeFocused()
  await search.pressSequentially('term')
  const results = palette.getByRole('menuitem')
  await expect(results).toHaveCount(1)
  await expect(results.first()).toHaveAccessibleName(/Open terminal/)

  await page.keyboard.press('ArrowDown')
  await expect(results.first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Project terminal', exact: true }).locator('canvas')).toBeVisible()
})

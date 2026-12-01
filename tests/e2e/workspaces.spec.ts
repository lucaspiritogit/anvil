import { expect, test, type Page } from '@playwright/test'
import { chooseProject, chooseProvider } from './composer-setup'

const fixture = '/tests/e2e/fixture/'
const rail = (page: Page) => page.getByRole('group', { name: 'Workspaces', exact: true })
const picker = (page: Page) => rail(page).getByRole('button', { pressed: true })
const menu = (page: Page) => rail(page).getByRole('menu')

async function selectWorkspace(page: Page, name: string): Promise<void> {
  await rail(page).getByRole('button', { name, exact: true, pressed: false }).click()
  await expect(picker(page)).toHaveAccessibleName(name)
  await expect(picker(page)).toBeFocused()
}

async function createWorkspace(page: Page, name: string): Promise<void> {
  await rail(page).getByRole('button', { name: 'New workspace', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Create workspace', exact: true })
  await dialog.getByRole('textbox', { name: 'Workspace name' }).fill(name)
  await dialog.getByRole('button', { name: 'Create workspace', exact: true }).click()
  await expect(page.getByLabel('Settings workspace', { exact: true })).toHaveText(`Workspace: ${name}`)
  await expect(page.getByRole('region', { name: `Codex account for ${name}`, exact: true }).getByRole('status')).toHaveText('Signed out')
  await expect(page.getByRole('region', { name: `OpenCode account for ${name}`, exact: true }).getByRole('status')).toHaveText('Signed out')
}

async function back(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
}

async function titleMetrics(page: Page, selector: string): Promise<{ height: number; textLeft: number; borderBottomWidth: string; appRegion: string }> {
  return page.locator(selector).filter({ hasText: /^ANVIL$/ }).evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const text = element.firstChild!
    const range = document.createRange()
    range.selectNodeContents(text)
    return {
      height: bounds.height,
      textLeft: range.getBoundingClientRect().left - bounds.left,
      borderBottomWidth: getComputedStyle(element).borderBottomWidth,
      appRegion: getComputedStyle(element).getPropertyValue('-webkit-app-region')
    }
  })
}

test('macOS title treatment stays aligned and borderless when the sidebar is expanded or collapsed', async ({ page }) => {
  await page.goto(fixture + '?platform=darwin')
  const expandedTitle = 'aside[aria-label="Task sidebar"] > .drag-region'

  expect(await titleMetrics(page, expandedTitle)).toEqual({ height: 44, textLeft: 78, borderBottomWidth: '0px', appRegion: 'drag' })

  await page.evaluate(async () => window.anvil.settings.set('default', { fontSize: 18 }))
  await page.reload()
  expect(await titleMetrics(page, expandedTitle)).toEqual({ height: 44, textLeft: 78, borderBottomWidth: '0px', appRegion: 'drag' })

  await page.keyboard.press('Meta+b')
  await expect(page.getByRole('complementary', { name: 'Task sidebar' })).toBeHidden()
  expect(await titleMetrics(page, 'main .drag-region')).toEqual({ height: 44, textLeft: 78, borderBottomWidth: '0px', appRegion: 'drag' })
})

test('Workspace rail sits below the sidebar footer and supports one-click switching and a keyboard menu', async ({ page }, testInfo) => {
  await page.goto(fixture)
  await createWorkspace(page, 'Work')
  await back(page)
  const settingsBox = (await page.getByRole('button', { name: 'Settings', exact: true }).boundingBox())!
  const workspaceBox = (await picker(page).boundingBox())!
  expect(workspaceBox.y).toBeGreaterThanOrEqual(settingsBox.y + settingsBox.height)
  await expect(page.getByRole('combobox', { name: 'Workspace', exact: true })).toHaveCount(0)
  await expect(picker(page)).toHaveAccessibleName('Work')
  await expect(rail(page).locator('button[aria-pressed="false"]')).toHaveCount(1)
  await selectWorkspace(page, 'Default')
  await selectWorkspace(page, 'Work')
  await picker(page).press('Enter')
  await expect(picker(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Rename workspace', 'Create workspace', 'Delete workspace'])
  await expect(menu(page).getByRole('menuitem', { name: 'Rename workspace', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu(page).getByRole('menuitem', { name: 'Create workspace', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await expect(menu(page).getByRole('menuitem', { name: 'Delete workspace', exact: true })).toBeFocused()
  const menuBox = (await menu(page).boundingBox())!
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual((await rail(page).boundingBox())!.y + 1)
  await page.screenshot({ path: testInfo.outputPath('workspace-selector.png') })
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)
  await expect(picker(page)).toBeFocused()
  await picker(page).click()
  await page.getByRole('main').click({ position: { x: 24, y: 24 } })
  await expect(picker(page)).toHaveAttribute('aria-expanded', 'false')
})

test('workspace delete action confirms removal, preserves disk files and keeps the last workspace', async ({ page }) => {
  await page.goto(fixture)
  await picker(page).click()
  await expect(menu(page).getByRole('menuitem', { name: 'Delete workspace', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.workspaceTest.create('Work'))
  await expect(picker(page)).toHaveAccessibleName('Work')
  await picker(page).click()
  await menu(page).getByRole('menuitem', { name: 'Delete workspace', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete workspace?' })
  await expect(dialog).toContainText('The workspace folder on disk will not be deleted.')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(picker(page)).toBeFocused()
  await picker(page).click()
  await menu(page).getByRole('menuitem', { name: 'Delete workspace', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete workspace?' }).getByRole('button', { name: 'Delete workspace', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.workspaces.list()).map((workspace) => workspace.name))).toEqual(['Default'])
  await expect(picker(page)).toHaveAccessibleName('Default')
})

test('create and rename validate names, trap focus, prevent duplicates and preserve stable IDs', async ({ page }) => {
  await page.goto(fixture + '?workspaceDelay')
  await picker(page).press('Enter')
  await page.keyboard.press('ArrowDown')
  await expect(menu(page).getByRole('menuitem', { name: 'Create workspace', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Create workspace', exact: true })
  const name = dialog.getByRole('textbox', { name: 'Workspace name' })
  await expect(name).toBeFocused()
  await expect(dialog).toContainText('Start with default settings and signed-out agents.')
  await name.press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Enter a workspace name.')
  await name.fill('  DEFAULT  ')
  await name.press('Enter')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(dialog.getByRole('alert')).toHaveText('A workspace with that name already exists.')
  await name.fill('x'.repeat(81))
  await name.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('Use up to 80 characters')
  await name.fill('  Work  ')
  await name.press('Enter')
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  await expect(page.getByLabel('Settings workspace')).toHaveText('Workspace: Work')
  const created = await page.evaluate(() => window.anvil.workspaces.list())
  expect(created).toHaveLength(2)
  const workId = created.find((workspace) => workspace.name === 'Work')!.id
  await back(page)
  await picker(page).click()
  await menu(page).getByRole('menuitem', { name: 'Rename workspace', exact: true }).click()
  const rename = page.getByRole('dialog', { name: 'Rename workspace', exact: true })
  await rename.getByRole('textbox').fill('Personal')
  await rename.getByRole('button', { name: 'Save name', exact: true }).click()
  await expect(picker(page)).toHaveAccessibleName('Personal')
  await expect(picker(page)).toBeFocused()
  expect((await page.evaluate(() => window.anvil.workspaces.list())).find((workspace) => workspace.id === workId)?.name).toBe('Personal')
  await picker(page).click()
  await menu(page).getByRole('menuitem', { name: 'Rename workspace', exact: true }).click()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button', { name: 'Save name', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(picker(page)).toBeFocused()
  await expect(picker(page)).toHaveAccessibleName('Personal')
})

test('switching restores project, preferences and history while background tasks retain their owner', async ({ page }) => {
  await page.goto(fixture)
  const composer = page.getByRole('form', { name: 'Start a task' })
  await chooseProvider(composer.getByRole('button', { name: /^(Choose a model|Model:)/ }), 'codex', 'gpt-5-mini')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'workbench', 'Workbench')
  await composer.getByRole('textbox').fill('Private draft')
  await page.getByRole('searchbox').fill('layout')
  await page.evaluate(async () => {
    const running = (await window.anvil.tasks.list()).find((task) => task.id === 'running')!
    window.dispatchEvent(new CustomEvent('fixture:task-updated', { detail: { ...running, title: 'Background work continues' } }))
  })
  await createWorkspace(page, 'Work')
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('14')
  await page.getByLabel('Font size', { exact: true }).selectOption('16')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await back(page)
  await expect(page.getByRole('searchbox')).toHaveValue('')
  await expect(page.getByRole('complementary').getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(composer.getByRole('textbox')).toHaveValue('')
  await expect(composer.getByRole('button', { name: 'Choose a model', exact: true })).toBeVisible()
  await expect(page.getByText('No tasks yet.', { exact: true })).toBeVisible()
  await expect(page.getByTestId('composer-project-name')).toHaveText('Anvil')
  await expect(page.getByRole('button', { name: 'Open task: Background work continues', exact: true })).toHaveCount(0)
  await selectWorkspace(page, 'Default')
  await expect(page.getByTestId('composer-project-name')).toHaveText('Workbench')
  await expect(composer.getByRole('button', { name: 'Model: GPT 5 Mini', exact: true })).toBeVisible()
  await expect(composer.getByRole('textbox')).toHaveValue('Private draft')
  await page.getByRole('button', { name: 'Open task: Background work continues', exact: true }).click()
  await expect(page.getByLabel('Task workspace', { exact: true }).first()).toHaveText('Default')
  await page.getByRole('button', { name: 'Open task: Review sidebar changes', exact: true }).click()
  await expect(page.getByLabel('Task workspace', { exact: true }).first()).toHaveText('Default')
  await selectWorkspace(page, 'Work')
  await page.reload()
  await expect(picker(page)).toHaveAccessibleName('Work')
  await expect(page.getByTestId('composer-project-name')).toHaveText('Anvil')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('16')
})

for (const operation of ['Create', 'Rename']) {
  test(`${operation} errors remain inline and allow cancellation`, async ({ page }) => {
    await page.goto(`${fixture}?workspace${operation}Failure`)
    await picker(page).click()
    await menu(page).getByRole('menuitem', { name: `${operation} workspace`, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: `${operation} workspace`, exact: true })
    await dialog.getByRole('textbox').fill('Work')
    await dialog.getByRole('button', { name: operation === 'Create' ? 'Create workspace' : 'Save name', exact: true }).click()
    await expect(dialog.getByRole('alert')).toHaveText(`Could not ${operation.toLowerCase()} workspace. Try again.`)
    await expect(dialog.getByRole('textbox')).toBeEnabled()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(picker(page)).toHaveAccessibleName('Default')
    await expect(picker(page)).toBeFocused()
  })
}

test('switch failures retain one coherent selected workspace and can be retried', async ({ page }) => {
  await page.goto(fixture + '?workspaceSelectFailure&workspaceDelay')
  await page.evaluate(() => window.anvil.workspaces.create('Work'))
  await page.reload()
  await rail(page).getByRole('button', { name: 'Work', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Could not switch workspace. Try again.')
  await expect(picker(page)).toHaveAccessibleName('Default')
  await expect(picker(page)).toBeFocused()
  await page.getByRole('button', { name: 'Retry workspace' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('long names and many workspaces fit small windows and collapsed sidebar is absent from keyboard navigation', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 600, height: 500 })
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
  await page.evaluate(async () => { for (let index = 0; index < 12; index++) await window.anvil.workspaces.create(`Space ${index}`) })
  const longName = 'Work '.repeat(15).trim()
  await createWorkspace(page, longName)
  await back(page)
  await picker(page).click()
  const sidebar = page.getByRole('complementary', { name: 'Task sidebar' })
  await expect(picker(page)).toBeInViewport()
  await expect(picker(page)).toHaveAttribute('title', longName)
  await expect(menu(page)).toBeInViewport()
  await expect(rail(page).getByRole('button', { name: 'New workspace', exact: true })).toBeInViewport()
  expect(await sidebar.evaluate((element) => element.scrollWidth === element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('workspace-small-window.png') })
  await page.keyboard.press('Escape')
  const last = rail(page).getByRole('button', { name: 'Space 11', exact: true })
  await last.focus()
  await expect(last).toBeInViewport()
  await page.keyboard.press('Control+b')
  await expect(picker(page)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('workspace-collapsed.png') })
  await page.keyboard.press('Control+b')
  await expect(picker(page)).toHaveAccessibleName(longName)
  await expect(picker(page)).toHaveAttribute('aria-expanded', 'false')
})

test('Escape closes workspace actions and restores focus to the active workspace', async ({ page }) => {
  await page.goto(fixture)
  await picker(page).press('Enter')
  await expect(menu(page).getByRole('menuitem', { name: 'Rename workspace', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(picker(page)).toBeFocused()
  await expect(picker(page)).toHaveAttribute('aria-expanded', 'false')
})

test('rapid queued selections end with one workspace and its own settings', async ({ page }) => {
  await page.goto(fixture + '?workspaceDelay')
  await chooseProject(page.getByRole('button', { name: 'Project', exact: true }), 'workbench', 'Workbench')
  await page.evaluate(async () => {
    const work = await window.anvil.workspaces.create('Work')
    const personal = await window.anvil.workspaces.create('Personal')
    await window.anvil.settings.set(work.id, { fontSize: 18 })
    await Promise.all([
      window.workspaceTest.select(work.id),
      window.workspaceTest.select('default'),
      window.workspaceTest.select(personal.id)
    ])
  })
  await expect(picker(page)).toHaveAccessibleName('Personal')
  await expect(page.getByRole('complementary').getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Project', exact: true })).toHaveAccessibleDescription('Anvil, /tmp/anvil')
  expect((await page.evaluate(() => window.anvil.workspaces.snapshot())).workspace.name).toBe('Personal')
  await expect(page.getByText('No tasks yet.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('14')
})

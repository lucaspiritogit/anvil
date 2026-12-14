import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

test('the composer machine picker is hidden outside the desktop app', async ({ page }) => {
  await page.goto(fixture)
  await expect(page.getByRole('form', { name: 'Start a task' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Project', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Machine', exact: true })).toHaveCount(0)
})

test('the composer machine picker adds a remote server, remembers it and switches back to local', async ({ page }) => {
  await page.goto(`${fixture}?electron`)
  const trigger = page.getByRole('button', { name: 'Machine', exact: true })
  await expect(trigger).toHaveText('Local')
  await expect(page.getByRole('form', { name: 'Start a task' }).getByRole('button', { name: 'Machine', exact: true })).toHaveCount(0)
  expect((await trigger.boundingBox())!.y).toBeLessThan((await page.getByRole('form', { name: 'Start a task' }).boundingBox())!.y)

  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Choose machine' })
  const machines = dialog.getByRole('list', { name: 'Machines' })
  await expect(machines.getByRole('button', { name: /This computer/ })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Add remote server' }).click()
  const url = dialog.getByRole('textbox', { name: 'Remote server URL' })
  await url.fill('not a url')
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  expect(await page.evaluate(() => window.desktopServerTest.calls.length)).toBe(0)

  await url.fill('https://Builder.Example:443/')
  await url.press('Enter')
  await expect(dialog.getByRole('status')).toHaveText('Server ready. Reloading Anvil…')
  expect(await page.evaluate(() => window.desktopServerTest.calls)).toEqual([{ mode: 'remote', url: 'https://builder.example' }])
  await expect(machines.getByRole('button', { name: /builder\.example/ })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: '/tmp/shots/3-machine-picker.png' })
  await page.keyboard.press('Escape')
  await page.screenshot({ path: '/tmp/shots/4-machine-above-composer.png' })
  await trigger.click()

  await page.reload()
  await expect(trigger).toHaveText('builder.example')
  await trigger.click()
  await expect(machines.getByRole('button', { name: /builder\.example/ })).toHaveAttribute('aria-pressed', 'true')
  await machines.getByRole('button', { name: /This computer/ }).click()
  await expect(dialog.getByRole('status')).toHaveText('Server ready. Reloading Anvil…')
  await expect(machines.getByRole('button', { name: /builder\.example/ })).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(() => window.desktopServerTest.calls)).toEqual([{ mode: 'local' }])
})

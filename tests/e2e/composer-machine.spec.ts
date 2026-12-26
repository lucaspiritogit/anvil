import { expect, test } from '@playwright/test'
import { chooseProvider } from './composer-setup'

const fixture = '/tests/e2e/fixture/'

test('the composer machine picker shows this computer in a browser on the server', async ({ page }) => {
  await page.goto(fixture)
  const trigger = page.getByRole('button', { name: 'Machine', exact: true })
  await expect(trigger).toHaveText('Studio')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Choose machine' })
  await expect(dialog.getByRole('list', { name: 'Machines' }).getByRole('button')).toHaveText([/Studio.*This computer/])
  await expect(dialog.getByRole('button', { name: 'Add remote server' })).toHaveCount(0)
})

test('the composer machine picker names the server in a browser on another computer', async ({ page, baseURL }) => {
  await page.route('http://debian.example.ts.net/**', async (route) => {
    const url = new URL(route.request().url())
    await route.fulfill({ response: await route.fetch({ url: `${baseURL}${url.pathname}${url.search}` }) })
  })
  await page.goto(`http://debian.example.ts.net${fixture}`)
  const trigger = page.getByRole('button', { name: 'Machine', exact: true })
  await expect(trigger).toHaveText('Studio')
  await expect(trigger).toHaveAccessibleDescription('Home server Studio')
  await trigger.click()
  const machines = page.getByRole('dialog', { name: 'Choose machine' }).getByRole('list', { name: 'Machines' })
  await expect(machines.getByRole('button')).toHaveText([/Studio.*Home server this window uses/])
  await expect(machines.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
})

test('the composer machine picker picks where the next session runs without switching servers', async ({ page }) => {
  await page.goto(`${fixture}?electron`)
  const trigger = page.getByRole('button', { name: 'Machine', exact: true })
  await expect(trigger).toHaveText('Studio')
  await expect(page.getByRole('form', { name: 'Start a task' }).getByRole('button', { name: 'Machine', exact: true })).toHaveCount(0)
  expect((await trigger.boundingBox())!.y).toBeLessThan((await page.getByRole('form', { name: 'Start a task' }).boundingBox())!.y)

  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Choose machine' })
  const machines = dialog.getByRole('list', { name: 'Machines' })
  await expect(machines.getByRole('button', { name: /This computer/ })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Add remote server' }).click()
  const url = dialog.getByRole('textbox', { name: 'Remote server URL' })
  await url.fill('not a url')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()

  await url.fill('https://Builder.Example:443/')
  await url.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toHaveText('Build-PC')

  await page.reload()
  await expect(trigger).toHaveText('Build-PC')
  await trigger.click()
  await expect(machines.getByRole('button', { name: /Build-PC/ })).toHaveAttribute('aria-pressed', 'true')
  await machines.getByRole('button', { name: /This computer/ }).click()
  await expect(trigger).toHaveText('Studio')
})

test('a session on another machine offers the factories of that machine', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:desktop-remotes', JSON.stringify(['https://build.example']))
  })
  await page.goto(`${fixture}?electron`)
  const trigger = page.getByRole('button', { name: 'Machine', exact: true })
  const chooseMachine = async (name: RegExp): Promise<void> => {
    await trigger.click()
    await page.getByRole('dialog', { name: 'Choose machine' }).getByRole('list', { name: 'Machines' }).getByRole('button', { name }).click()
  }
  const composer = page.getByRole('form', { name: 'Start a task' })
  const mode = composer.getByRole('combobox', { name: 'Message mode' })
  await chooseProvider(composer.getByRole('button', { name: /^(Choose a model|Model:)/ }), 'codex')
  await composer.getByRole('radio', { name: 'Session' }).click()
  await mode.click()
  await page.getByRole('option', { name: /^Builder/ }).click()
  await expect(mode).toContainText('Builder')

  await chooseMachine(/Build-PC/)
  await expect(mode).toContainText('Auto')
  await mode.click()
  await expect(page.getByRole('option', { name: /^Builder/ })).toHaveCount(0)
  await page.getByRole('option', { name: /^Machine review/ }).click()
  await composer.getByRole('textbox', { name: 'Task prompt' }).fill('Run here')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.desktopServerTest.machineStarts.map((start) => start.factoryId))).toEqual(['machine-review'])
})

test('board cards identify the execution computer for active and archived tasks', async ({ page }) => {
  await page.goto(`${fixture}?electron&machineNames`)
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  const card = (title: string) => page.getByRole('main').getByRole('listitem').filter({ has: page.getByRole('button', { name: `Open task: ${title}`, exact: true }) })
  await expect(card('Review sidebar changes')).toContainText('Studio')
  await expect(card('Build streaming support')).toContainText('Build-PC')
  await expect(card('Clean up old logs')).toContainText('Build-PC')
  await expect(page.getByRole('main')).not.toContainText('build.example.com')
})

test('sidebar rows name their machine and say when it is offline', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem('fixture:desktop-unreachable', JSON.stringify(['https://build.example.com:4780']))
  })
  await page.goto(`${fixture}?electron&machineNames`)
  const machine = (title: string) => page.getByRole('button', { name: `Open task: ${title}`, exact: true }).locator('[data-row-machine]')
  await expect(machine('Review sidebar changes')).toHaveText('This computer')
  await expect(machine('Build streaming support')).toHaveText('Build-PCoffline')
  await expect(machine('Build streaming support')).toHaveAttribute('title', 'Runs on Build-PC, which is offline')
  const row = page.getByRole('button', { name: 'Open task: Build streaming support', exact: true })
  const [bounds, tag, age] = await Promise.all([row.boundingBox(), row.locator('[data-row-machine]').boundingBox(), row.locator('time').boundingBox()])
  expect(tag!.x + tag!.width).toBeLessThanOrEqual(age!.x)
  expect(age!.x + age!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
})

test('a machine that cannot answer keeps its last known name', async ({ page }) => {
  await page.goto(`${fixture}?electron&machineNames`)
  const machine = page.getByRole('button', { name: 'Open task: Build streaming support', exact: true }).locator('[data-row-machine]')
  await expect(machine).toHaveText('Build-PC')
  await page.evaluate(() => { localStorage.setItem('fixture:desktop-nameless', 'true') })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Machine', exact: true })).toHaveText('Studio')
  await expect(machine).toHaveText('Build-PC')
})

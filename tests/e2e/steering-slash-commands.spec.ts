import { expect, test, type Page } from '@playwright/test'

async function openSteering(page: Page, running = true) {
  await page.goto(`/tests/e2e/fixture/?scenario=output&steering=1${running ? '&running=1' : ''}`)
  await page.evaluate(() => {
    window.slashCommandTest.commands = {
      codex: [
        { name: 'review', description: 'Review the current diff', source: 'project', kind: 'skill', insertText: '$review' },
        { name: 'deploy', description: 'Ship to staging', source: 'user', kind: 'command', insertText: '/prompts:deploy' }
      ]
    }
    const requests: unknown[] = []
    Object.assign(window, { steeringRequests: requests })
    window.addEventListener('fixture:steering', (event) => requests.push((event as CustomEvent).detail))
  })
  const composer = page.getByRole('form', { name: 'Steer task' })
  return { composer, input: composer.getByRole('textbox', { name: 'Message to agent' }), list: composer.getByRole('listbox', { name: 'Slash commands' }) }
}

const steeringRequests = (page: Page) => page.evaluate(() => (window as unknown as { steeringRequests: unknown[] }).steeringRequests)

test('steering slash picker lists the task agent skills and session settings only', async ({ page }, testInfo) => {
  const { input, list } = await openSteering(page)
  await input.pressSequentially('/')
  await expect(input).toHaveAttribute('aria-expanded', 'true')
  const settings = list.getByRole('group', { name: 'Settings' })
  await expect(settings.getByRole('option', { name: '/model', exact: true })).toBeVisible()
  await expect(settings.getByRole('option', { name: '/attach', exact: true })).toBeVisible()
  for (const hidden of ['/verify', '/single', '/worktree', '/local']) await expect(list.getByRole('option', { name: hidden, exact: true })).toHaveCount(0)
  await expect(list.getByRole('group', { name: 'Skills & commands' }).getByRole('option', { name: '$review', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('steering-slash-picker.png') })
  expect(await page.evaluate(() => window.slashCommandTest.calls.at(-1))).toEqual({ agentId: 'codex', workspaceId: 'default', taskId: 'output' })

  await input.pressSequentially('revi')
  await expect(list.getByRole('option')).toHaveCount(1)
  await input.press('Enter')
  await expect(input).toHaveValue('$review ')
  await expect(list).toHaveCount(0)
  expect(await steeringRequests(page)).toEqual([])

  await input.pressSequentially('the auth module')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await steeringRequests(page)).toEqual([{ taskId: 'output', message: '$review the auth module', mode: 'steer' }])
})

test('steering slash settings open the model picker and attach files', async ({ page }) => {
  const { composer, input, list } = await openSteering(page, false)
  await input.fill('Keep going ')
  await input.pressSequentially('/model')
  await input.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Choose model', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(input).toHaveValue('Keep going ')

  const chooser = page.waitForEvent('filechooser')
  await input.pressSequentially('/attach')
  await list.getByRole('option', { name: '/attach', exact: true }).click()
  await (await chooser).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await expect(composer.getByRole('list', { name: 'File attachments' }).getByText('notes.txt')).toBeVisible()
  await expect(input).toHaveValue('Keep going ')

  await input.pressSequentially('/nothing-here')
  await expect(composer.getByText('No matching skills or commands.')).toBeVisible()
  await input.press('Escape')
  await expect(list).toHaveCount(0)
  await input.press('Enter')
  await expect(input).toHaveValue('')
  expect(await steeringRequests(page)).toMatchObject([{ taskId: 'output', message: 'Keep going /nothing-here', attachments: [{ filename: 'notes.txt' }] }])
})

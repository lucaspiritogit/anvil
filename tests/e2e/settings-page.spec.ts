import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixture/'

test('worktree profiles require trust for edited steps and save the selected base', async ({ page }, testInfo) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Source control' }).click()
  await page.getByLabel('Default worktree base').selectOption('refs/heads/main')
  await page.getByLabel('Worktree setup steps').fill('npm run build')
  const save = page.getByRole('button', { name: 'Save profile', exact: true })
  await expect(save).toBeDisabled()
  await page.getByLabel(/I trust these commands/).check()
  await save.click()
  await expect(page.getByText('Profile up to date')).toBeVisible()
  expect(await page.evaluate(() => window.projectSettingsTest.calls.at(-1)?.worktreeProfile)).toMatchObject({
    base: 'refs/heads/main', commands: ['npm run build']
  })
  await expect(page.getByRole('heading', { name: 'Managed worktrees' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('worktree-profile.png') })
})

const openWorktrees = async (page: Page, params = '?worktrees'): Promise<void> => {
  await page.goto(`${fixture}${params}`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Worktrees', exact: true }).click()
}
const cleans = (page: Page) => page.evaluate(() => window.worktreeTest.cleans)

test('Worktrees lists every project before sizes arrive and isolates a broken project', async ({ page }, testInfo) => {
  await openWorktrees(page, '?worktrees&slowSizes')
  const anvil = page.getByRole('list', { name: 'Worktrees in Anvil' }).getByRole('listitem')
  const workbench = page.getByRole('list', { name: 'Worktrees in Workbench' }).getByRole('listitem')
  await expect(anvil).toHaveCount(5)
  await expect(workbench).toHaveCount(2)
  await expect(page.getByText('7 worktrees · 1 orphaned')).toBeVisible()
  const clean = anvil.filter({ hasText: 'Polish task cards' })
  await expect(clean).toContainText('Clean')
  await expect(clean).toContainText('anvil/approved')
  await expect(clean).toContainText('/tmp/anvil-worktrees/approved')
  await expect(clean).toContainText('Calculating size…')
  expect(await page.evaluate(() => window.worktreeTest.sizes.length)).toBe(3)
  await page.evaluate(() => window.worktreeTest.releaseSizes())
  await expect(clean).toContainText('5.0 MB')
  await expect(page.getByRole('region', { name: 'Managed worktrees' })).toContainText('35.0 MB')
  expect(await page.evaluate(() => [window.worktreeTest.maxActiveSizes, window.worktreeTest.sizes.length])).toEqual([3, 7])

  await expect(anvil.filter({ hasText: 'Review sidebar changes' })).toContainText('2 uncommitted files · Awaiting merge or archive')
  await expect(anvil.filter({ hasText: 'Orphaned checkout' }).getByRole('button', { name: /Open task/ })).toHaveCount(0)
  for (const [row, reason] of [
    [anvil.filter({ hasText: 'Build streaming support' }), 'The task is running'],
    [workbench.filter({ hasText: 'Retry provider setup' }), 'The worktree is locked']
  ] as const) {
    await expect(row).toContainText(`Cannot be deleted: ${reason}`)
    await expect(row.getByRole('button', { name: /delete/i })).toHaveCount(0)
  }

  const broken = page.getByRole('region', { name: 'Broken' })
  await expect(broken.getByRole('alert')).toHaveText('The project folder is missing: /tmp/broken')
  await page.screenshot({ path: testInfo.outputPath('worktrees.png') })
  await page.evaluate(() => { window.worktreeTest.broken = [] })
  await broken.getByRole('button', { name: 'Retry loading worktrees for Broken' }).click()
  await expect(broken).toHaveCount(0)
  await expect(anvil).toHaveCount(5)
})

test('deleting a clean worktree needs confirmation and works by keyboard', async ({ page }) => {
  await openWorktrees(page)
  const remove = page.getByRole('button', { name: 'Delete worktree Polish task cards (anvil/approved)' })
  await remove.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Delete worktree?' })
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  for (const text of ['Polish task cards', 'anvil/approved', '/tmp/anvil-worktrees/approved', 'Ignored files', 'The branch and its commits are kept.']) {
    await expect(dialog).toContainText(text)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(remove).toBeFocused()
  expect(await cleans(page)).toEqual([])

  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Removed 1 worktree. Its branch was kept.')).toBeVisible()
  await expect(remove).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Worktree summary' })).toBeFocused()
  const [call] = await cleans(page)
  expect(call).toEqual({ projectId: 'project-0', taskId: 'approved', branch: 'anvil/approved', fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })
})

test('force delete says what is lost and accepts exactly the listed blockers', async ({ page }, testInfo) => {
  await openWorktrees(page)
  await page.getByRole('button', { name: 'Force delete worktree Layout test task (anvil/output)' }).click()
  const open = page.getByRole('dialog', { name: 'Delete worktree of an open task?' })
  await expect(open).toContainText('This task is not merged or archived yet.')
  await expect(open).not.toContainText('permanently lost')
  await open.getByRole('button', { name: 'Delete anyway' }).click()
  await expect(open).toHaveCount(0)

  await page.getByRole('button', { name: 'Force delete worktree Review sidebar changes (anvil/review)' }).click()
  const dirty = page.getByRole('dialog', { name: 'Delete worktree and lose uncommitted work?' })
  await expect(dirty).toContainText('2 uncommitted files will be permanently lost.')
  await expect(dirty).toContainText('This task is not merged or archived yet.')
  await page.screenshot({ path: testInfo.outputPath('worktree-force-delete.png') })
  const fingerprint = await page.evaluate(() => window.worktreeTest.entries['project-0'].find((entry) => entry.taskId === 'review')!.fingerprint)
  await dirty.getByRole('button', { name: 'Delete and lose changes' }).click()
  await expect(dirty).toHaveCount(0)
  const calls = await cleans(page)
  expect(calls[0]).toMatchObject({ projectId: 'project-1', taskId: 'output', accept: ['awaiting'] })
  expect(calls[1]).toEqual({ projectId: 'project-0', taskId: 'review', branch: 'anvil/review', fingerprint, accept: ['awaiting', 'uncommitted'] })
})

test('a refused deletion shows the server message and refreshes the list', async ({ page }) => {
  await openWorktrees(page)
  const row = page.getByRole('list', { name: 'Worktrees in Anvil' }).getByRole('listitem').filter({ hasText: 'Polish task cards' })
  await expect(row).toBeVisible()
  await page.evaluate(() => {
    window.worktreeTest.failures.approved = 'Checkout changed. Refresh and retry.'
    Object.assign(window.worktreeTest.entries['project-0'][0], { state: 'uncommitted', softBlockers: ['uncommitted'], uncommittedFiles: 1 })
  })
  await row.getByRole('button', { name: /^Delete worktree/ }).click()
  await page.getByRole('dialog', { name: 'Delete worktree?' }).getByRole('button', { name: 'Delete worktree' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Checkout changed. Refresh and retry.' })).toBeVisible()
  await expect(row).toContainText('1 uncommitted file')
  await expect(row.getByRole('button', { name: /^Force delete worktree/ })).toBeVisible()
})

test('bulk removal covers only safe worktrees and reports partial failures', async ({ page }) => {
  await openWorktrees(page)
  await page.evaluate(() => { window.worktreeTest.failures.approved = 'An agent is running' })
  const bulk = page.getByRole('button', { name: 'Remove safe worktrees (3)' })
  await bulk.click()
  const dialog = page.getByRole('dialog', { name: 'Remove 3 safe worktrees?' })
  await expect(dialog).toContainText('Anvil · 3 worktrees')
  await expect(dialog).not.toContainText('Review sidebar changes')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(bulk).toBeFocused()
  expect(await cleans(page)).toEqual([])
  await bulk.click()
  await dialog.getByRole('button', { name: 'Remove 3 worktrees' }).click()
  await expect(page.getByText('Removed 2 worktrees. Their branches were kept.')).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'Polish task cards (anvil/approved): An agent is running' })).toBeVisible()
  const calls = await cleans(page)
  expect(calls.map((call) => call.taskId)).toEqual(['approved', 'settled', 'orphan'])
  expect(calls.every((call) => call.accept === undefined)).toBe(true)
  await expect(page.getByRole('button', { name: 'Remove safe worktrees (1)' })).toBeVisible()
})

test('Worktrees opens a task and links to the project profile', async ({ page }) => {
  await openWorktrees(page)
  await page.getByRole('button', { name: 'Worktree profile for Workbench' }).click()
  await expect(page.getByRole('heading', { name: 'Source control', exact: true })).toBeVisible()
  await expect(page.getByTestId('settings-page').getByLabel('Project', { exact: true })).toHaveValue('project-1')
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Worktrees', exact: true }).click()
  await page.getByRole('button', { name: 'Open task Review sidebar changes (anvil/review)' }).click()
  await expect(page.getByTestId('settings-page')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Review sidebar changes' })).toBeVisible()
})

test('Worktrees fits a 390px window and has an empty state', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 780 })
  await openWorktrees(page)
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(page.getByRole('list', { name: 'Worktrees in Anvil' }).getByRole('listitem')).toHaveCount(5)
  const settings = page.getByTestId('settings-page')
  expect(await settings.locator('main').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('worktrees-narrow.png') })
  await page.getByRole('button', { name: 'Force delete worktree Review sidebar changes (anvil/review)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete worktree and lose uncommitted work?' })
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('worktree-force-delete-narrow.png') })
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await page.setViewportSize({ width: 1024, height: 780 })
  await openWorktrees(page, '')
  await expect(page.getByText('No worktrees yet.', { exact: false })).toBeVisible()
})

test('Display previews and persists the light and dark diff themes', async ({ page }, testInfo) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Display', exact: true }).click()
  const preview = page.getByLabel('Diff theme preview')
  await expect(preview.getByText('dark', { exact: true })).toBeVisible()
  await expect(preview.getByText('light', { exact: true })).toBeVisible()
  await expect(preview.getByText('pierre-dark', { exact: true })).toBeVisible()
  await expect(preview.getByText('pierre-light', { exact: true })).toBeVisible()
  await page.getByLabel('Dark diff theme', { exact: true }).selectOption('github-dark')
  await page.getByLabel('Light diff theme', { exact: true }).selectOption('github-light')
  await expect(preview.getByText('github-dark', { exact: true })).toBeVisible()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.anvil.settings.get())).toMatchObject({
    diffThemes: { dark: 'github-dark', light: 'github-light' }
  })
  await page.screenshot({ path: testInfo.outputPath('settings-diff-themes.png') })
})

test('Command+, opens settings on macOS and shortcuts remain editable', async ({ page }, testInfo) => {
  await page.goto(`${fixture}?platform=darwin`)
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
  await page.keyboard.press('Meta+,')
  const navigation = page.getByRole('navigation', { name: 'Settings sections' })
  await expect(navigation).toBeVisible()
  await navigation.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click()
  const shortcut = page.getByRole('button', { name: '⌘B', exact: true })
  await shortcut.click()
  await page.keyboard.press('Escape')
  await expect(navigation).toBeVisible()
  await shortcut.click()
  await page.keyboard.press('Meta+Shift+b')
  await expect(page.getByRole('button', { name: '⌘⇧B', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.settings.get()).keybindings.toggleSidebar)).toBe('Mod+Shift+B')
  await page.screenshot({ path: testInfo.outputPath('settings-shortcuts.png') })
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(shortcut).toBeVisible()
})

test('Connections offers only Tailscale sharing', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const navigation = page.getByRole('navigation', { name: 'Settings sections' })
  const connectionsButton = navigation.getByRole('button', { name: 'Connections', exact: true })
  await expect(connectionsButton.locator('svg')).toHaveCount(1)
  await connectionsButton.click()
  await expect(page.getByRole('heading', { name: 'Machines' })).toHaveCount(0)

  const tailscale = page.getByRole('checkbox', { name: /^Tailscale HTTPS/ })
  await expect(tailscale).not.toBeChecked()
  await expect(tailscale).toBeEnabled()
  await tailscale.click()
  await expect(tailscale).toBeChecked()
  await expect(page.getByRole('button', { name: 'Show QR code' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('The HTTPS address reached this Anvil server.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy Tailscale URL' })).toBeVisible()
  await page.getByRole('button', { name: 'Show QR code' }).click()
  await expect(page.getByRole('button', { name: 'Hide QR code' })).toBeVisible()
  await tailscale.click()
  await expect(tailscale).not.toBeChecked()
})

test('Electron Connections adds and removes machines without a way to switch servers', async ({ page }, testInfo) => {
  await page.clock.install()
  await page.addInitScript(() => {
    if (localStorage.getItem('fixture:desktop-remotes')) return
    localStorage.setItem('fixture:desktop-remotes', JSON.stringify(['http://offline.example']))
    localStorage.setItem('fixture:desktop-unreachable', JSON.stringify(['http://offline.example']))
  })
  await page.goto(`${fixture}?electron`)
  await page.getByRole('button', { name: 'Machine', exact: true }).click()
  const picker = page.getByRole('dialog', { name: 'Choose machine' })
  await expect(picker.getByRole('button', { name: /Not reachable/ })).toBeDisabled()
  await page.keyboard.press('Escape')

  const openConnections = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connections', exact: true }).click()
  }
  await openConnections()
  const section = page.getByRole('region', { name: 'Machines' })
  const machines = section.getByRole('list', { name: 'Machines' }).getByRole('listitem')
  const offline = machines.filter({ hasText: 'http://offline.example' })
  await expect(machines).toHaveCount(2)
  await expect(machines.first()).toContainText('This computer')
  await expect(machines.first().getByRole('button')).toHaveCount(0)
  await expect(offline).toContainText('Offline')
  await expect(page.getByRole('radiogroup', { name: 'Electron server target' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Connect( |$)/ })).toHaveCount(0)

  await page.evaluate(() => { window.desktopServerTest.unreachable = [] })
  await page.clock.runFor(15_000)
  await expect(offline).not.toContainText('Offline')

  const input = section.getByLabel('Add a machine')
  await input.fill('https://builder.example/path')
  await section.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(section.getByRole('alert')).toHaveText('Anvil server URL cannot include a path.')
  await input.fill('https://missing.invalid')
  await section.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(section.getByRole('alert')).toHaveText('Could not reach an Anvil server at https://missing.invalid.')
  await expect(input).toHaveValue('https://missing.invalid')
  await input.fill('https://Builder.example:443/')
  await input.press('Enter')
  await expect(machines).toHaveCount(3)
  await expect(input).toHaveValue('')
  await page.screenshot({ path: testInfo.outputPath('settings-machines.png') })

  await offline.getByRole('button', { name: 'Remove http://offline.example' }).click()
  await expect(machines).toHaveCount(2)
  await page.reload()
  await openConnections()
  await expect(machines).toHaveCount(2)
  await expect(machines.last()).toContainText('https://builder.example')
})

const openTailscale = async (page: Page, tailscale: unknown, probes: Record<string, string | null> = {}, remotes: string[] = []) => {
  await page.addInitScript(([discovery, results, added]) => {
    localStorage.setItem('fixture:tailscale', discovery)
    localStorage.setItem('fixture:tailscale-probes', results)
    localStorage.setItem('fixture:desktop-remotes', added)
  }, [tailscale, probes, remotes].map((value) => JSON.stringify(value)))
  await page.goto(`${fixture}?electron`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  expect(await page.evaluate(() => window.desktopServerTest.probed)).toEqual([])
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connections', exact: true }).click()
  return page.getByRole('group', { name: 'Found on Tailscale' })
}
const tailscaleDevice = (name: string, online = true) => {
  const dnsName = `${name}.example.ts.net`
  return { dnsName, name, hosts: [dnsName, name], online }
}

test('Electron Connections adds only the Tailscale devices the user selects', async ({ page }, testInfo) => {
  const names = ['build-box', 'linux-pc', 'studio', 'gone', 'phone', 'slow-nas']
  const group = await openTailscale(page, { status: 'ready', devices: [...names.map((name) => tailscaleDevice(name)), tailscaleDevice('old-laptop', false)] }, {
    'build-box.example.ts.net': 'https://build-box.example.ts.net',
    'linux-pc.example.ts.net': 'https://linux-pc.example.ts.net:8443',
    'gone.example.ts.net': 'https://gone.invalid',
    'slow-nas.example.ts.net': 'slow'
  }, ['https://studio.example.ts.net:9443'])
  const machines = page.getByRole('region', { name: 'Machines' }).getByRole('list', { name: 'Machines' }).getByRole('listitem')

  await expect(group.getByRole('checkbox')).toHaveCount(3)
  await expect(group.getByRole('listitem').filter({ hasText: 'studio' })).toContainText('Added')
  await expect(group.getByRole('status')).toHaveText('Checking slow-nas for Anvil…')
  await expect(group).toContainText('Anvil not found on phone.')
  await expect(group).toContainText('Offline: old-laptop')
  await expect(group.getByRole('button', { name: 'Add selected' })).toBeDisabled()
  await expect(machines).toHaveCount(2)
  expect(await page.evaluate(() => window.desktopServerTest.probed)).not.toContain('old-laptop.example.ts.net')

  for (const name of ['build-box', 'linux-pc', 'gone']) await group.getByRole('checkbox', { name }).check()
  await page.screenshot({ path: testInfo.outputPath('tailscale-found.png') })
  await group.getByRole('button', { name: 'Add 3 selected' }).click()
  await expect(group.getByRole('alert')).toContainText('Could not add gone.')
  await expect(machines).toHaveCount(4)
  await expect(machines.last()).toContainText('https://linux-pc.example.ts.net:8443')
  await expect(group.getByRole('checkbox')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('tailscale-added.png') })

  await page.getByRole('button', { name: 'Remove https://build-box.example.ts.net' }).click()
  await expect(group.getByRole('checkbox', { name: 'build-box' })).not.toBeChecked()
})

test('Electron Connections explains when Tailscale is unavailable and recovers on refresh', async ({ page }, testInfo) => {
  const group = await openTailscale(page, { status: 'signed-out' })
  await expect(group.getByRole('status')).toContainText('Tailscale is signed out on this computer.')
  await expect(group.getByRole('checkbox')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('tailscale-unavailable.png') })
  await page.getByLabel('Add a machine by address').fill('https://builder.example')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Remove https://builder.example' })).toBeVisible()

  await page.evaluate(() => {
    window.desktopServerTest.tailscale = { status: 'ready', devices: [{ dnsName: 'nas.example.ts.net', name: 'nas', hosts: ['nas.example.ts.net'], online: true }] }
    window.desktopServerTest.probes = { 'nas.example.ts.net': 'https://nas.example.ts.net' }
  })
  await group.getByRole('button', { name: 'Refresh' }).click()
  await expect(group.getByRole('checkbox', { name: 'nas' })).not.toBeChecked()
})

test('Connections reflects a failed rebind and recovers on retry', async ({ page }) => {
  await page.goto(fixture)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connections', exact: true }).click()
  const toggle = page.getByRole('checkbox', { name: /^Tailscale HTTPS/ })
  await page.evaluate(() => { window.connectionsTest.failNextRebind = true })
  await toggle.click()
  await expect(page.getByRole('alert')).toHaveText('Port unavailable for testing')
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('Escape leaves settings without dismissing the preceding task composer', async ({ page }) => {
  await page.goto(`${fixture}?platform=darwin`)
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  await prompt.fill('Keep the draft')
  const original = await prompt.elementHandle()
  await page.keyboard.press('Meta+,')
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(prompt).toBeVisible()
  await expect(prompt).toHaveValue('Keep the draft')
  expect(await original?.evaluate((element) => element === document.activeElement)).toBe(true)
})

test('workspace settings restore appearance and persist workspace-local edits on switch', async ({ page }) => {
  await page.goto(`${fixture}?workspaces`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const navigation = page.getByRole('navigation', { name: 'Settings sections' })
  await navigation.getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByLabel('Font size', { exact: true }).selectOption('18')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.evaluate(() => { void window.workspaceTest.create('Work') })
  await navigation.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('14')
  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await page.getByLabel('Font size', { exact: true }).selectOption('12')
  await page.evaluate(() => window.workspaceTest.select('default'))
  await navigation.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('18')
  await page.evaluate(() => window.workspaceTest.select(JSON.parse(localStorage.getItem('fixture:workspaces')!)[1].id))
  await navigation.getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('12')
})

test('rapid autosaves keep latest input and failure retry across dismissal', async ({ page }) => {
  await page.goto(`${fixture}?settingsControlled`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const display = () => page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Display', exact: true }).click()
  await display()
  const font = page.getByLabel('Font size', { exact: true })
  await font.selectOption('18')
  await font.selectOption('12')
  await expect.poll(() => page.evaluate(() => window.settingsTest.calls.length)).toBe(1)
  await page.evaluate(() => window.settingsTest.release())
  await expect.poll(() => page.evaluate(() => window.settingsTest.calls.length)).toBe(2)
  await expect(font).toHaveValue('12')
  await expect(page.getByText('Saving settings…', { exact: true })).toBeVisible()
  await expect(page.getByText('Saved', { exact: true })).toBeHidden()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.settingsTest.release(true))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await display()
  await expect(font).toHaveValue('12')
  await expect(page.getByRole('alert')).toContainText('Could not save settings')
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.settingsTest.calls.length)).toBe(3)
  await page.evaluate(() => window.settingsTest.release())
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.settingsTest.calls)).toEqual([{ fontSize: 18 }, { fontSize: 12 }, { fontSize: 12 }])
})

test('pending workspace autosave captures its destination before a switch', async ({ page }) => {
  await page.goto(`${fixture}?settingsControlled&workspaces`)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByLabel('Font size', { exact: true }).selectOption('18')
  await page.evaluate(() => { void window.workspaceTest.create('Work') })
  await expect.poll(() => page.evaluate(() => window.settingsTest.calls.length)).toBe(1)
  await page.evaluate(() => window.settingsTest.release())
  await expect(page.getByLabel('Settings workspace')).toContainText('Work')
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('14')
  await page.evaluate(() => window.workspaceTest.select('default'))
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Display', exact: true }).click()
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('18')
  expect(await page.evaluate(() => window.settingsTest.destinations)).toEqual(['default'])
})

test('project removal errors remain accessible in settings content', async ({ page }) => {
  await page.goto(fixture)
  await page.evaluate(() => {
    window.anvil.projects.remove = async () => { throw new Error('Could not remove project: fixture failure.') }
  })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  const settings = page.getByTestId('settings-page')
  await expect(settings.locator('main').getByRole('alert')).toHaveText('Could not remove project: fixture failure.')
  await expect(settings.getByRole('button', { name: /^(Save|Close)$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
})

test('Settings floats over the workspace and fits narrow windows', async ({ page }) => {
  await page.goto(fixture)
  const prompt = page.getByRole('textbox', { name: 'Task prompt' })
  const underlying = await prompt.elementHandle()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
  await expect(dialog).toBeVisible()
  expect(await underlying?.isVisible()).toBe(true)
  expect((await dialog.boundingBox())!.x).toBeGreaterThan(0)
  await page.setViewportSize({ width: 390, height: 680 })
  await dialog.getByRole('button', { name: 'Source control', exact: true }).click()
  await expect(dialog.getByRole('heading', { name: 'Source control', exact: true })).toBeVisible()
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.mouse.click(3, 3)
  await expect(dialog).toBeHidden()
})

test('Settings freezes the native task browser into a snapshot until dismissed', async ({ page }) => {
  await page.goto(`${fixture}?scenario=output&electron&browser`)
  const body = page.locator('body')
  const snapshot = page.getByRole('region', { name: 'Browser' }).locator('img')
  await expect(body).toHaveAttribute('data-browser-visible', 'true')
  await expect(snapshot).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible()
  await expect(body).toHaveAttribute('data-browser-visible', 'false')
  await expect(snapshot).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(body).toHaveAttribute('data-browser-visible', 'true')
  await expect(snapshot).toHaveCount(0)
})

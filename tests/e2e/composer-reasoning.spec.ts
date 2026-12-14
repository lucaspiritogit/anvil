import { browseProvider, chooseEffort, chooseProvider, effortOf, effortRow, expectEfforts } from './composer-setup'
import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/?reasoningModels'

test('stale saved effort is replaced and persisted when metadata loads', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: 'opencode', modelsByAgent: { opencode: 'openrouter/deepseek/deepseek-v4' },
      reasoningByAgentModel: { '["opencode","openrouter/deepseek/deepseek-v4"]': 'medium' }
    }, lastProjectId: null } }))
  })
  await page.goto(fixture)
  await expect(effortOf(page.getByRole('form', { name: 'Start a task' }).getByRole('button', { name: /^Model:/ }))).toHaveText('· high')
  await expect.poll(() => page.evaluate(async () => (await window.anvil.workspaces.getPreferences('default')).composer.reasoningByAgentModel))
    .toEqual({ '["opencode","openrouter/deepseek/deepseek-v4"]': 'high' })
})

test('late metadata refreshes only the selected agent and blocks stale effort submission while loading', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: 'opencode', modelsByAgent: { opencode: 'openrouter/deepseek/deepseek-v4' }, reasoningByAgentModel: {}
    }, lastProjectId: null } }))
  })
  await page.goto(fixture)
  await page.evaluate(() => {
    const original = window.anvil.agents.models
    window.anvil.agents.models = async (agentId) => {
      if (agentId === 'opencode') await new Promise<void>((resolve) => window.addEventListener('fixture:models-ready', () => resolve(), { once: true }))
      return original(agentId)
    }
  })
  const composer = page.getByRole('form', { name: 'Start a task' })
  const agent = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  const reasoning = effortOf(agent)
  const dialog = await browseProvider(agent, 'opencode')
  await expect(dialog.getByRole('radio')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await composer.getByRole('textbox').fill('Wait for model efforts')
  await expect(reasoning).toHaveText('· Loading efforts…')
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await composer.getByRole('textbox').press('Control+Enter')
  expect(await page.evaluate(async () => (await window.anvil.tasks.list()).filter((task) => task.id.startsWith('started-')))).toHaveLength(0)
  await chooseProvider(agent, 'codex')
  await expect(reasoning).toHaveText('· high')
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:models-ready')))
  await expect(reasoning).toHaveText('· high')
  await chooseProvider(agent, 'opencode')
  await expect(reasoning).toHaveText('· high')
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

test('the same model ID keeps separate agent choices and forwards the Codex option ID', async ({ page }) => {
  await page.goto(fixture)
  await page.evaluate(() => {
    window.anvil.agents.models = async (agentId) => ({
      agentId, models: ['shared-model'], reasoningByModel: {
        'shared-model': {
          options: agentId === 'codex'
            ? [{ id: 'low', level: 'low' }, { id: 'native-max', level: 'max' }]
            : [{ id: 'fast', level: 'fast' }, { id: 'max', level: 'max' }],
          default: agentId === 'codex' ? 'native-max' : 'fast'
        }
      }
    })
  })
  const composer = page.getByRole('form', { name: 'Start a task' })
  const agent = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  const effort = effortOf(agent)
  const selectModel = async (): Promise<void> => {
    await composer.getByRole('button', { name: /^(Choose a model|Model:)/ }).click()
    await page.getByRole('dialog', { name: 'Choose model' }).getByRole('button', { name: 'Shared Model', exact: true }).click()
  }
  await chooseProvider(agent, 'codex')
  await selectModel()
  await expectEfforts(agent, ['low', 'max'])
  await expect(effort).toHaveText('· max')
  await chooseProvider(agent, 'opencode')
  await selectModel()
  await expectEfforts(agent, ['fast', 'max'])
  await expect(effort).toHaveText('· fast')
  await chooseEffort(agent, 'max')
  await chooseProvider(agent, 'codex')
  await expect(effort).toHaveText('· max')
  await composer.getByRole('textbox').fill('Use Codex native reasoning')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id.startsWith('started-'))))
    .toMatchObject({ agentId: 'codex', model: 'shared-model', reasoningEffort: 'native-max' })
  const started = await page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id.startsWith('started-')))
  expect(started).not.toHaveProperty('thinkingLevel')
  expect(started).not.toHaveProperty('modelEffort')
  expect(await page.evaluate(async () => (await window.anvil.workspaces.getPreferences('default')).composer.reasoningByAgentModel))
    .toEqual({ '["codex","shared-model"]': 'native-max', '["opencode","shared-model"]': 'max' })
})

test('a thinking level on the reasoning slider picks the provider, the model and the level in one click', async ({ page }, testInfo) => {
  await page.goto(fixture)
  await page.evaluate(() => {
    window.anvil.agents.models = async (agentId) => ({
      agentId, models: ['shared-model', 'other-model'], reasoningByModel: {
        'shared-model': { options: agentId === 'codex' ? [{ id: 'low', level: 'low' }, { id: 'native-max', level: 'max' }] : [{ id: 'fast', level: 'fast' }, { id: 'max', level: 'max' }] },
        'other-model': { options: [{ id: 'medium', level: 'medium' }, { id: 'high', level: 'high' }] }
      }
    })
  })
  const composer = page.getByRole('form', { name: 'Start a task' })
  const agent = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  let dialog = await browseProvider(agent, 'codex')
  await expect(await effortRow(dialog, 'Shared Model')).toHaveText(['low', 'max'])
  await expect(await effortRow(dialog, 'Other Model')).toHaveText(['medium', 'high'])
  await dialog.getByRole('navigation', { name: 'Providers' }).getByRole('button', { name: 'OpenCode', exact: true }).click()
  await expect(await effortRow(dialog, 'Shared Model')).toHaveText(['fast', 'max'])
  await page.screenshot({ path: testInfo.outputPath('model-row-levels.png') })
  await (await effortRow(dialog, 'Shared Model')).nth(1).click()
  await expect(dialog.getByRole('button', { name: 'Shared Model', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(composer.getByRole('button', { name: 'Model: Shared Model', exact: true })).toBeVisible()
  await expect(effortOf(agent)).toHaveText('· max')

  dialog = await browseProvider(agent, 'opencode')
  await expect(await effortRow(dialog)).toHaveText(['fast', 'max'])
  await expect((await effortRow(dialog)).nth(1)).toBeChecked()
  await page.screenshot({ path: testInfo.outputPath('model-slider-selected.png') })
  await (await effortRow(dialog, 'Other Model')).first().click()
  await page.keyboard.press('Escape')
  await expect(composer.getByRole('button', { name: 'Model: Other Model', exact: true })).toBeVisible()
  await expect(effortOf(agent)).toHaveText('· medium')
  await composer.getByRole('textbox').fill('One click for both')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id.startsWith('started-'))))
    .toMatchObject({ agentId: 'opencode', model: 'other-model', reasoningEffort: 'medium' })
})

for (const agentId of ['codex', 'opencode']) {
  test(`${agentId} submits the discovered effort immediately after delayed discovery`, async ({ page }) => {
    await page.addInitScript((agentId) => localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: '', modelsByAgent: { [agentId]: 'shared-model' },
      reasoningByAgentModel: { [JSON.stringify([agentId, 'shared-model'])]: 'removed' }
    }, lastProjectId: null } })), agentId)
    await page.goto(fixture)
    await page.evaluate((agentId) => {
      window.anvil.agents.models = async (requestedAgent) => {
        await new Promise<void>((resolve) => window.addEventListener('fixture:models-ready', () => resolve(), { once: true }))
        return { agentId: requestedAgent, models: ['shared-model'], reasoningByModel: {
          'shared-model': { options: [{ id: agentId === 'codex' ? 'native-max' : 'max', level: 'max' }] }
        } }
      }
    }, agentId)
    const composer = page.getByRole('form', { name: 'Start a task' })
    await chooseProvider(composer.getByRole('button', { name: /^(Choose a model|Model:)/ }), agentId)
    await composer.getByRole('textbox').fill('Submit immediately')
    const send = composer.getByRole('button', { name: 'Send', exact: true })
    await expect(send).toBeDisabled()
    await page.evaluate(() => window.dispatchEvent(new Event('fixture:models-ready')))
    await send.click()
    await expect.poll(() => page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id.startsWith('started-'))))
      .toMatchObject({ agentId, model: 'shared-model', reasoningEffort: agentId === 'codex' ? 'native-max' : 'max' })
  })
}

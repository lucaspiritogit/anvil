import { browseProvider, chooseEffort, chooseProvider, effortOf, effortRow, expectEfforts } from './composer-setup'
import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/?reasoningModels'

test('Codex shows each Astra variant’s efforts and submits the selected native value', async ({ page }) => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
  await page.addInitScript((levels) => window.addEventListener('fixture:api-ready', () => {
    const options = levels.map((id) => ({ id, level: id, description: `Description of ${id}` }))
    window.anvil.agents.models = async (agentId) => ({
      agentId, models: ['gpt-6.3-astra', 'gpt-6.2-astra'],
      reasoningByModel: {
        'gpt-6.3-astra': { options, default: 'medium' },
        'gpt-6.2-astra': { options: options.slice(0, -1), default: 'low' }
      }
    })
  }), levels)
  await page.goto(fixture)
  const composer = page.getByRole('form', { name: 'Start a task' })
  const trigger = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  const dialog = await browseProvider(trigger, 'codex')
  await expect(await effortRow(dialog, 'GPT 6.2 Astra')).toHaveText(levels.slice(0, -1))
  const choices = await effortRow(dialog, 'GPT 6.3 Astra')
  await expect(choices).toHaveText(levels)
  expect(await choices.evaluateAll((buttons) => buttons.every((button) => button.scrollWidth <= button.clientWidth))).toBe(true)
  const slider = dialog.getByRole('slider', { name: 'Thinking for GPT 6.3 Astra' })
  await expect(slider).toHaveAttribute('aria-valuetext', 'medium')
  await expect(slider).toHaveAccessibleDescription('Description of medium')
  await slider.click()
  await expect(effortOf(trigger)).toHaveText('· xhigh')
  const bounds = (await slider.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(slider).toHaveAttribute('aria-valuetext', 'persistent')
  await expect(slider).toHaveAccessibleDescription('Description of persistent')
  await slider.press('ArrowLeft')
  await expect(effortOf(trigger)).toHaveText('· ultra')
  await page.setViewportSize({ width: 416, height: 760 })
  await expect(slider).toBeInViewport()
  await dialog.getByRole('radio', { name: 'persistent' }).click()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(effortOf(trigger)).toHaveText('· persistent')
  await composer.getByRole('textbox').fill('Use Astra')
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await window.anvil.tasks.list()).find((task) => task.id.startsWith('started-'))))
    .toMatchObject({ agentId: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'persistent' })
})

test('stale saved effort is replaced and persisted when metadata loads', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: 'claude', modelsByAgent: { claude: 'openrouter/deepseek/deepseek-v4' },
      reasoningByAgentModel: { '["claude","openrouter/deepseek/deepseek-v4"]': 'medium' }
    }, lastProjectId: null } }))
  })
  await page.goto(fixture)
  await expect(effortOf(page.getByRole('form', { name: 'Start a task' }).getByRole('button', { name: /^Model:/ }))).toHaveText('· high')
  await expect.poll(() => page.evaluate(async () => (await window.anvil.workspaces.getPreferences('default')).composer.reasoningByAgentModel))
    .toEqual({ '["claude","openrouter/deepseek/deepseek-v4"]': 'high' })
})

test('late metadata refreshes only the selected agent and blocks stale effort submission while loading', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: 'claude', modelsByAgent: { claude: 'openrouter/deepseek/deepseek-v4' }, reasoningByAgentModel: {}
    }, lastProjectId: null } }))
  })
  await page.addInitScript(() => window.addEventListener('fixture:api-ready', () => {
    const original = window.anvil.agents.models
    window.anvil.agents.models = async (agentId) => {
      if (agentId === 'claude') await new Promise<void>((resolve) => window.addEventListener('fixture:models-ready', () => resolve(), { once: true }))
      return original(agentId)
    }
  }))
  await page.goto(fixture)
  const composer = page.getByRole('form', { name: 'Start a task' })
  const agent = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  const reasoning = effortOf(agent)
  const dialog = await browseProvider(agent, 'claude')
  await expect(dialog.getByRole('slider')).toHaveCount(0)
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
  await chooseProvider(agent, 'claude')
  await expect(reasoning).toHaveText('· high')
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

test('the same model ID keeps separate agent choices and forwards the Codex option ID', async ({ page }) => {
  await page.addInitScript(() => window.addEventListener('fixture:api-ready', () => {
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
  }))
  await page.goto(fixture)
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
  await chooseProvider(agent, 'claude')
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
    .toEqual({ '["codex","shared-model"]': 'native-max', '["claude","shared-model"]': 'max' })
})

test('a thinking level on the reasoning slider picks the provider, the model and the level in one click', async ({ page }, testInfo) => {
  await page.addInitScript(() => window.addEventListener('fixture:api-ready', () => {
    window.anvil.agents.models = async (agentId) => ({
      agentId, models: ['shared-model', 'other-model'], reasoningByModel: {
        'shared-model': { options: agentId === 'codex' ? [{ id: 'low', level: 'low' }, { id: 'native-max', level: 'max' }] : [{ id: 'fast', level: 'fast' }, { id: 'max', level: 'max' }] },
        'other-model': { options: [{ id: 'medium', level: 'medium' }, { id: 'high', level: 'high' }] }
      }
    })
  }))
  await page.goto(fixture)
  const composer = page.getByRole('form', { name: 'Start a task' })
  const agent = composer.getByRole('button', { name: /^(Choose a model|Model:)/ })
  let dialog = await browseProvider(agent, 'codex')
  await expect(await effortRow(dialog, 'Shared Model')).toHaveText(['low', 'max'])
  await expect(await effortRow(dialog, 'Other Model')).toHaveText(['medium', 'high'])
  await dialog.getByRole('navigation', { name: 'Providers' }).getByRole('button', { name: 'Claude', exact: true }).click()
  await expect(await effortRow(dialog, 'Shared Model')).toHaveText(['fast', 'max'])
  await page.screenshot({ path: testInfo.outputPath('model-row-levels.png') })
  await (await effortRow(dialog, 'Shared Model')).nth(1).click()
  await expect(dialog.getByRole('button', { name: 'Shared Model', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(composer.getByRole('button', { name: 'Model: Shared Model', exact: true })).toBeVisible()
  await expect(effortOf(agent)).toHaveText('· max')

  dialog = await browseProvider(agent, 'claude')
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
    .toMatchObject({ agentId: 'claude', model: 'other-model', reasoningEffort: 'medium' })
})

for (const agentId of ['codex', 'claude']) {
  test(`${agentId} submits the discovered effort immediately after delayed discovery`, async ({ page }) => {
    await page.addInitScript((agentId) => localStorage.setItem('fixture:preferences', JSON.stringify({ default: { composer: {
      agentId: '', modelsByAgent: { [agentId]: 'shared-model' },
      reasoningByAgentModel: { [JSON.stringify([agentId, 'shared-model'])]: 'removed' }
    }, lastProjectId: null } })), agentId)
    await page.addInitScript((agentId) => window.addEventListener('fixture:api-ready', () => {
      window.anvil.agents.models = async (requestedAgent) => {
        await new Promise<void>((resolve) => window.addEventListener('fixture:models-ready', () => resolve(), { once: true }))
        return { agentId: requestedAgent, models: ['shared-model'], reasoningByModel: {
          'shared-model': { options: [{ id: agentId === 'codex' ? 'native-max' : 'max', level: 'max' }] }
        } }
      }
    }), agentId)
    await page.goto(fixture)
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

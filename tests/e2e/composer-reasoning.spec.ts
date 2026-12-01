import { browseProvider, chooseMenuOption, chooseProvider, expectMenuOptions } from './composer-setup'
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
  await expect(page.getByRole('combobox', { name: 'Reasoning effort' })).toHaveText('high')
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
  const reasoning = composer.getByRole('combobox', { name: 'Reasoning effort' })
  await browseProvider(agent, 'opencode')
  await page.keyboard.press('Escape')
  await composer.getByRole('textbox').fill('Wait for model efforts')
  await expect(reasoning).toBeDisabled()
  await expect(reasoning).toHaveText('Loading efforts…')
  await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await composer.getByRole('textbox').press('Control+Enter')
  expect(await page.evaluate(async () => (await window.anvil.tasks.list()).filter((task) => task.id.startsWith('started-')))).toHaveLength(0)
  await chooseProvider(agent, 'codex')
  await expect(reasoning).toHaveText('high')
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:models-ready')))
  await expect(reasoning).toHaveText('high')
  await chooseProvider(agent, 'opencode')
  await expect(reasoning).toHaveText('high')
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
  const effort = composer.getByRole('combobox', { name: 'Reasoning effort' })
  const selectModel = async (): Promise<void> => {
    await composer.getByRole('button', { name: /^(Choose a model|Model:)/ }).click()
    await page.getByRole('dialog', { name: 'Choose model' }).getByRole('button', { name: 'Shared Model', exact: true }).click()
  }
  await chooseProvider(agent, 'codex')
  await selectModel()
  await expectMenuOptions(effort, ['low', 'max'])
  await expect(effort).toHaveText('max')
  await chooseProvider(agent, 'opencode')
  await selectModel()
  await expectMenuOptions(effort, ['fast', 'max'])
  await expect(effort).toHaveText('fast')
  await chooseMenuOption(effort, 'max')
  await chooseProvider(agent, 'codex')
  await expect(effort).toHaveText('max')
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

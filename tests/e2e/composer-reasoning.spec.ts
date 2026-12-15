import { chooseProvider } from './composer-setup'
import { expect, test } from '@playwright/test'

const fixture = '/tests/e2e/fixture/?reasoningModels'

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

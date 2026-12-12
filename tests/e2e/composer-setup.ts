import { expect, type Page } from '@playwright/test'

/** Exercise existing flows as a returning user with an explicit saved selection. */
export async function restoreComposerSelection(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (localStorage.getItem('fixture:preferences')) return
    localStorage.setItem('fixture:preferences', JSON.stringify({
      default: {
        composer: {
          agentId: 'codex',
          modelsByAgent: { codex: 'gpt-5', opencode: 'provider/model' },
          reasoningByAgentModel: {}
        },
        lastProjectId: null
      }
    }))
  })
}

/** Browse a provider without committing a model or dismissing the shared dialog. */
export async function browseProvider(trigger: import('@playwright/test').Locator, id: string) {
  await trigger.click()
  const dialog = trigger.page().getByRole('dialog', { name: 'Choose model', exact: true })
  await dialog.getByRole('navigation', { name: 'Providers' })
    .getByRole('button', { name: id === 'codex' ? 'Codex' : 'OpenCode', exact: true }).click()
  return dialog
}

/** Select the provider's remembered model, or explicitly choose its first listed model. */
export async function chooseProvider(trigger: import('@playwright/test').Locator, id: string, model?: string): Promise<void> {
  const dialog = await browseProvider(trigger, id)
  const models = dialog.getByRole('group', { name: 'Models', exact: true })
  if (model) await models.getByTitle(model, { exact: true }).click()
  else {
    const saved = models.locator('button[aria-pressed="true"]')
    await (await saved.count() ? saved : models.getByRole('button').first()).click()
  }
}

export async function chooseBranch(trigger: import('@playwright/test').Locator, name: string): Promise<void> {
  await trigger.click()
  await trigger.page().getByRole('dialog', { name: 'Choose local branch', exact: true })
    .getByRole('button', { name, exact: true }).click()
}

export async function chooseProject(trigger: import('@playwright/test').Locator, query: string, name: string): Promise<void> {
  await trigger.click()
  const dialog = trigger.page().getByRole('dialog', { name: 'Choose project', exact: true })
  await dialog.getByRole('searchbox', { name: 'Search projects', exact: true }).fill(query)
  await dialog.getByRole('button', { name, exact: true }).click()
}

export async function chooseMenuOption(trigger: import('@playwright/test').Locator, name: string): Promise<void> {
  await trigger.click()
  const label = await trigger.getAttribute('aria-label')
  await trigger.page().getByRole('listbox', { name: label ?? undefined, exact: true }).getByRole('option', { name, exact: true }).click()
}

export async function expectMenuOptions(trigger: import('@playwright/test').Locator, names: string[]): Promise<void> {
  await trigger.click()
  const label = await trigger.getAttribute('aria-label')
  const listbox = trigger.page().getByRole('listbox', { name: label ?? undefined, exact: true })
  await expect(listbox.getByRole('option')).toHaveCount(names.length)
  for (const [index, name] of names.entries()) await expect(listbox.getByRole('option').nth(index)).toHaveAccessibleName(name)
  await trigger.page().keyboard.press('Escape')
  await expect(listbox).toBeHidden()
}

/** The thinking level shown on a model picker's trigger, next to the model name. */
export function effortOf(trigger: import('@playwright/test').Locator): import('@playwright/test').Locator {
  return trigger.locator('[data-effort]')
}

/** The thinking levels on a model's row in the open picker; the selected model's row when no name is given. */
export function effortRow(dialog: import('@playwright/test').Locator, model?: string): import('@playwright/test').Locator {
  const rows = dialog.locator('[data-model-row]')
  const row = model ? rows.filter({ has: dialog.page().getByRole('button', { name: model, exact: true }) }) : rows.filter({ has: dialog.page().locator('button[aria-pressed="true"]') })
  return row.getByRole('radio')
}

/** Open the model picker, check the thinking levels on the selected model's row, then close it. */
export async function expectEfforts(trigger: import('@playwright/test').Locator, names: string[]): Promise<void> {
  await trigger.click()
  const dialog = trigger.page().getByRole('dialog', { name: 'Choose model', exact: true })
  const levels = effortRow(dialog)
  await expect(levels).toHaveCount(names.length)
  for (const [index, name] of names.entries()) await expect(levels.nth(index)).toHaveAccessibleName(name)
  await trigger.page().keyboard.press('Escape')
  await expect(dialog).toBeHidden()
}

/** Pick a thinking level in the model picker: on the selected model's row, or on another model's row to choose both at once. */
export async function chooseEffort(trigger: import('@playwright/test').Locator, name: string, model?: string): Promise<void> {
  await trigger.click()
  const dialog = trigger.page().getByRole('dialog', { name: 'Choose model', exact: true })
  await effortRow(dialog, model).filter({ hasText: name }).and(dialog.getByRole('radio', { name, exact: true })).click()
  await expect(dialog).toBeHidden()
}

import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixture/?design'

async function openDesign(page: Page) {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto(fixture)
  const home = page.frameLocator('iframe[title^="Home"]')
  await expect(home.getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await expect(page.frameLocator('iframe[title^="Pricing"]').getByRole('heading', { name: 'Fixture pricing' })).toBeVisible()
  return home
}

const tool = (page: Page, name: string) => page.getByRole('group', { name: 'Canvas tool' }).getByRole('button', { name, exact: true })
const lastSelection = (page: Page) => page.evaluate(() => (window.designTest.selections.at(-1) ?? []).map((entry) => `${entry.frameId} ${entry.selector}`))

test('design mode selects elements instead of running or navigating the mockup', async ({ page }) => {
  const home = await openDesign(page)
  const toolbar = page.getByRole('toolbar', { name: 'Canvas controls' })
  await expect(tool(page, 'design')).toHaveAttribute('aria-pressed', 'true')

  await home.locator('#link').click()
  await expect.poll(() => lastSelection(page)).toEqual(['home #link'])
  await expect(toolbar).toContainText('point · 1')
  await expect(home.getByRole('heading', { name: 'Fixture home' })).toBeVisible()

  await home.locator('#counter').click()
  await expect.poll(() => lastSelection(page)).toEqual(['home #counter'])
  await expect(home.locator('#counter')).toHaveText('Clicked 0')

  await home.locator('#send').click()
  await expect.poll(() => lastSelection(page)).toEqual(['home #send'])
  await expect(home.locator('#state')).toHaveText('idle')
  await expect(home.getByRole('heading', { name: 'Fixture home' })).toBeVisible()

  await home.locator('#email').click({ modifiers: ['Shift'] })
  await expect.poll(() => lastSelection(page)).toEqual(['home #send', 'home #email'])
  await expect(toolbar).toContainText('point · 2')
  await expect(home.locator('#email')).not.toBeFocused()

  await page.keyboard.press('Escape')
  await expect.poll(() => lastSelection(page)).toEqual(['home #signup'])
  await page.keyboard.press('Escape')
  await expect.poll(() => lastSelection(page)).toEqual(['home #app'])
  await page.keyboard.press('Escape')
  await expect.poll(() => lastSelection(page)).toEqual([])
  await expect(toolbar).not.toContainText('point')

  await page.frameLocator('iframe[title^="Pricing"]').locator('#back').click()
  await expect.poll(() => lastSelection(page)).toEqual(['pricing #back'])
  await expect(page.frameLocator('iframe[title^="Pricing"]').getByRole('heading', { name: 'Fixture pricing' })).toBeVisible()

  const frameLabel = page.locator('main button[aria-pressed]', { hasText: 'Home' })
  await expect(frameLabel).toHaveAttribute('aria-pressed', 'false')
  const box = (await page.locator('iframe[title^="Home"]').boundingBox())!
  await page.mouse.click(box.x + box.width - 6, box.y + box.height - 6)
  await expect(frameLabel).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => lastSelection(page)).toEqual([])
})

test('interact mode runs mockup scripts while links, forms and scripted navigation stay in the frame', async ({ page }) => {
  const home = await openDesign(page)
  await page.keyboard.press('i')
  await expect(tool(page, 'interact')).toHaveAttribute('aria-pressed', 'true')

  await home.locator('#counter').click()
  await expect(home.locator('#counter')).toHaveText('Clicked 1')

  await home.locator('#link').click()
  await home.locator('#external').click()
  await home.locator('#link').click({ button: 'middle' })
  await home.locator('#jump').click()
  await home.locator('#link').focus()
  await page.keyboard.press('Enter')
  await home.locator('#send').click()
  await expect(home.locator('#state')).toHaveText('submitted 1')

  const opened = await home.locator('body').evaluate(() => {
    const popup = window.open('pricing.html')
    ;(document.getElementById('signup') as HTMLFormElement).submit()
    return popup
  })
  expect(opened).toBeNull()
  await page.waitForTimeout(300)
  await expect(home.locator('#counter')).toHaveText('Clicked 1')
  await expect(home.locator('#state')).toHaveText('submitted 1')
  expect(await page.evaluate(() => window.designTest.selections.length)).toBe(0)

  await home.locator('body').evaluate(() => { location.href = 'pricing.html' }).catch(() => {})
  await expect(home.locator('#counter')).toHaveText('Clicked 0')
  await expect(home.getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await home.locator('#counter').click()
  await expect(home.locator('#counter')).toHaveText('Clicked 1')

  await home.locator('#email').fill('vivid')
  await expect(tool(page, 'interact')).toHaveAttribute('aria-pressed', 'true')
  await home.locator('#counter').focus()
  await page.keyboard.press('v')
  await expect(tool(page, 'design')).toHaveAttribute('aria-pressed', 'true')
  await home.locator('#counter').click()
  await expect(home.locator('#counter')).toHaveText('Clicked 1')
  await tool(page, 'interact').click()
  await home.locator('#counter').click()
  await expect(home.locator('#counter')).toHaveText('Clicked 2')
})

test('a frame whose document was replaced reloads with its html, mode and selection', async ({ page }) => {
  const home = await openDesign(page)
  await home.locator('#counter').click()
  await expect.poll(() => lastSelection(page)).toEqual(['home #counter'])

  const frame = await (await page.locator('iframe[title^="Home"]').elementHandle())!.contentFrame()
  await frame!.goto('/design-files/fixture/design-1/missing.html').catch(() => {})

  await expect(home.getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await expect(page.getByRole('toolbar', { name: 'Canvas controls' })).toContainText('point · 1')
  await home.locator('#send').click()
  await expect.poll(() => lastSelection(page)).toEqual(['home #send'])
  await expect(home.locator('#state')).toHaveText('idle')
})

test('frames only pan the canvas with a middle-button or space drag', async ({ page }) => {
  await openDesign(page)
  const iframe = page.locator('iframe[title^="Home"]')
  const origin = async () => {
    const box = (await iframe.boundingBox())!
    return { x: Math.round(box.x), y: Math.round(box.y) }
  }
  const drag = async (button: 'left' | 'middle') => {
    const box = (await iframe.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down({ button })
    await page.mouse.move(x + 20, y + 10, { steps: 4 })
    await page.mouse.move(x + 60, y + 30, { steps: 4 })
    await page.mouse.up({ button })
  }

  const start = await origin()
  await drag('left')
  expect(await origin()).toEqual(start)

  await drag('middle')
  await expect.poll(origin).toEqual({ x: start.x + 60, y: start.y + 30 })

  await page.keyboard.down('Space')
  await drag('left')
  await page.keyboard.up('Space')
  await expect.poll(origin).toEqual({ x: start.x + 120, y: start.y + 60 })
  await drag('left')
  expect(await origin()).toEqual({ x: start.x + 120, y: start.y + 60 })

  await page.keyboard.press('i')
  await drag('middle')
  await expect.poll(origin).toEqual({ x: start.x + 180, y: start.y + 90 })
})

type Point = { x: number; y: number }
const label = (page: Page, name: string) => page.locator('main button[aria-pressed]', { hasText: name })
const frameCalls = (page: Page) => page.evaluate(() => window.designTest.frameCalls)
const frameRect = async (page: Page, name: string) => {
  const box = (await page.locator(`iframe[title^="${name} at"]`).boundingBox())!
  return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
}
const centre = async (page: Page, selector: ReturnType<Page['locator']>): Promise<Point> => {
  const box = (await selector.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
async function dragBy(page: Page, from: Point, deltaX: number, deltaY: number, during?: () => Promise<void>) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + deltaX / 2, from.y + deltaY / 2, { steps: 4 })
  await page.mouse.move(from.x + deltaX, from.y + deltaY, { steps: 4 })
  await during?.()
  await page.mouse.up()
}

const near = (value: number) => ({ asymmetricMatch: (actual: unknown) => typeof actual === 'number' && Math.abs(actual - value) <= 1 })
const canvasRect = async (page: Page, name: string, origin: Point, zoom: number) => {
  const box = (await page.locator(`iframe[title^="${name} at"]`).boundingBox())!
  return { x: Math.round((box.x - origin.x) / zoom), y: Math.round((box.y - origin.y) / zoom) }
}

test('frames move by their label, their empty body and the arrow keys with one commit per gesture', async ({ page }) => {
  await openDesign(page)
  const origin = (await page.locator('iframe[title^="Home"]').boundingBox())!
  const zoom = origin.width / 400
  const home = () => canvasRect(page, 'Home', origin, zoom)

  await dragBy(page, await centre(page, label(page, 'Home')), 50 * zoom, 100 * zoom, async () => {
    await page.evaluate(() => window.designTest.reload())
    await page.waitForTimeout(100)
    expect(await home()).toEqual({ x: near(50), y: near(100) })
    expect(await frameCalls(page)).toEqual([])
  })
  await expect(label(page, 'Home')).toHaveAttribute('aria-pressed', 'true')
  expect(await frameCalls(page)).toEqual([{ type: 'update', frameId: 'home', patch: { x: near(50), y: near(100) } }])
  const moved = (await frameCalls(page))[0].patch!
  expect(await canvasRect(page, 'Pricing', origin, zoom)).toEqual({ x: 480, y: 0 })

  await page.keyboard.down('Shift')
  await dragBy(page, await centre(page, label(page, 'Home')), 12 * zoom, 130 * zoom)
  await page.keyboard.up('Shift')
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'home', patch: { x: moved.x, y: near(230) } })

  const box = (await page.locator('iframe[title^="Home"]').boundingBox())!
  await dragBy(page, { x: box.x + box.width - 6, y: box.y + box.height - 6 }, 20 * zoom, 30 * zoom)
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'home', patch: { x: near(70), y: near(260) } })
  const dropped = (await frameCalls(page)).at(-1)!.patch!
  expect((await frameCalls(page)).length).toBe(3)

  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'home', patch: { x: dropped.x! + 2, y: dropped.y! + 10 } })
  expect((await frameCalls(page)).length).toBe(4)

  await page.evaluate(() => window.designTest.reload())
  await page.waitForTimeout(100)
  expect(await home()).toEqual({ x: dropped.x! + 2, y: dropped.y! + 10 })
})

test('moving frames snap to other frames with guides unless a modifier is held', async ({ page }) => {
  await openDesign(page)
  const zoom = (await page.locator('iframe[title^="Home"]').boundingBox())!.width / 400

  await dragBy(page, await centre(page, label(page, 'Home')), 475 * zoom, 400 * zoom, async () => {
    await expect(page.locator('[data-snap-guide="x"]')).toHaveCount(1)
  })
  await expect(page.locator('[data-snap-guide]')).toHaveCount(0)
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'home', patch: { x: 480, y: near(400) } })

  await page.keyboard.down('Control')
  await dragBy(page, await centre(page, label(page, 'Home')), -5 * zoom, 0, async () => {
    await expect(page.locator('[data-snap-guide]')).toHaveCount(0)
  })
  await page.keyboard.up('Control')
  await expect.poll(async () => (await frameCalls(page)).at(-1)!.patch!.x).toBeLessThan(479)
})

test('a selected frame resizes from its handles with a live readout and a minimum size', async ({ page }) => {
  await openDesign(page)
  await expect(page.locator('[data-resize-handle]')).toHaveCount(0)
  await label(page, 'Home').click()
  await expect(page.locator('[data-resize-handle]')).toHaveCount(8)
  const start = await frameRect(page, 'Home')
  const zoom = start.width / 400

  await dragBy(page, await centre(page, page.locator('[data-resize-handle="se"]')), -100 * zoom, -50 * zoom, async () => {
    await expect(label(page, 'Home')).toContainText('300×270')
    await expect.poll(() => page.frameLocator('iframe[title^="Home"]').locator('body').evaluate(() => window.innerWidth)).toBe(300)
  })
  expect(await frameCalls(page)).toEqual([{ type: 'update', frameId: 'home', patch: { x: 0, y: 0, width: 300, height: 270 } }])
  expect(await frameRect(page, 'Home')).toMatchObject({ x: start.x, y: start.y })

  await dragBy(page, await centre(page, page.locator('[data-resize-handle="nw"]')), 500 * zoom, 30 * zoom)
  await expect(label(page, 'Home')).toContainText('64×240')
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'home', patch: { x: 236, y: 30, width: 64, height: 240 } })
})

test('a frame renames inline from its label and the layer tree follows', async ({ page }) => {
  await openDesign(page)
  await label(page, 'Home').dblclick()
  const field = page.getByRole('textbox', { name: 'Rename Home' })
  await field.fill('Landing')
  await field.press('Escape')
  await expect(label(page, 'Home')).toBeVisible()
  expect(await frameCalls(page)).toEqual([])

  await label(page, 'Home').dblclick()
  await field.fill('Landing')
  await field.press('Enter')
  await expect(label(page, 'Landing')).toBeVisible()
  await expect(page.locator('aside').getByRole('button', { name: 'Landing', exact: true })).toBeVisible()
  expect(await frameCalls(page)).toEqual([{ type: 'update', frameId: 'home', patch: { name: 'Landing' } }])
})

test('frames duplicate with the shortcut or an alt-drag and delete after a confirmation', async ({ page }) => {
  await openDesign(page)
  await label(page, 'Pricing').click()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(page.locator('main iframe')).toHaveCount(3)
  await expect(label(page, 'Pricing copy')).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('Delete')
  const dialog = page.getByRole('dialog', { name: 'Delete frame' })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('main iframe')).toHaveCount(3)
  await page.keyboard.press('Backspace')
  await dialog.getByRole('button', { name: 'Delete frame' }).click()
  await expect(page.locator('main iframe')).toHaveCount(2)
  expect((await frameCalls(page)).map((call) => call.type)).toEqual(['duplicate', 'delete'])

  await page.getByRole('button', { name: 'fit', exact: true }).click()
  const home = await frameRect(page, 'Home')
  const zoom = home.width / 400
  await page.keyboard.down('Alt')
  await dragBy(page, await centre(page, label(page, 'Home')), 50 * zoom, 400 * zoom, async () => {
    await expect(page.locator('[data-frame-copy]')).toHaveCount(1)
  })
  await page.keyboard.up('Alt')
  await expect(label(page, 'Home copy')).toHaveAttribute('aria-pressed', 'true')
  expect(await frameRect(page, 'Home')).toEqual(home)
  const calls = await frameCalls(page)
  expect(calls.slice(2).map((call) => call.type)).toEqual(['duplicate', 'update'])
  expect(calls.at(-1)!.patch).toEqual({ x: near(50), y: near(400) })
})

test('elements the agent is editing get an ascii overlay instead of a placeholder frame', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=working')
  const working = page.locator('[data-element-working]')
  await expect(working).toHaveCount(1)
  await expect(working).toContainText('Claude is editing')
  await expect(page.getByRole('status', { name: /is starting a frame/ })).toHaveCount(0)
  const frame = await frameRect(page, 'Pricing')
  const box = (await working.boundingBox())!
  const scale = frame.width / 400
  expect(box.x - frame.x).toBeCloseTo(40 * scale, 0)
  expect(box.width).toBeCloseTo(200 * scale, 0)
  await expect.poll(() => working.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    return new Set(Array.from({ length: data.length / 4 }, (_, index) => data[index * 4] << 16 | data[index * 4 + 1] << 8 | data[index * 4 + 2])).size
  })).toBeGreaterThan(1)
})

test('locked frames move but do not resize or rename and streaming frames stay put', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=restricted')
  await expect(page.frameLocator('iframe[title^="Baseline"]').getByRole('heading', { name: 'Fixture baseline' })).toBeVisible()

  await label(page, 'Baseline').click()
  await expect(label(page, 'Baseline')).toHaveAttribute('aria-pressed', 'true')
  await expect(label(page, 'Baseline')).toContainText('locked')
  await expect(page.locator('[data-resize-handle]')).toHaveCount(0)
  await label(page, 'Baseline').dblclick()
  await expect(page.getByRole('textbox', { name: /^Rename/ })).toHaveCount(0)
  const baseline = await frameRect(page, 'Baseline')
  await dragBy(page, await centre(page, label(page, 'Baseline')), 50, 20)
  await expect.poll(async () => (await frameRect(page, 'Baseline')).x).toBeGreaterThan(baseline.x + 45)

  const pricing = await frameRect(page, 'Pricing')
  await dragBy(page, await centre(page, label(page, 'Pricing')), 50, 20)
  await expect(label(page, 'Pricing')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-resize-handle]')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ControlOrMeta+d')
  await page.waitForTimeout(400)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await frameRect(page, 'Pricing')).toEqual(pricing)
  expect((await frameCalls(page)).map((call) => call.frameId)).toEqual(['baseline'])
})

async function openEditor(page: Page) {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=editing')
  const editor = page.frameLocator('iframe[title^="Editor"]')
  await expect(editor.getByRole('heading', { name: 'Editable title' })).toBeVisible()
  await expect(page.frameLocator('iframe[title^="Baseline"]').getByRole('heading', { name: 'Fixture baseline' })).toBeVisible()
  return editor
}
const textEdits = (page: Page) => page.evaluate(() => window.designTest.edits.map((edit) => edit.operations[0]))
const frameSource = (page: Page, frameId: string) => page.evaluate((id) => window.designTest.sources[id], frameId)
const heard = (editor: Awaited<ReturnType<typeof openEditor>>) => editor.locator('body').evaluate(() => (window as unknown as { heard: string[] }).heard)

test('double-clicking a heading edits its text in place and saves only that text', async ({ page }) => {
  const editor = await openEditor(page)
  const before = await frameSource(page, 'editor')
  const title = editor.locator('#title')

  await title.dblclick()
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Vivid pricing')
  await page.keyboard.press('Delete')
  await page.keyboard.press('ArrowLeft')
  await expect(title).toHaveText('Vivid pricing')
  await expect(tool(page, 'design')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await heard(editor)).toEqual([])
  expect(await textEdits(page)).toEqual([])

  await editor.locator('#notes').click()
  await expect(title).not.toHaveAttribute('contenteditable')
  await expect.poll(() => textEdits(page)).toEqual([{ type: 'setText', target: expect.stringMatching(/^\d+$/), text: 'Vivid pricing' }])
  await expect.poll(() => frameSource(page, 'editor')).toBe(before.replace('Editable title', 'Vivid pricing'))
  await expect(title).toHaveText('Vivid pricing')
  await expect.poll(() => lastSelection(page)).toEqual(['editor #notes'])
  await expect(page.getByRole('alert')).toHaveCount(0)

  await page.keyboard.press('Enter')
  const notes = editor.locator('#notes')
  await expect(notes).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Line two')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(notes).not.toHaveAttribute('contenteditable')
  await expect.poll(async () => (await textEdits(page)).at(-1)).toMatchObject({ type: 'setText', text: 'Line one\nLine two' })
  await expect.poll(() => frameSource(page, 'editor')).toContain('<pre id="notes">Line one\nLine two</pre>')
})

test('escape cancels a text edit and a stale frame reloads with an error', async ({ page }) => {
  const editor = await openEditor(page)
  const title = editor.locator('#title')

  await title.dblclick()
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.type('scrapped ')
  await page.keyboard.press('Escape')
  await expect(title).not.toHaveAttribute('contenteditable')
  await expect(title).toHaveText('Editable title')
  await page.waitForTimeout(200)
  expect(await textEdits(page)).toEqual([])
  expect(await lastSelection(page)).toEqual(['editor #title'])

  await title.dblclick()
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.type('Late ')
  await page.evaluate(() => { window.designTest.sources.editor = window.designTest.sources.editor.replace('Line one', 'Line 1') })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Frame changed since it was loaded')
  await expect(editor.locator('#notes')).toHaveText('Line 1')
  await expect(title).toHaveText('Editable title')
  expect(await frameSource(page, 'editor')).toContain('<h1 id="title">Editable title</h1>')

  await title.dblclick({ position: { x: 2, y: 10 } })
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.type('Fresh ')
  await page.keyboard.press('Enter')
  await expect.poll(() => frameSource(page, 'editor')).toContain('<h1 id="title">Fresh Editable title</h1>')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('component instances select as one element and edit their slot text, and mixed content edits one text node', async ({ page }) => {
  const editor = await openEditor(page)
  const before = await frameSource(page, 'editor')

  await editor.locator('.btn-label').click()
  await expect.poll(() => lastSelection(page)).toEqual(['editor #cta'])
  await expect(page.locator('[data-element-selection="button"]')).toBeVisible()
  await expect(page.locator('[data-element-selection][data-locked]')).toHaveCount(0)

  await editor.locator('.btn-label').dblclick()
  await expect(editor.locator('anvil-edit')).toHaveText('Buy now')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Buy later')
  await page.keyboard.press('Enter')
  await expect(editor.locator('anvil-edit')).toHaveCount(0)
  await expect.poll(() => textEdits(page)).toEqual([{ type: 'setText', target: expect.stringMatching(/^\d+$/), text: 'Buy later' }])
  const slotted = before.replace('Buy now', 'Buy later')
  await expect.poll(() => frameSource(page, 'editor')).toBe(slotted)
  await expect(editor.locator('#cta')).toHaveText('Buy later')

  await editor.locator('#mixed').dblclick({ position: { x: 12, y: 8 } })
  await expect(editor.locator('#mixed > anvil-edit')).toHaveText('Plain start ')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Intro')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await textEdits(page)).at(-1)).toMatchObject({ type: 'setText', text: 'Intro', child: 0 })
  await expect.poll(() => frameSource(page, 'editor')).toBe(slotted.replace('Plain start', 'Intro'))
  await expect(editor.locator('#mixed')).toHaveText('Intro bold plain end')

  await editor.locator('#strong').dblclick()
  await expect(editor.locator('#strong')).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.press('Escape')
  await expect.poll(() => lastSelection(page)).toEqual(['editor #strong'])
})

test('elements of a locked frame select with a locked style and never enter text editing', async ({ page }) => {
  await openEditor(page)
  const baseline = page.frameLocator('iframe[title^="Baseline"]')

  await baseline.locator('#title').dblclick()
  await expect.poll(() => lastSelection(page)).toEqual(['baseline #title'])
  const locked = page.locator('[data-element-selection="h1"][data-locked]')
  await expect(locked).toBeVisible()
  await expect(locked.locator('span')).toHaveAttribute('title', /locked baseline/)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  await expect(baseline.locator('[contenteditable]')).toHaveCount(0)
  await expect(baseline.locator('#title')).toHaveText('Fixture baseline')
  expect(await textEdits(page)).toEqual([])
})

test('layer tree picks select the same element as the canvas with its real box', async ({ page }) => {
  const editor = await openEditor(page)
  const tree = page.locator('aside')
  await tree.getByRole('button', { name: 'Expand Editor' }).click()
  await tree.getByRole('button', { name: 'Expand p#mixed' }).click()
  await tree.getByRole('button', { name: /^strong#strong/ }).click()
  await expect.poll(() => lastSelection(page)).toEqual(['editor #strong'])
  const overlay = page.locator('[data-element-selection="strong"]')
  await expect(overlay).toBeVisible()
  const box = (await overlay.boundingBox())!
  const element = (await editor.locator('#strong').boundingBox())!
  expect(Math.abs(box.x - element.x)).toBeLessThanOrEqual(1)
  expect(box.width).toBeGreaterThan(10)

  await editor.locator('#strong').click()
  await expect(tree.getByRole('button', { name: /^strong#strong/ }).locator('..')).toHaveClass(/text-accent/)
})

async function openLayout(page: Page) {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=layout')
  const layout = page.frameLocator('iframe[title^="Layout"]')
  await expect(layout.locator('#one')).toBeVisible()
  await expect(layout.locator('#cta')).toHaveText('Buy now')
  const zoom = (await page.locator('iframe[title^="Layout"]').boundingBox())!.width / 400
  return { layout, zoom }
}
type Layout = Awaited<ReturnType<typeof openLayout>>['layout']
const operations = (page: Page) => page.evaluate(() => window.designTest.edits.map((edit) => edit.operations))
const ids = (layout: Layout, selector: string) => layout.locator(selector).evaluateAll((elements) => elements.map((element) => element.id))
const id = expect.stringMatching(/^\d+$/)
async function dragTo(page: Page, from: Point, to: Point, during?: () => Promise<void>) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 })
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await during?.()
  await page.mouse.up()
}
const within = async (locator: ReturnType<Page['locator']>, x: number, y: number): Promise<Point> => {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

test('flex children reorder by dragging with a ghost and an insertion line and stay selected', async ({ page }) => {
  const { layout } = await openLayout(page)
  const before = await frameSource(page, 'layout')

  await page.mouse.move(...Object.values(await within(layout.locator('#one'), 0.5, 0.5)) as [number, number])
  await page.mouse.down()
  const start = await within(layout.locator('#one'), 0.5, 0.5)
  await page.mouse.move(start.x + 2, start.y + 1)
  await expect(layout.locator('anvil-ghost')).toHaveCount(0)
  await page.mouse.up()
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])
  expect(await operations(page)).toEqual([])

  await dragTo(page, start, await within(layout.locator('#two'), 0.8, 0.5), async () => {
    await expect(layout.locator('anvil-ghost')).toHaveText('One')
    await expect(layout.locator('anvil-drop')).toHaveAttribute('data-anvil-drop', 'after')
    const line = (await layout.locator('anvil-drop').boundingBox())!
    expect(line.height).toBeGreaterThan(line.width * 4)
    await expect(page.locator('[data-element-drag="reorder"]')).toHaveCount(1)
  })
  await expect(layout.locator('anvil-ghost, anvil-drop')).toHaveCount(0)
  await expect.poll(() => operations(page)).toEqual([[{ type: 'move', target: id, reference: id, position: 'after' }]])
  await expect.poll(() => frameSource(page, 'layout')).toBe(before.replace('<div id="one">One</div>\n    <div id="two">Two</div>', '<div id="two">Two</div>\n    <div id="one">One</div>'))
  expect(await ids(layout, '#row > div')).toEqual(['two', 'one'])
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])
  await expect(page.locator('[data-element-selection="div"]')).toHaveCount(1)
  await expect(page.getByRole('alert')).toHaveCount(0)

  await dragTo(page, await within(layout.locator('#one'), 0.5, 0.5), await within(layout.locator('#two'), 0.2, 0.5))
  await expect.poll(() => frameSource(page, 'layout')).toBe(before)
  expect(await ids(layout, '#row > div')).toEqual(['one', 'two'])
})

test('an element reparents into another container and multi-selected siblings move together', async ({ page }) => {
  const { layout } = await openLayout(page)

  await dragTo(page, await within(layout.locator('#two'), 0.5, 0.5), await within(layout.locator('#three'), 0.5, 0.9), async () => {
    await expect(layout.locator('anvil-drop')).toHaveAttribute('data-anvil-drop', 'after')
    const line = (await layout.locator('anvil-drop').boundingBox())!
    expect(line.width).toBeGreaterThan(line.height * 4)
  })
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="three">Three</div>\n    <div id="two">Two</div>\n  </div>')
  expect(await ids(layout, '#stack > div')).toEqual(['three', 'two'])
  expect(await ids(layout, '#row > div')).toEqual(['one'])
  await expect.poll(() => lastSelection(page)).toEqual(['layout #two'])

  await layout.locator('#three').click()
  await layout.locator('#two').click({ modifiers: ['Shift'] })
  await expect.poll(() => lastSelection(page)).toEqual(['layout #three', 'layout #two'])
  await dragTo(page, await within(layout.locator('#three'), 0.5, 0.5), await within(layout.locator('#one'), 0.2, 0.5))
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([
    { type: 'move', target: id, reference: id, position: 'before' },
    { type: 'move', target: id, reference: id, position: 'after' }
  ])
  await expect.poll(() => ids(layout, '#row > div')).toEqual(['three', 'two', 'one'])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="row">\n    <div id="three">Three</div>\n    <div id="two">Two</div>\n    <div id="one">One</div>\n  </div>\n  <div id="stack">\n  </div>')
  await expect.poll(() => lastSelection(page)).toEqual(['layout #three', 'layout #two'])

  await dragTo(page, await within(layout.locator('#g3'), 0.5, 0.5), await within(layout.locator('#g2'), 0.2, 0.5), async () => {
    await expect(layout.locator('anvil-drop')).toHaveAttribute('data-anvil-drop', 'before')
    const line = (await layout.locator('anvil-drop').boundingBox())!
    expect(line.height).toBeGreaterThan(line.width * 4)
  })
  await expect.poll(() => ids(layout, '#grid > div')).toEqual(['g1', 'g3', 'g2'])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="g1">G1</div>\n    <div id="g3">G3</div>\n    <div id="g2">G2</div>')

  await dragTo(page, await within(layout.locator('#one'), 0.5, 0.5), await within(layout.locator('#stack'), 0.5, 0.5), async () => {
    await expect(layout.locator('anvil-drop')).toHaveAttribute('data-anvil-drop', 'inside')
  })
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([{ type: 'move', target: id, reference: id, position: 'inside' }])
  await expect.poll(() => ids(layout, '#stack > div')).toEqual(['one'])
})

test('a drop into a component instance is refused and escape cancels a drag', async ({ page }) => {
  const { layout } = await openLayout(page)
  const before = await frameSource(page, 'layout')

  await dragTo(page, await within(layout.locator('#one'), 0.5, 0.5), await within(layout.locator('#cta'), 0.5, 0.5), async () => {
    await expect(layout.locator('anvil-drop')).toHaveAttribute('data-anvil-drop', 'refused')
  })
  await expect(layout.locator('anvil-ghost, anvil-drop')).toHaveCount(0)

  await dragTo(page, await within(layout.locator('#one'), 0.5, 0.5), await within(layout.locator('#two'), 0.8, 0.5), async () => {
    await expect(layout.locator('anvil-ghost')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(layout.locator('anvil-ghost')).toHaveCount(0)
  })
  await page.waitForTimeout(200)
  expect(await operations(page)).toEqual([])
  expect(await frameSource(page, 'layout')).toBe(before)
  expect(await ids(layout, '#row > div')).toEqual(['one', 'two'])
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])
})

test('absolute elements move by their authored sides and alt-drag or arrow keys write a translate offset', async ({ page }) => {
  const { layout, zoom } = await openLayout(page)

  await dragBy(page, await within(layout.locator('#pin'), 0.5, 0.5), 30 * zoom, 20 * zoom, async () => {
    await expect(page.locator('[data-element-drag="position"]')).toHaveCount(1)
    await expect(layout.locator('anvil-ghost')).toHaveCount(0)
  })
  await expect.poll(() => operations(page)).toEqual([[{ type: 'setStyle', target: id, styles: { left: '50px', top: '30px' } }]])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="pin" style="left: 50px; top: 30px">Pin</div>')
  await expect.poll(() => lastSelection(page)).toEqual(['layout #pin'])

  await dragBy(page, await within(layout.locator('#corner'), 0.5, 0.5), -10 * zoom, -5 * zoom)
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([{ type: 'setStyle', target: id, styles: { right: '20px', bottom: '15px' } }])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="corner" style="right: 20px; bottom: 15px">Corner</div>')

  await page.keyboard.down('Alt')
  await dragBy(page, await within(layout.locator('#one'), 0.5, 0.5), 12 * zoom, 6 * zoom)
  await page.keyboard.up('Alt')
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([{ type: 'setStyle', target: id, styles: { translate: '12px 6px' } }])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="translate: 12px 6px">One</div>')
  expect(await ids(layout, '#row > div')).toEqual(['one', 'two'])

  const count = (await operations(page)).length
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="translate: 14px 16px">One</div>')
  expect((await operations(page)).length).toBe(count + 1)
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])

  await page.locator('[data-reset-offset]').click()
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one">One</div>')
  await expect(page.locator('[data-reset-offset]')).toHaveCount(0)
  expect(await frameCalls(page)).toEqual([])
})

test('a selected element resizes from its handles with a readout, an aspect lock and a reset to auto', async ({ page }) => {
  const { layout, zoom } = await openLayout(page)
  await expect(page.locator('[data-element-handle]')).toHaveCount(0)
  await layout.locator('#pin').click()
  await expect(page.locator('[data-element-handle="se"]')).toHaveCount(1)

  await dragBy(page, await centre(page, page.locator('[data-element-handle="se"]')), 20 * zoom, 10 * zoom, async () => {
    await expect(page.locator('[data-element-size]')).toHaveText('80 × 40')
  })
  await expect(page.locator('[data-element-size]')).toHaveCount(0)
  await expect.poll(() => operations(page)).toEqual([[{ type: 'setStyle', target: id, styles: { width: '80px', height: '40px' } }]])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="pin" style="width: 80px; height: 40px">Pin</div>')
  await expect.poll(() => lastSelection(page)).toEqual(['layout #pin'])

  await page.keyboard.down('Shift')
  await dragBy(page, await centre(page, page.locator('[data-element-handle="e"]')), 40 * zoom, 0)
  await page.keyboard.up('Shift')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="pin" style="width: 120px; height: 60px">Pin</div>')

  await dragBy(page, await centre(page, page.locator('[data-element-handle="w"]')), 20 * zoom, 0)
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([{ type: 'setStyle', target: id, styles: { width: '100px', left: '40px' } }])

  await page.locator('[data-element-handle="s"]').dblclick()
  await expect.poll(async () => (await operations(page)).at(-1)).toEqual([{ type: 'setStyle', target: id, styles: { height: null } }])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="pin" style="width: 100px; left: 40px">Pin</div>')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('delete and duplicate act on the selected elements before the frame', async ({ page }) => {
  const { layout } = await openLayout(page)
  const before = await frameSource(page, 'layout')

  await layout.locator('#one').click()
  await page.keyboard.press('ControlOrMeta+d')
  await expect.poll(() => operations(page)).toEqual([[{ type: 'duplicate', target: id }]])
  await expect.poll(() => frameSource(page, 'layout')).toBe(before.replace('<div id="one">One</div>', '<div id="one">One</div>\n    <div id="one">One</div>'))
  await expect(layout.locator('#row > div')).toHaveCount(3)
  await expect(page.locator('[data-element-selection="div"]')).toHaveCount(1)
  const copy = (await layout.locator('#row > div').nth(1).boundingBox())!
  await expect.poll(async () => Math.round((await page.locator('[data-element-selection="div"]').boundingBox())!.x)).toBe(Math.round(copy.x))

  await page.keyboard.press('Delete')
  await expect.poll(() => frameSource(page, 'layout')).toBe(before)
  await expect(layout.locator('#row > div')).toHaveCount(2)
  await expect.poll(() => lastSelection(page)).toEqual([])

  await layout.locator('#three').click()
  await page.keyboard.press('Backspace')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="stack">\n  </div>')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await frameCalls(page)).toEqual([])
  await expect(page.locator('main iframe')).toHaveCount(2)
})

test('elements never drag in interact mode, during a text edit or on a locked frame', async ({ page }) => {
  const { layout } = await openLayout(page)

  await page.keyboard.press('i')
  await dragTo(page, await within(layout.locator('#one'), 0.5, 0.5), await within(layout.locator('#two'), 0.8, 0.5), async () => {
    await expect(layout.locator('anvil-ghost')).toHaveCount(0)
  })
  await page.keyboard.press('v')

  await layout.locator('#one').dblclick()
  await expect(layout.locator('#one')).toHaveAttribute('contenteditable', 'plaintext-only')
  await expect(page.locator('[data-element-handle]')).toHaveCount(0)
  await dragTo(page, await within(layout.locator('#one'), 0.3, 0.5), await within(layout.locator('#one'), 0.7, 0.5), async () => {
    await expect(layout.locator('anvil-ghost')).toHaveCount(0)
  })
  await page.keyboard.press('Escape')

  const baseline = page.frameLocator('iframe[title^="Baseline"]')
  await baseline.locator('#title').click()
  await expect(page.locator('[data-element-selection][data-locked]')).toBeVisible()
  await expect(page.locator('[data-element-handle]')).toHaveCount(0)
  const title = await within(baseline.locator('#title'), 0.2, 0.5)
  await dragTo(page, title, { x: title.x + 40, y: title.y }, async () => {
    await expect(baseline.locator('anvil-ghost')).toHaveCount(0)
  })
  await page.keyboard.press('Delete')
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(450)
  expect(await operations(page)).toEqual([])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

const historyButton = (page: Page, name: 'undo' | 'redo') => page.getByRole('toolbar', { name: 'Canvas controls' }).getByRole('button', { name, exact: true })
const steps = (page: Page) => page.evaluate(() => window.designTest.steps)

test('a text edit undoes and redoes from the keyboard and the toolbar', async ({ page }) => {
  const editor = await openEditor(page)
  const before = await frameSource(page, 'editor')
  const after = before.replace('Editable title', 'Vivid pricing')
  const title = editor.locator('#title')
  await expect(historyButton(page, 'undo')).toBeDisabled()
  await expect(historyButton(page, 'redo')).toBeDisabled()

  await title.dblclick()
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Draft')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(title).toHaveAttribute('contenteditable', 'plaintext-only')
  expect(await steps(page)).toEqual([])
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Vivid pricing')
  await editor.locator('#notes').click()
  await expect.poll(() => frameSource(page, 'editor')).toBe(after)
  await expect(historyButton(page, 'undo')).toBeEnabled()
  await expect(historyButton(page, 'redo')).toBeDisabled()

  await page.keyboard.press('ControlOrMeta+z')
  await expect(title).toHaveText('Editable title')
  expect(await frameSource(page, 'editor')).toBe(before)
  await expect(historyButton(page, 'undo')).toBeDisabled()
  await expect(historyButton(page, 'redo')).toBeEnabled()
  await expect.poll(() => lastSelection(page)).toEqual(['editor #title'])

  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(title).toHaveText('Vivid pricing')
  expect(await frameSource(page, 'editor')).toBe(after)
  await expect(historyButton(page, 'redo')).toBeDisabled()

  await historyButton(page, 'undo').click()
  await expect(title).toHaveText('Editable title')
  await historyButton(page, 'redo').click()
  await expect(title).toHaveText('Vivid pricing')
  await historyButton(page, 'undo').click()
  await expect(title).toHaveText('Editable title')
  await page.keyboard.press('Control+y')
  await expect(title).toHaveText('Vivid pricing')
  expect(await frameSource(page, 'editor')).toBe(after)
  expect(await steps(page)).toEqual(['undo', 'redo', 'undo', 'redo', 'undo', 'redo'])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('frame moves, duplicates and element nudges undo in order with pending nudges saved first', async ({ page }) => {
  const { layout } = await openLayout(page)
  const origin = await frameRect(page, 'Layout')

  await label(page, 'Layout').click()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => frameRect(page, 'Layout')).toEqual(origin)
  expect(await frameCalls(page)).toEqual([{ type: 'update', frameId: 'layout', patch: { x: 10, y: 10 } }])
  await expect(label(page, 'Layout')).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('ControlOrMeta+d')
  await expect(page.locator('iframe[title^="Layout copy"]')).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('iframe[title^="Layout copy"]')).toHaveCount(0)
  await historyButton(page, 'redo').click()
  await expect(page.locator('iframe[title^="Layout copy"]')).toHaveCount(1)
  await historyButton(page, 'undo').click()
  await expect(page.locator('iframe[title^="Layout copy"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'fit', exact: true }).click()

  await layout.locator('#one').click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => steps(page)).toHaveLength(5)
  expect(await frameSource(page, 'layout')).toContain('<div id="one">One</div>')
  expect(await operations(page)).toEqual([[{ type: 'setStyle', target: id, styles: { translate: '2px 0px' } }]])
  expect(await page.evaluate(() => window.designTest.edits[0].coalesce)).toBe(true)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="translate: 2px 0px">One</div>')
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the properties panel edits styles with tokens, stepping, a reset and one undo entry per commit', async ({ page }) => {
  const { layout } = await openLayout(page)
  const panel = page.getByRole('region', { name: 'Properties' })
  await expect(panel).toHaveCount(0)

  await layout.locator('#one').click()
  const padding = panel.getByLabel('Padding', { exact: true })
  await expect(padding).toHaveValue('0px')
  await expect(panel.locator('[data-field="padding"]')).toHaveAttribute('data-origin', 'stylesheet')
  await expect(panel.locator('[data-field="gap"]')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Reset Padding' })).toHaveCount(0)

  await padding.fill('12')
  await padding.press('Enter')
  await expect.poll(() => operations(page)).toEqual([[{ type: 'setStyle', target: id, styles: { padding: '12px' } }]])
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="padding: 12px">One</div>')
  await expect(padding).toHaveValue('12px')
  await expect(panel.locator('[data-field="padding"]')).toHaveAttribute('data-origin', 'inline')
  await expect.poll(() => lastSelection(page)).toEqual(['layout #one'])

  await panel.getByLabel('Color token').selectOption('brand')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="padding: 12px; color: var(--brand)">One</div>')
  await expect(layout.locator('#one')).toHaveCSS('color', 'rgb(34, 85, 204)')
  await expect(panel.getByLabel('Color', { exact: true })).toHaveValue('var(--brand)')

  await panel.getByRole('button', { name: 'Reset Padding' }).click()
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="color: var(--brand)">One</div>')
  await expect(padding).toHaveValue('0px')
  await expect(panel.locator('[data-field="padding"]')).toHaveAttribute('data-origin', 'stylesheet')

  const width = panel.getByLabel('W', { exact: true })
  await expect(width).toHaveValue('80px')
  await width.focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Shift+ArrowUp')
  await expect(width).toHaveValue('91px')
  await expect(layout.locator('#one')).toHaveCSS('width', '91px')
  expect(await frameSource(page, 'layout')).toContain('<div id="one" style="color: var(--brand)">One</div>')
  await page.keyboard.press('Escape')
  await expect(layout.locator('#one')).toHaveCSS('width', '80px')
  expect((await operations(page)).length).toBe(3)

  await width.focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="color: var(--brand); width: 81px">One</div>')
  expect((await operations(page)).length).toBe(4)

  const scrub = (await panel.locator('[data-field="height"] [data-scrub]').boundingBox())!
  await page.mouse.move(scrub.x + 4, scrub.y + scrub.height / 2)
  await page.mouse.down()
  await page.mouse.move(scrub.x + 24, scrub.y + scrub.height / 2, { steps: 4 })
  await expect(layout.locator('#one')).toHaveCSS('height', '45px')
  await page.mouse.up()
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="color: var(--brand); width: 81px; height: 45px">One</div>')
  expect((await operations(page)).length).toBe(5)

  await historyButton(page, 'undo').click()
  await expect.poll(() => frameSource(page, 'layout')).toContain('<div id="one" style="color: var(--brand); width: 81px">One</div>')
  await expect(panel.getByLabel('H', { exact: true })).toHaveValue('40px')

  const empty = await within(layout.locator('#row'), 0.8, 0.5)
  await page.mouse.click(empty.x, empty.y)
  await expect(panel.getByLabel('Gap', { exact: true })).toHaveValue('8px')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('the properties panel edits frame fields and is read-only with a reason for locked frames', async ({ page }) => {
  await openLayout(page)
  const panel = page.getByRole('region', { name: 'Properties' })

  await label(page, 'Layout').click()
  await expect(panel.getByLabel('Name', { exact: true })).toHaveValue('Layout')
  const width = panel.getByLabel('W', { exact: true })
  await expect(width).toHaveValue('400')
  await width.fill('500')
  await width.press('Enter')
  await expect.poll(() => frameCalls(page)).toEqual([{ type: 'update', frameId: 'layout', patch: { width: 500 } }])
  await expect(width).toHaveValue('500')

  const x = panel.getByLabel('X', { exact: true })
  await x.focus()
  await page.keyboard.press('Shift+ArrowUp')
  await x.blur()
  await expect.poll(async () => (await frameCalls(page)).at(-1)).toEqual({ type: 'update', frameId: 'layout', patch: { x: 10 } })

  await width.fill('10')
  await width.press('Enter')
  await expect(width).toHaveValue('500')
  expect((await frameCalls(page)).length).toBe(2)

  await label(page, 'Baseline').click()
  await expect(panel.getByRole('note')).toContainText('locked baseline')
  await expect(panel.getByLabel('W', { exact: true })).toBeDisabled()
  await expect(panel.getByLabel('Name', { exact: true })).toBeDisabled()
  await expect(panel.getByLabel('X', { exact: true })).toBeEnabled()

  await page.frameLocator('iframe[title^="Baseline"]').locator('#title').click()
  await expect(panel.getByRole('note')).toContainText('locked baseline')
  await expect(panel.getByLabel('Size', { exact: true })).toBeDisabled()
  await expect(panel.getByRole('button', { name: /^Reset/ })).toHaveCount(0)
  expect(await operations(page)).toEqual([])
})

test('the properties panel edits a link target as an attribute', async ({ page }) => {
  const home = await openDesign(page)
  const panel = page.getByRole('region', { name: 'Properties' })
  await home.locator('#link').click()
  const link = panel.getByLabel('Link', { exact: true })
  await expect(link).toHaveValue('pricing.html')
  await link.fill('about.html')
  await link.press('Enter')
  await expect.poll(() => operations(page)).toEqual([[{ type: 'setAttribute', target: id, name: 'href', value: 'about.html' }]])
  await expect.poll(() => frameSource(page, 'home')).toContain('<a id="link" href="about.html">Pricing</a>')
  await expect(link).toHaveValue('about.html')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Design sidebar' })
const designRow = (page: Page, name: string) => sidebar(page).getByRole('navigation', { name: 'Designs' }).getByRole('button', { name, exact: true })
async function dropFile(page: Page, target: ReturnType<Page['locator']>, name: string, bytes: number[], type = '') {
  const dataTransfer = await page.evaluateHandle(({ name, bytes, type }) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], name, { type }))
    return transfer
  }, { name, bytes, type })
  await target.dispatchEvent('dragover', { dataTransfer })
  await target.dispatchEvent('drop', { dataTransfer })
}
async function exportFixture(page: Page) {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=transfer')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  const downloading = page.waitForEvent('download')
  await sidebar(page).getByRole('button', { name: 'Export Fixture design' }).click()
  await page.getByRole('menu', { name: 'Export Fixture design' }).getByRole('menuitem', { name: 'Export design…' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('Fixture design.anvil-design')
  return download
}

test('a design exports to an .anvil-design file that imports with the same pages and frames', async ({ page }, testInfo) => {
  const download = await exportFixture(page)
  const file = testInfo.outputPath('Fixture design.anvil-design')
  await download.saveAs(file)
  expect(await page.evaluate(() => window.designTest.transfers)).toEqual([{ type: 'export', designId: 'design-1' }])

  await sidebar(page).getByLabel('Design bundle file').setInputFiles(file)
  await expect(designRow(page, 'Fixture design (imported)')).toHaveAttribute('aria-current', 'page')
  await expect(designRow(page, 'Fixture design')).not.toHaveAttribute('aria-current', 'page')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await expect(page.frameLocator('iframe[title^="Pricing"]').getByRole('heading', { name: 'Fixture pricing' })).toBeVisible()
  const pages = sidebar(page).getByRole('region', { name: 'Pages' })
  await pages.getByRole('button', { name: 'Settings page', exact: true }).click()
  await expect(page.frameLocator('iframe[title^="Settings"]').getByRole('heading', { name: 'Fixture settings' })).toBeVisible()

  const [original, imported] = await page.evaluate(async () => {
    const designs = await window.anvil.designs.list('default')
    return Promise.all(['Fixture design', 'Fixture design (imported)'].map(async (name) => {
      const design = designs.find((entry) => entry.name === name)!
      return { canvas: await window.anvil.designs.canvas('default', design.id), html: await Promise.all(['home', 'pricing', 'settings'].map((id) => window.anvil.designs.frameHtml('default', design.id, id).then((frame) => frame.html))) }
    }))
  })
  expect(imported.canvas.pages).toEqual(original.canvas.pages)
  expect(imported.canvas.frames).toEqual(original.canvas.frames)
  expect(imported.html).toEqual(original.html)
  await expect(sidebar(page).getByRole('alert')).toHaveCount(0)
})

test('dropping a design bundle imports it while dropped images still become references', async ({ page }, testInfo) => {
  const download = await exportFixture(page)
  const file = testInfo.outputPath('bundle.anvil-design')
  await download.saveAs(file)
  const bytes = [...readFileSync(file)]

  await dropFile(page, sidebar(page), 'broken.anvil-design', [1, 2, 3, 4])
  await expect(sidebar(page).getByRole('alert')).toContainText('Could not import broken.anvil-design: This file is not a zip archive')
  await sidebar(page).getByRole('button', { name: 'Dismiss error' }).click()
  await expect(sidebar(page).getByRole('alert')).toHaveCount(0)

  const surface = page.locator('main > div').first()
  await dropFile(page, surface, 'logo.png', [137, 80, 78, 71], 'image/png')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Designs are unavailable in this fixture')
  expect(await page.evaluate(() => window.designTest.transfers.filter((entry) => entry.type === 'import'))).toHaveLength(1)

  await dropFile(page, surface, 'Dropped.anvil-design', bytes)
  await expect(designRow(page, 'Fixture design (imported)')).toHaveAttribute('aria-current', 'page')
  await dropFile(page, sidebar(page), 'Again.anvil-design', bytes)
  await expect(designRow(page, 'Fixture design (imported 2)')).toHaveAttribute('aria-current', 'page')
})

test('import shows a busy state and transfer controls are off while the design agent writes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design&importHold')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  const exported = await page.evaluate(async () => [...new Uint8Array(await (await window.anvil.designs.exportBundle('default', 'design-1')).blob.arrayBuffer())])
  await sidebar(page).getByLabel('Design bundle file').setInputFiles({ name: 'Held.anvil-design', mimeType: 'application/zip', buffer: Buffer.from(exported) })
  await expect(sidebar(page).getByRole('status')).toHaveText('Importing design…')
  await expect(sidebar(page)).toHaveAttribute('aria-busy', 'true')
  await expect(sidebar(page).getByRole('button', { name: 'Import design…' })).toBeDisabled()
  await expect(sidebar(page).getByRole('button', { name: 'Export Fixture design' })).toBeDisabled()
  await page.evaluate(() => window.designTest.releaseImport?.())
  await expect(designRow(page, 'Fixture design (imported)')).toHaveAttribute('aria-current', 'page')
  await expect(sidebar(page).getByRole('status')).toHaveCount(0)
  await expect(sidebar(page).getByRole('button', { name: 'Import design…' })).toBeEnabled()

  await page.goto('/tests/e2e/fixture/?design=restricted')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await expect(sidebar(page).getByRole('button', { name: 'Import design…' })).toBeDisabled()
  await expect(sidebar(page).getByRole('button', { name: 'Export Fixture design' })).toBeDisabled()
})

async function openPdfDialog(page: Page) {
  await sidebar(page).getByRole('button', { name: 'Export Fixture design' }).click()
  await page.getByRole('menu', { name: 'Export Fixture design' }).getByRole('menuitem', { name: 'Export PDF…' }).click()
  return page.getByRole('dialog', { name: 'Export PDF' })
}

test('export PDF renders the chosen scope with progress and downloads a page-named file', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=transfer&pdf=render')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()

  let dialog = await openPdfDialog(page)
  await expect(dialog.getByRole('radio', { name: /Current page \(Page 1\)/ })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: /All pages/ })).toBeVisible()
  await expect(dialog.getByRole('radio', { name: /Selected frames/ })).toHaveCount(0)
  await expect(dialog.getByText('3 pages')).toBeVisible()
  const downloading = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export PDF' }).click()
  await expect(dialog.getByRole('status')).toContainText('Rendering 2 pages…')
  await expect(dialog.getByRole('button', { name: 'Exporting…' })).toBeDisabled()
  await page.evaluate(() => window.designTest.releasePdf?.())
  expect((await downloading).suggestedFilename()).toBe('Fixture design-Page 1.pdf')
  await expect(dialog).toHaveCount(0)

  await label(page, 'Pricing').click()
  dialog = await openPdfDialog(page)
  await dialog.getByRole('radio', { name: /Selected frames/ }).check()
  await dialog.getByRole('button', { name: 'Export PDF' }).click()
  await expect(dialog.getByRole('status')).toContainText('Rendering 1 page…')
  await page.evaluate(() => window.designTest.releasePdf?.())
  await expect(dialog).toHaveCount(0)

  dialog = await openPdfDialog(page)
  await dialog.getByRole('radio', { name: /All pages/ }).check()
  await dialog.getByRole('button', { name: 'Export PDF' }).click()
  await page.evaluate(() => window.designTest.releasePdf?.())
  await expect(dialog).toHaveCount(0)

  expect(await page.evaluate(() => window.designTest.pdfExports)).toEqual([
    { designId: 'design-1', pageId: 'page-1' },
    { designId: 'design-1', frameIds: ['pricing'] },
    { designId: 'design-1' }
  ])
})

test('without a PDF renderer the export opens a print view with one page per frame', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=transfer')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()

  const dialog = await openPdfDialog(page)
  await dialog.getByRole('radio', { name: /All pages/ }).check()
  await dialog.getByRole('button', { name: 'Export PDF' }).click()
  const view = page.getByRole('dialog', { name: 'Print view' })
  await expect(view.getByRole('note')).toContainText('Save as PDF')
  await expect(view.getByRole('status')).toHaveText('Print dialog opened')
  expect(await page.evaluate(() => window.designTest.pdfExports)).toEqual([{ designId: 'design-1' }])

  const print = page.frameLocator('iframe[title="Print view"]')
  expect(await print.locator('body').evaluate(() => document.title)).toBe('Fixture design')
  await expect(print.frameLocator('iframe[title="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  await expect(print.frameLocator('iframe[title="Pricing"]').getByRole('heading', { name: 'Fixture pricing' })).toBeVisible()
  await expect(print.frameLocator('iframe[title="Settings"]').getByRole('heading', { name: 'Fixture settings' })).toBeVisible()
  const layout = await print.locator('section.anvil-print-page').evaluateAll((sections) => sections.map((section) => {
    const style = getComputedStyle(section)
    return { frame: section.getAttribute('data-frame-id'), page: style.getPropertyValue('page'), width: style.width, height: style.height, breakAfter: style.breakAfter }
  }))
  expect(layout).toEqual([
    { frame: 'home', page: 'frame-0', width: '400px', height: '320px', breakAfter: 'page' },
    { frame: 'pricing', page: 'frame-1', width: '400px', height: '320px', breakAfter: 'page' },
    { frame: 'settings', page: 'frame-2', width: '390px', height: '600px', breakAfter: 'auto' }
  ])
  const rules = await print.locator('style').evaluate((style) => Array.from((style as HTMLStyleElement).sheet!.cssRules).filter((rule) => rule instanceof CSSPageRule).map((rule) => rule.cssText))
  expect(rules).toHaveLength(3)
  expect(rules[2]).toContain('390px 600px')

  await view.getByRole('button', { name: 'Close' }).click()
  await expect(view).toHaveCount(0)
})

test('a failed PDF render shows the error inline and keeps the dialog open', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('anvil-mode', 'design'))
  await page.goto('/tests/e2e/fixture/?design=transfer&pdf=timeout')
  await expect(page.frameLocator('iframe[title^="Home"]').getByRole('heading', { name: 'Fixture home' })).toBeVisible()
  const dialog = await openPdfDialog(page)
  await dialog.getByRole('button', { name: 'Export PDF' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Could not export the PDF: Rendering the PDF timed out')
  await expect(dialog.getByRole('button', { name: 'Export PDF' })).toBeEnabled()
  await expect(page.getByRole('dialog', { name: 'Print view' })).toHaveCount(0)
})

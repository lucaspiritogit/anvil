import { expect, test, type Locator, type Page } from '@playwright/test'
import { restoreComposerSelection } from './composer-setup'
import { readFileSync } from 'node:fs'
import { taskImages } from '../task-image-fixture'

interface ClipboardFile {
  filename: string
  mimeType: string
  bytes: number[]
  itemType?: string
  nullFile?: boolean
  read?: 'fail' | 'pending'
  size?: number
}

let samples: ClipboardFile[]
test.beforeAll(async () => {
  samples = (await taskImages()).map((image) => ({ ...image, bytes: Array.from(image.bytes) }))
})

test.beforeEach(async ({ page }) => {
  await restoreComposerSelection(page)
  const imagePolicy = readFileSync('apps/web/index.html', 'utf8').match(/img-src[^";]+/)![0]
  await page.route('**/tests/e2e/fixture/', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': imagePolicy } })
  })
  await page.addInitScript(() => {
    const created: string[] = []
    const revoked: string[] = []
    const create = URL.createObjectURL.bind(URL)
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { const url = create(blob); created.push(url); return url }
    URL.revokeObjectURL = (url) => { revoked.push(url); revoke(url) }
    Object.assign(window, { imageUrls: { created, revoked } })
  })
})

async function paste(prompt: Locator, files: ClipboardFile[]): Promise<void> {
  await prompt.evaluate((element, files) => {
    const items = files.map((entry) => {
      const file = new File([new Uint8Array(entry.bytes)], entry.filename, { type: entry.mimeType })
      if (entry.size !== undefined) Object.defineProperty(file, 'size', { value: entry.size })
      if (entry.read) {
        const read = file.arrayBuffer.bind(file)
        file.arrayBuffer = async () => {
          if (entry.read === 'fail') throw new Error('Clipboard read failed')
          await new Promise<void>((resolve) => window.addEventListener('fixture:read-ready', () => resolve(), { once: true }))
          return read()
        }
      }
      return { kind: 'file', type: entry.itemType ?? entry.mimeType, getAsFile: () => entry.nullFile ? null : file }
    })
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { items } })
    element.dispatchEvent(event)
  }, files)
}

async function nativePaste(page: Page, prompt: Locator, text: string, withImage: boolean): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(async ({ text, image }) => {
    const items: Record<string, Blob> = { 'text/plain': new Blob([text], { type: 'text/plain' }) }
    if (image) items['image/png'] = new Blob([new Uint8Array(image.bytes)], { type: 'image/png' })
    await navigator.clipboard.write([new ClipboardItem(items)])
  }, { text, image: withImage ? samples[0] : null })
  await prompt.focus()
  await prompt.press('ControlOrMeta+V')
}

async function expectUrlsReleased(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const urls = (window as unknown as { imageUrls: { created: string[]; revoked: string[] } }).imageUrls
    return urls.created.filter((url) => !urls.revoked.includes(url))
  })).toEqual([])
}

test.describe(() => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tests/e2e/fixture/')
    await expect(page.getByRole('textbox', { name: 'Task prompt' })).toBeVisible()
  })

  const composer = (page: Page): Locator => page.getByRole('form', { name: 'Start a task' })
  const prompt = (page: Page): Locator => composer(page).getByRole('textbox', { name: 'Task prompt' })
  const send = (page: Page): Locator => composer(page).getByRole('button', { name: 'Send', exact: true })

  test('preserves text insertion and selection when a paste also contains an image', async ({ page }, testInfo) => {
    await prompt(page).fill('Before REPLACE after')
    await prompt(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(7, 14))
    await nativePaste(page, prompt(page), 'clipboard text', true)
    await expect(prompt(page)).toHaveValue('Before clipboard text after')
    await expect(composer(page).getByRole('img')).toHaveCount(1)
    await expect.poll(() => composer(page).getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await page.screenshot({ path: testInfo.outputPath('mixed-paste-overview.png') })
    await send(page).click()
    await expect.poll(() => page.evaluate(() => window.composerTest.starts[0]?.attachments?.length)).toBe(1)
    expect(await page.evaluate(() => window.composerTest.starts[0].prompt)).toBe('Before clipboard text after')
  })

  test('attaches SVG, PDF, JSON and empty-MIME files via picker and drag-and-drop without format restrictions', async ({ page }) => {
    const fileInput = composer(page).locator('input[type="file"]')
    await expect(fileInput).not.toHaveAttribute('accept', /.+/)
    await expect(composer(page).getByRole('button', { name: 'Attach file' })).toBeVisible()

    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'
    await fileInput.setInputFiles([
      { name: 'icon.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svgText) },
      { name: 'spec.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') },
      { name: 'Makefile', mimeType: '', buffer: Buffer.from('build:\n\techo hi\n') }
    ])

    await expect(composer(page).getByRole('alert')).toHaveCount(0)
    await expect(composer(page).getByRole('img', { name: 'Preview of icon.svg' })).toBeVisible()
    await expect(composer(page).getByText('spec.pdf')).toBeVisible()
    await expect(composer(page).getByText('Makefile')).toBeVisible()

    await composer(page).evaluate((element) => {
      const data = new DataTransfer()
      data.items.add(new File(['{"ok":true}'], 'config.json', { type: 'application/json' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
    })

    await expect(composer(page).getByText('config.json')).toBeVisible()
    await expect(send(page)).toBeEnabled()
    await send(page).click()

    await expect.poll(() => page.evaluate(() => window.composerTest.starts[0]?.attachments?.map((entry) => ({
      filename: entry.filename,
      mimeType: entry.mimeType
    })))).toEqual([
      { filename: 'icon.svg', mimeType: 'image/svg+xml' },
      { filename: 'spec.pdf', mimeType: 'application/pdf' },
      { filename: 'Makefile', mimeType: 'application/octet-stream' },
      { filename: 'config.json', mimeType: 'application/json' }
    ])
    await expectUrlsReleased(page)
  })

  test('names an unnamed clipboard File and makes previews removable', async ({ page }) => {
    await paste(prompt(page), [{ ...samples[0], filename: '' }])
    await expect(composer(page).getByRole('img', { name: 'Preview of pasted-image-1.png' })).toBeVisible()
    await composer(page).getByRole('button', { name: 'Remove pasted-image-1.png' }).click()
    await expect(send(page)).toBeDisabled()
    await expectUrlsReleased(page)
  })

  test('reports null clipboard files and failed reads without blocking text submission', async ({ page }) => {
    await prompt(page).fill('Keep this text')
    const badFiles: ClipboardFile[] = [
      { ...samples[0], nullFile: true },
      { ...samples[0], read: 'fail' }
    ]
    await paste(prompt(page), badFiles)
    await expect(composer(page).getByRole('alert')).toHaveCount(2)
    await expect(prompt(page)).toHaveValue('Keep this text')
    await expect(send(page)).toBeEnabled()
    await send(page).click()
    expect(await page.evaluate(() => window.composerTest.starts[0].attachments)).toBeUndefined()
  })

  test('enforces count and byte limits without pixel or MIME rejections', async ({ page }) => {
    await paste(prompt(page), Array.from({ length: 9 }, () => samples[0]))
    await expect(composer(page).getByRole('img')).toHaveCount(8)
    await expect(composer(page).getByRole('alert')).toContainText('at most 8 files')
    for (let i = 0; i < 8; i++) await composer(page).getByRole('button', { name: /^Remove / }).first().click()

    await paste(prompt(page), [
      { filename: 'oversized.bin', mimeType: 'application/octet-stream', bytes: [1], size: 10 * 1024 * 1024 + 1 },
      ...Array.from({ length: 3 }, (_, index) => ({
        filename: `large-${index}.bin`,
        mimeType: 'application/octet-stream',
        bytes: [1],
        size: 10 * 1024 * 1024,
        read: 'pending' as const
      }))
    ])
    await expect(composer(page).getByRole('alert')).toHaveCount(2)
    await expect(composer(page).getByRole('alert').last()).toContainText('20 MiB')
    await expect(send(page)).toBeDisabled()
  })

  test('project changes discard ready attachments and ignore late reads', async ({ page }) => {
    await prompt(page).fill('Old project draft')
    await paste(prompt(page), [samples[0], { ...samples[1], read: 'pending' }])
    await expect(composer(page).getByRole('img')).toHaveCount(1)
    await page.evaluate(() => window.composerTest.selectProject('project-1'))
    await expect(prompt(page)).toHaveValue('')
    await expectUrlsReleased(page)
    await page.evaluate(() => window.dispatchEvent(new Event('fixture:read-ready')))
    await paste(prompt(page), [samples[2]])
    await expect(composer(page).getByRole('img')).toHaveCount(1)
    await send(page).click()
    await expect.poll(() => page.evaluate(() => window.composerTest.starts[0]?.projectId)).toBe('project-1')
    expect(await page.evaluate(() => window.composerTest.starts[0].attachments?.map((entry) => entry.filename))).toEqual(['clipboard.webp'])
  })
})

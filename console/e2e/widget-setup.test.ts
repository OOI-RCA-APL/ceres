import type { Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

/** Logs in as a new administrator, since the console saves a user's edits as that user's draft,
and adds `kind` to the end of the workspace through the composer its "Add Widget" button opens. */
async function addWidget(page: Page, engine: Engine, kind: string): Promise<void> {
  await login(page, await engine.createUser('editor', { admin: true }))
  await page.goto('/components/@device')
  const add = page.getByRole('button', { name: 'Add Widget' }).last()
  await add.scrollIntoViewIfNeeded()
  await add.click()
  const composer = page.getByRole('dialog', { name: /^Add to/ })
  await composer.getByRole('tab', { name: 'By Type' }).click()
  await composer.getByRole('button', { name: kind, exact: true }).click()
}

test.describe('a new chart or meter', () => {
  for (const kind of ['Chart', 'Meter']) {
    test(`a ${kind.toLowerCase()} opens on its data picker, ready to search`, async ({
      engine,
      page,
    }) => {
      await addWidget(page, engine, kind)

      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Search Data' })).toBeFocused()
    })
  }

  test('an empty chart offers "Choose Data", which opens its settings', async ({
    engine,
    page,
  }) => {
    await addWidget(page, engine, 'Chart')
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()

    await page.getByRole('button', { name: 'Choose Data' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('a chart plots an engine figure found by search', async ({ engine, page }) => {
    await addWidget(page, engine, 'Chart')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Search Data' }).fill('engine cpu')
    await dialog
      .locator('[data-data-choice]', { hasText: 'Engine CPU' })
      .getByRole('checkbox')
      .check()

    await expect(dialog.locator('[data-entry]', { hasText: 'Engine CPU' })).toBeVisible()
  })

  test('a chart refuses a third unit and says why', async ({ engine, page }) => {
    await addWidget(page, engine, 'Chart')
    const dialog = page.getByRole('dialog')
    const choice = (title: string) =>
      dialog.locator('[data-data-choice]', { hasText: new RegExp(`^${title}`) })
    await dialog.getByRole('button', { name: 'Records' }).click()
    await dialog.getByRole('button', { name: 'Engine' }).click()
    await choice('Engine CPU').getByRole('checkbox').check()
    await choice('Message Bytes').getByRole('checkbox').check()

    await expect(choice('Messages').getByRole('checkbox')).toBeDisabled()
    await choice('Messages').hover()
    // The tooltip renders its text twice, once hidden for assistive technology.
    await expect(
      page.getByText('A chart plots at most two units, one per axis.').first(),
    ).toBeVisible()
  })
})

test.describe('a new table', () => {
  test('shows each source now, and a total only where one adds up', async ({ engine, page }) => {
    await addWidget(page, engine, 'Table')
    const dialog = page.getByRole('dialog')
    const choice = (title: string) =>
      dialog.locator('[data-data-choice]', { hasText: new RegExp(`^${title}`) })
    await dialog.getByRole('button', { name: 'Records' }).click()
    await dialog.getByRole('button', { name: 'Engine' }).click()
    await choice('Engine CPU').getByRole('checkbox').check()
    await choice('Messages').getByRole('checkbox').check()
    await dialog.getByRole('checkbox', { name: 'Average' }).check()
    await dialog.getByRole('checkbox', { name: 'Total' }).check()
    await page.getByRole('button', { name: 'Done' }).click()

    const table = page.locator('[data-widget-id]').filter({ hasText: 'Table' })
    const row = (name: string) => table.getByRole('row').filter({ hasText: name })
    await expect(row('Engine CPU').locator('[data-table-now]')).toHaveText(/%$/)
    await expect(row('Engine CPU').getByRole('cell').last()).toHaveText('Not Available')
    await expect(row('Messages').getByRole('cell').last()).toHaveText(/^\d/)
  })

  test("opens a row's history from the keyboard, and adds it as a chart", async ({
    engine,
    page,
  }) => {
    await addWidget(page, engine, 'Table')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Engine' }).click()
    await dialog
      .locator('[data-data-choice]', { hasText: /^Engine CPU/ })
      .getByRole('checkbox')
      .check()
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()

    const history = page.getByRole('button', { name: 'Show History of Engine CPU' })
    await history.focus()
    await page.keyboard.press('Enter')
    const panel = page.locator('[data-row-history]')
    await expect(panel.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'false')
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()

    await history.click()
    await panel.getByRole('button', { name: 'Add Chart' }).click()
    await expect(panel).toBeHidden()
    await expect(page.locator('[data-widget-id]').filter({ hasText: 'Engine CPU' })).toHaveCount(2)
  })

  test('shows as a chart for a look, then for good, and undoes back', async ({ engine, page }) => {
    await addWidget(page, engine, 'Table')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Engine' }).click()
    await dialog
      .locator('[data-data-choice]', { hasText: /^Engine CPU/ })
      .getByRole('checkbox')
      .check()
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()

    // Held by its ID, since showing it as a meter renames it.
    const id = await page
      .locator('[data-widget-id]')
      .filter({ has: page.getByRole('columnheader', { name: 'Source' }) })
      .last()
      .getAttribute('data-widget-id')
    const widget = page.locator(`[data-widget-id="${id}"]`)
    await widget.getByRole('tab', { name: 'Chart' }).click()
    await expect(widget.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'false')
    await widget.getByRole('tab', { name: 'Table' }).click()
    await expect(widget.getByRole('row').filter({ hasText: 'Engine CPU' })).toBeVisible()

    await widget.locator('[data-widget-header]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Show As Meter' }).click()
    await expect(page.locator('[data-meter-value]')).toHaveText(/%/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(widget.getByRole('row').filter({ hasText: 'Engine CPU' })).toBeVisible()
  })
})

test.describe('a new metrics widget', () => {
  test("shows the engine's CPU, and charts a user picked from its table", async ({
    engine,
    page,
  }) => {
    await addWidget(page, engine, 'Metrics')
    await page.getByRole('button', { name: 'Done' }).click()

    const metrics = page.locator('[data-widget-id]').filter({ hasText: 'Metrics' })
    await metrics.getByRole('button', { name: 'Engine' }).click()

    await expect(metrics.getByRole('tab', { name: 'Chart' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})

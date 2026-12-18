import type { Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

/** Logs in as a new administrator, whose drafts no other test touches, and opens `@device` on
its "Procedures" workspace. */
async function openDevice(page: Page, engine: Engine): Promise<void> {
  await login(page, await engine.createUser('composer', { admin: true }))
  await page.goto('/components/@device')
  await expect(page.getByRole('tab', { name: /Procedures/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible()
}

function composer(page: Page) {
  return page.getByRole('dialog', { name: /^Add to/ })
}

test.describe('the widget composer', () => {
  test('builds a button from an action picked "From Data"', async ({ engine, page }) => {
    await openDevice(page, engine)
    const hold = page.getByRole('button', { name: 'Hold', exact: true })
    const before = await hold.count()

    const add = page.getByRole('button', { name: 'Add Widget' }).last()
    await add.scrollIntoViewIfNeeded()
    await add.click()
    await composer(page).getByRole('tab', { name: 'From Data' }).click()
    await composer(page).getByText('hold', { exact: true }).click()
    await composer(page).getByRole('button', { name: 'Add Selected' }).click()
    await page.getByRole('menuitem', { name: 'Create Button' }).click()

    await expect(composer(page)).toBeHidden()
    await expect(hold).toHaveCount(before + 1)
  })

  test('builds a table from measurements picked "From Data"', async ({ engine, page }) => {
    await openDevice(page, engine)
    const add = page.getByRole('button', { name: 'Add Widget' }).last()
    await add.scrollIntoViewIfNeeded()
    await add.click()
    await composer(page).getByRole('tab', { name: 'From Data' }).click()
    // The measurements picker follows the component's particles, each with its own search.
    await composer(page).getByRole('textbox', { name: 'Search Data' }).last().fill('engine cpu')
    await composer(page)
      .locator('[data-data-choice]', { hasText: /^Engine CPU/ })
      .click()
    await composer(page).getByRole('button', { name: 'Add Table' }).click()

    await expect(composer(page)).toBeHidden()
    const table = page.locator('[data-widget-id]').filter({ hasText: 'Engine CPU' }).last()
    await expect(table.getByRole('columnheader', { name: 'Now' })).toBeVisible()
  })

  test('filters the actions it offers by name', async ({ engine, page }) => {
    await openDevice(page, engine)
    const add = page.getByRole('button', { name: 'Add Widget' }).last()
    await add.scrollIntoViewIfNeeded()
    await add.click()
    await composer(page).getByRole('tab', { name: 'From Data' }).click()
    await composer(page).getByRole('textbox', { name: 'Filter Actions' }).fill('rec')

    await expect(composer(page).getByText('record', { exact: true })).toBeVisible()
    await expect(composer(page).getByText('hold', { exact: true })).toHaveCount(0)
  })

  test('clears its component to build from records and the engine alone', async ({
    engine,
    page,
  }) => {
    await openDevice(page, engine)
    const add = page.getByRole('button', { name: 'Add Widget' }).last()
    await add.scrollIntoViewIfNeeded()
    await add.click()
    await composer(page).getByRole('tab', { name: 'From Data' }).click()
    const field = composer(page).getByRole('button', { name: 'Component', exact: true })
    await expect(field).toHaveText(/@device/)
    await composer(page).getByLabel('Clear Component').click()

    await expect(field).toHaveText('Choose a Component')
    await expect(composer(page).getByText(/^Actions \(\d+\)$/)).toHaveCount(0)
    await expect(composer(page).getByText('Measurements')).toBeVisible()
  })

  test('chooses no component for a global workspace', async ({ engine, page }) => {
    // Named apart from every other test's workspace, since a worker's tests share one engine.
    await engine.ceres('workspaces', 'create', '--name', 'Composer Wall', '--scope', '@')
    await login(page, await engine.createUser('composer', { admin: true }))
    await page.goto('/workspaces')
    await page.getByRole('main').getByText('Composer Wall', { exact: true }).click()

    await page.getByRole('button', { name: 'Add Widget' }).first().click()
    await composer(page).getByRole('tab', { name: 'From Data' }).click()
    await expect(composer(page).getByRole('button', { name: 'Component' })).toHaveText(
      'Choose a Component',
    )
  })

  test('offers a layout of buttons only the kinds it can hold', async ({ engine, page }) => {
    await openDevice(page, engine)
    const bar = page.locator('[data-widget-id]').filter({ hasText: 'Controls' })
    await bar.scrollIntoViewIfNeeded()
    await bar.hover()

    await bar.getByRole('button', { name: 'Add Widget' }).click()

    await expect(composer(page).getByRole('button', { name: 'Button', exact: true })).toBeVisible()
    await expect(composer(page).getByRole('button', { name: 'Chart', exact: true })).toHaveCount(0)
  })
})

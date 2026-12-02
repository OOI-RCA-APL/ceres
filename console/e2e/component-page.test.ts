import type { Page } from '@playwright/test'

import type { Engine } from './engine'
import { expect, login, test } from './fixtures'

/** Logs in as a new administrator, whose tabs and drafts no other test touches, and opens
`@device` on its "Procedures" workspace. */
async function openDevice(page: Page, engine: Engine): Promise<void> {
  await login(page, await engine.createUser('viewer', { admin: true }))
  await page.goto('/components/@device')
  await expect(page.getByRole('tab', { name: /Procedures/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible()
}

function details(page: Page) {
  return page.getByRole('complementary', { name: 'Details' })
}

test.describe('the component page', () => {
  test('"Details" opens beside the workspace, which stays in view', async ({ engine, page }) => {
    await openDevice(page, engine)
    await expect(details(page)).toBeHidden()

    await page.getByRole('button', { name: 'Details' }).click()

    await expect(details(page).getByText('Status')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible()
  })

  test('an action dragged out of the details lands on the workspace', async ({ engine, page }) => {
    await openDevice(page, engine)
    await page.getByRole('button', { name: 'Details' }).click()
    await details(page)
      .getByRole('button', { name: /^Actions/ })
      .click()

    const widgets = page.locator('[data-widget-id]')
    const before = await widgets.count()
    const row = details(page).locator('[data-detail-row]').first()
    const source = await row.boundingBox()
    const target = await page.getByRole('button', { name: 'Ping', exact: true }).boundingBox()
    if (source == null || target == null) {
      throw new Error('The action row or the target widget has no box.')
    }

    await page.mouse.move(source.x + 20, source.y + source.height / 2)
    await page.mouse.down()
    await page.mouse.move(target.x, target.y + target.height + 30, { steps: 12 })
    await expect(page.locator('[data-drop-marker]')).toBeVisible()
    await page.mouse.up()

    const choose = page.getByRole('dialog', { name: 'Add Widgets' })
    if (await choose.isVisible()) {
      await choose.getByRole('button').first().click()
    }

    await expect(widgets).toHaveCount(before + 1)
  })

  test('on a narrow screen "Details" covers the workspace until closed', async ({
    engine,
    page,
  }) => {
    await page.setViewportSize({ width: 760, height: 800 })
    await openDevice(page, engine)

    await page.getByRole('button', { name: 'Details' }).click()
    const sheet = await details(page).boundingBox()
    const ping = await page.getByRole('button', { name: 'Ping', exact: true }).boundingBox()
    expect(sheet != null && ping != null && sheet.x <= ping.x && sheet.y <= ping.y).toBe(true)

    await details(page).getByRole('button', { name: 'Close' }).click()
    await expect(details(page)).toBeHidden()
    await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible()
  })

  test('with no workspace open, the details take the page', async ({ engine, page }) => {
    await openDevice(page, engine)
    await page.getByRole('tab', { name: /Procedures/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click()

    await expect(page.getByText('No workspace is open.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open Workspace' })).toBeVisible()
    await expect(page.getByText('Status', { exact: true })).toBeVisible()
  })
})

test.describe('the Overview', () => {
  test('opens on its status tab, which searches components', async ({ engine, page }) => {
    await login(page, await engine.createUser('viewer', { admin: true }))
    await page.goto('/')

    const status = page.getByRole('tab', { name: 'Status' })
    await expect(status).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('main').getByRole('link', { name: /@device/ })).toBeVisible()

    await page.getByRole('textbox', { name: 'Search Components' }).fill('nothing')
    await expect(page.getByText('No components match.')).toBeVisible()
  })

  test('reopens on the view it was left on', async ({ engine, page }) => {
    await engine.ceres('workspaces', 'create', '--name', 'Board', '--scope', '~')
    await login(page, await engine.createUser('keeper', { admin: true }))
    await page.goto('/')
    const drawer = page.locator('aside')
    const board = page.getByRole('tab', { name: /Board/ })
    const status = page.getByRole('tab', { name: 'Status' })

    await page.getByRole('main').getByText('Board', { exact: true }).click()
    await drawer.getByRole('link', { name: 'Engine' }).click()
    await drawer.getByRole('link', { name: 'Overview' }).click()
    await expect(board).toHaveAttribute('aria-selected', 'true')
    await page.reload()
    await expect(board).toHaveAttribute('aria-selected', 'true')

    await status.click()
    await page.reload()
    await expect(status).toHaveAttribute('aria-selected', 'true')
    await expect(board).toBeVisible()
  })
})

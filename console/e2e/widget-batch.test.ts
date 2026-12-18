import type { Page } from '@playwright/test'

import { expect, login, test } from './fixtures'

/** The card of the framed widget whose header reads `name`. */
function card(page: Page, name: string) {
  return page.locator('[data-widget-frame]').filter({
    has: page.locator('[data-widget-header]', { hasText: name }),
  })
}

test.describe('several selected widgets', () => {
  test.beforeEach(async ({ engine, page }) => {
    // A new account each time, since the console saves a user's edits as that user's draft.
    await login(page, await engine.createUser('editor', { admin: true }))
    await page.goto('/components/@device')
    await expect(page.getByRole('button', { name: 'Pong', exact: true })).toBeVisible()
  })

  test('share one settings dialog, which marks what they disagree on', async ({ page }) => {
    const ping = page.getByRole('button', { name: 'Ping', exact: true })
    const pong = page.getByRole('button', { name: 'Pong', exact: true })
    await pong.scrollIntoViewIfNeeded()
    const left = (await ping.boundingBox())!
    const right = (await pong.boundingBox())!
    await page.mouse.move(left.x - 40, left.y + left.height / 2 - 8)
    await page.mouse.down()
    await page.mouse.move(right.x + right.width + 40, right.y + right.height / 2 + 8, {
      steps: 8,
    })
    await page.mouse.up()

    await ping.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('2 Buttons')).toBeVisible()
    const label = dialog.getByPlaceholder('Mixed')
    await label.fill('Both')
    await dialog.getByRole('button', { name: 'Done' }).click()

    await expect(page.getByRole('button', { name: 'Both', exact: true })).toHaveCount(2)
  })

  test('resize together, each row by the same amount', async ({ page }) => {
    const procedures = card(page, 'Procedures')
    const readings = card(page, 'Readings')
    await procedures.locator('[data-widget-header]').click()
    await readings.locator('[data-widget-header]').click({ modifiers: ['ControlOrMeta'] })
    const before = (await readings.boundingBox())!.height

    const row = page.locator('[data-row]').filter({ has: procedures }).last()
    const edge = row.getByRole('separator', { name: 'Row Height' })
    await edge.scrollIntoViewIfNeeded()
    const box = (await edge.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 60, { steps: 5 })
    await page.mouse.up()

    await expect
      .poll(async () => (await readings.boundingBox())!.height)
      .toBeGreaterThan(before + 50)
  })
})
